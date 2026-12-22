import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { eq, inArray } from "drizzle-orm";

import { ConnectorError } from "../src/lib/connectors/errors";
import {
  BLIP_JOBS_URL,
  HtmlCareersConnector,
  parseBlipDetail,
  parseBlipIndex,
  parseBlipPayload,
} from "../src/lib/connectors/html";
import { createHtmlFetcher } from "../src/lib/connectors/http";
import type { ConnectorSource, HtmlFetcher } from "../src/lib/connectors/types";
import { closeDatabase, db } from "../src/lib/db";
import { companies, jobs, sourceListings, sources } from "../src/lib/db/schema";
import { backfillCanonicalJobs } from "../src/lib/jobs/backfill";
import { reclassifyJobs } from "../src/lib/jobs/classification";
import { parseStoredListing } from "../src/lib/jobs/stored-listing";
import { collectSource } from "../src/lib/sources/collect-source";

function fixture(name: string) {
  return readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), "utf8");
}

const index = fixture("blip-list");
const firstDetail = fixture("blip-detail");
const secondDetail = fixture("blip-detail-optional");
const firstUrl = "https://www.blip.pt/jobs/jr139409/backend-developer-java/";
const secondUrl = "https://www.blip.pt/jobs/5903/senior-backend-developer-java/";

function source(id = randomUUID()): ConnectorSource {
  return {
    id,
    type: "html",
    name: "Blip — HTML Careers",
    baseUrl: BLIP_JOBS_URL,
    externalKey: "blip",
    configJson: {},
  };
}

function fixtureFetcher(
  options: { first?: string; index?: string; missingSecond?: boolean } = {},
): { fetcher: HtmlFetcher; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetcher: async ({ url }) => {
      urls.push(url);
      if (url === BLIP_JOBS_URL) return options.index ?? index;
      if (url === firstUrl) return options.first ?? firstDetail;
      if (url === secondUrl && !options.missingSecond) return secondDetail;
      throw new Error("detail unavailable");
    },
  };
}

test("extracts two relative links, stable IDs, JSON-LD, and optional fields", async () => {
  const { fetcher, urls } = fixtureFetcher();
  const result = await new HtmlCareersConnector(fetcher).fetch(source());
  assert.equal(result.complete, true);
  assert.deepEqual(urls, [BLIP_JOBS_URL, firstUrl, secondUrl]);
  assert.deepEqual(result.listings.map((item) => item.externalId), ["jr139409", "5903"]);
  const [first, second] = result.listings;
  assert.equal(first.title, "Backend Developer (Java)");
  assert.equal(first.companyName, "Blip");
  assert.equal(first.locationText, "Porto, Portugal");
  assert.equal(first.canonicalUrl, firstUrl);
  assert.equal(first.applyUrl, "https://example.org/apply/jr139409");
  assert.equal(first.description, "Build reliable Java services.");
  assert.equal(first.postedAt?.toISOString(), "2026-10-19T07:00:00.000Z");
  assert.equal(first.validThrough?.toISOString(), "2027-01-01T00:00:00.000Z");
  assert.equal(second.postedAt, undefined);
  assert.equal(second.applyUrl, undefined);
  assert.equal(second.workplaceType, undefined);
  assert.deepEqual(parseStoredListing("html", JSON.parse(JSON.stringify(first.rawPayload))).externalId, "jr139409");
  assert.deepEqual(parseBlipPayload(second.rawPayload).locationText, "Porto, Portugal");
  assert.throws(() => parseBlipPayload({ schemaVersion: 2 }), /version/);
});

test("never treats an empty or changed HTML page as proof of absence", async () => {
  assert.equal(parseBlipIndex("<html>200 OK</html>").complete, false);
  assert.equal((await new HtmlCareersConnector(fixtureFetcher({
    index: index.replace("of <strong>2</strong>", "of <strong>3</strong>"),
  }).fetcher).fetch(source())).complete, false);
  const partial = await new HtmlCareersConnector(fixtureFetcher({ missingSecond: true }).fetcher).fetch(source());
  assert.equal(partial.complete, false);
  assert.equal(partial.listings.length, 1);
  const many = await new HtmlCareersConnector(fixtureFetcher({
    index: index.replace("of <strong>2</strong>", "of <strong>7</strong>"),
  }).fetcher).fetch(source());
  assert.equal(many.complete, false);
  assert.equal(many.listings.length, 2);
  assert.equal((await new HtmlCareersConnector(async () => "<html></html>").fetch(source())).complete, false);
});

test("Blip stops detail requests on HTTP 403 and retains only prior observations", async () => {
  const { fetcher, urls } = fixtureFetcher();
  const result = await new HtmlCareersConnector(async (context) => {
    if (context.url === secondUrl) {
      throw new ConnectorError("access denied", {
        provider: "html", sourceId: context.source.id,
        sourceName: context.source.name, url: context.url, status: 403,
      });
    }
    return fetcher(context);
  }).fetch(source());
  assert.equal(result.complete, false);
  assert.deepEqual(result.listings.map((item) => item.externalId), ["jr139409"]);
  assert.deepEqual(urls, [BLIP_JOBS_URL, firstUrl]);
});

test("rejects duplicate IDs, foreign links, mismatched details and unapproved source", async () => {
  const duplicate = index.replace('data-id="5903"', 'data-id="jr139409"');
  assert.equal(parseBlipIndex(duplicate).complete, false);
  assert.throws(
    () => parseBlipIndex(index.replace(firstUrl.replace("https://www.blip.pt", ""), "https://evil.example/jobs/jr139409/backend-developer-java/")),
    /authorized/,
  );
  const card = parseBlipIndex(index).cards[0];
  assert.throws(() => parseBlipDetail(firstDetail.replace('data-id="jr139409"', 'data-id="wrong"'), card), /identifiers/);
  await assert.rejects(() => new HtmlCareersConnector(fixtureFetcher().fetcher).fetch({
    ...source(), baseUrl: "https://evil.example/jobs/",
  }), /only registered careers pages/);
});

test("HTML fetch reports HTTP, redirect, size and timeout errors", async () => {
  const context = { provider: "html" as const, source: source(), url: BLIP_JOBS_URL };
  const response = (body: string, status = 200) =>
    new Response(body, { status, headers: { "content-type": "text/html" } });
  await assert.rejects(
    () => createHtmlFetcher({ fetchImplementation: async () => response("missing", 404) })(context),
    (error: unknown) => error instanceof ConnectorError && error.status === 404,
  );
  await assert.rejects(
    () => createHtmlFetcher({ fetchImplementation: async () => response("rate limited", 429) })(context),
    (error: unknown) => error instanceof ConnectorError && error.status === 429,
  );
  await assert.rejects(
    () => createHtmlFetcher({ fetchImplementation: async () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }) })(context),
    /302/,
  );
  await assert.rejects(
    () => createHtmlFetcher({ fetchImplementation: async () => response("x".repeat(2_000_001)) })(context),
    /read HTML response/,
  );
  await assert.rejects(
    () => createHtmlFetcher({
      timeoutMs: 5,
      fetchImplementation: async (_, init) => new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("timed out")));
      }),
    })(context),
    /HTML request failed/,
  );
});

test("HTML connector persists idempotently; partial, backfill and reclassification work", {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const suffix = randomUUID();
  const [company] = await db.insert(companies).values({
    name: `Blip test ${suffix}`,
    normalizedName: `blip-test-${suffix}`,
  }).returning();
  const [registered] = await db.insert(sources).values({
    companyId: company.id,
    ...source(),
    externalKey: `blip-fixture-${suffix}`,
    isActive: false,
  }).returning();
  try {
    const first = await collectSource(registered.id, { connector: new HtmlCareersConnector(fixtureFetcher().fetcher) });
    assert.equal(first.status, "success");
    assert.equal(first.created, 2);
    const initial = await db.select().from(sourceListings).where(eq(sourceListings.sourceId, registered.id));
    assert.equal(initial.length, 2);
    const original = new Map(initial.map((row) => [row.externalId, row]));
    const second = await collectSource(registered.id, { connector: new HtmlCareersConnector(fixtureFetcher().fetcher) });
    assert.equal(second.created, 0);
    assert.equal(second.updated, 0);
    assert.equal(second.unchanged, 2);
    const repeated = await db.select().from(sourceListings).where(eq(sourceListings.sourceId, registered.id));
    for (const row of repeated) {
      assert.equal(row.id, original.get(row.externalId)?.id);
      assert.equal(row.jobId, original.get(row.externalId)?.jobId);
      assert.equal(row.contentHash, original.get(row.externalId)?.contentHash);
    }

    const changed = await collectSource(registered.id, {
      connector: new HtmlCareersConnector(fixtureFetcher({
        first: firstDetail.replace("Build reliable Java services.", "Build reliable Java services and APIs."),
      }).fetcher),
    });
    assert.equal(changed.updated, 1);
    assert.equal(changed.created, 0);
    const [modified] = await db.select().from(sourceListings).where(eq(sourceListings.externalId, "jr139409"));
    assert.notEqual(modified.contentHash, original.get("jr139409")?.contentHash);
    assert.equal(modified.jobId, original.get("jr139409")?.jobId);

    const partial = await collectSource(registered.id, {
      connector: new HtmlCareersConnector(fixtureFetcher({ missingSecond: true }).fetcher),
    });
    assert.equal(partial.status, "partial");
    assert.equal(partial.missing, 0);
    const stillPresent = await db.select().from(sourceListings).where(eq(sourceListings.sourceId, registered.id));
    assert.equal(stillPresent.length, 2);
    assert.ok(stillPresent.every((row) => row.isPresent && row.consecutiveMisses === 0));

    const [detached] = stillPresent.filter((row) => row.externalId === "5903");
    await db.update(sourceListings).set({ jobId: null }).where(eq(sourceListings.id, detached.id));
    const backfill = await backfillCanonicalJobs({ sourceIds: [registered.id] });
    assert.equal(backfill.processed, 1);
    assert.equal(backfill.jobsCreated, 0);
    const [restored] = await db.select().from(sourceListings).where(eq(sourceListings.id, detached.id));
    assert.equal(restored.jobId, detached.jobId);
    const reclassified = await reclassifyJobs({ jobIds: stillPresent.map((row) => row.jobId!) });
    assert.equal(reclassified.found, 2);
    assert.equal(reclassified.updated, 0);
  } finally {
    const rows = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.companyId, company.id));
    await db.delete(sources).where(eq(sources.id, registered.id));
    if (rows.length) await db.delete(jobs).where(inArray(jobs.id, rows.map((row) => row.id)));
    await db.delete(companies).where(eq(companies.id, company.id));
    await closeDatabase();
  }
});
