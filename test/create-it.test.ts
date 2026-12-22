import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { and, eq, inArray } from "drizzle-orm";

import {
  CREATE_IT_CAREERS_URL,
  HtmlCareersConnector,
  parseCreateItDetail,
  parseCreateItIndex,
  parseCreateItSitemap,
} from "../src/lib/connectors/html";
import { ConnectorError } from "../src/lib/connectors/errors";
import type { ConnectorSource, HtmlFetcher } from "../src/lib/connectors/types";
import { closeDatabase, db } from "../src/lib/db";
import { companies, jobs, sourceListings, sourceRuns, sources } from "../src/lib/db/schema";
import { backfillCanonicalJobs } from "../src/lib/jobs/backfill";
import { reclassifyJobs } from "../src/lib/jobs/classification";
import { parseStoredListing } from "../src/lib/jobs/stored-listing";
import { collectSource } from "../src/lib/sources/collect-source";

function fixture(name: string, extension = "html") {
  return readFileSync(new URL(`./fixtures/${name}.${extension}`, import.meta.url), "utf8");
}

const index = fixture("create-it-list");
const sitemap = fixture("create-it-sitemap", "xml");
const fullStack = fixture("create-it-full-stack");
const junior = fixture("create-it-junior");
const software = fixture("create-it-software");
const benefits = fixture("create-it-benefits");
const details = new Map([
  ["https://create.pt/careers/full-stack-software-developer", fullStack],
  ["https://create.pt/careers/junior-software-developer", junior],
  ["https://create.pt/careers/software-developer", software],
  ["https://create.pt/careers/our-benefits", benefits],
]);
const sitemapUrl = "https://create.pt/sitemap-en.xml";

function source(id = randomUUID()): ConnectorSource {
  return {
    id,
    type: "html",
    name: "Create IT — HTML Careers",
    baseUrl: CREATE_IT_CAREERS_URL,
    externalKey: `create-it-test-${id}`,
    configJson: {},
  };
}

function fixtureFetcher(options: {
  index?: string;
  sitemap?: string;
  fullStack?: string;
  missing?: string;
} = {}): { fetcher: HtmlFetcher; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetcher: async ({ url }) => {
      urls.push(url);
      if (url === CREATE_IT_CAREERS_URL) return options.index ?? index;
      if (url === sitemapUrl) return options.sitemap ?? sitemap;
      if (url === options.missing) throw new Error("detail unavailable");
      if (url === "https://create.pt/careers/full-stack-software-developer" && options.fullStack) return options.fullStack;
      const html = details.get(url);
      if (!html) throw new Error(`unexpected URL ${url}`);
      return html;
    },
  };
}

test("extracts three real-shaped jobs, not spontaneous applications or benefits", async () => {
  const { fetcher, urls } = fixtureFetcher();
  const result = await new HtmlCareersConnector(fetcher).fetch(source());
  assert.equal(result.complete, true);
  assert.equal(result.listings.length, 3);
  assert.deepEqual(urls, [CREATE_IT_CAREERS_URL, sitemapUrl, ...details.keys()]);
  assert.deepEqual(result.listings.map((item) => item.externalId),
    ["FULLSTACK-DEV-2025", "JUNIOR-DEV-2024", "SOFT-DEV-2025"]);
  const [first, second] = result.listings;
  assert.equal(first.companyName, "Create IT");
  assert.equal(first.locationText, "Lisbon, PT");
  assert.equal(first.workplaceType, "hybrid");
  assert.match(first.applyUrl ?? "", /^mailto:carreiras@create\.pt/);
  assert.equal(first.postedAt?.toISOString(), "2025-01-31T00:00:00.000Z");
  assert.equal(second.workplaceType, undefined);
  assert.deepEqual(parseStoredListing("html", JSON.parse(JSON.stringify(first.rawPayload))).externalId, first.externalId);
  assert.equal(parseCreateItDetail(benefits, "https://create.pt/careers/our-benefits"), null);
});

test("unannounced jobs, malformed inventory, duplicate IDs and invalid URLs remain partial", async () => {
  assert.equal(parseCreateItIndex("<html>200 OK</html>").valid, false);
  assert.equal(parseCreateItSitemap("<html></html>").valid, false);
  const { fetcher } = fixtureFetcher({
    index: index.replace("<div class=\"title\">Software Developer</div>", "<div class=\"title\">Unknown Role</div>"),
  });
  assert.equal((await new HtmlCareersConnector(fetcher).fetch(source())).complete, false);
  const missing = await new HtmlCareersConnector(fixtureFetcher({
    missing: "https://create.pt/careers/junior-software-developer",
  }).fetcher).fetch(source());
  assert.equal(missing.complete, false);
  assert.equal(missing.listings.length, 2);
  const duplicate = await new HtmlCareersConnector(fixtureFetcher({
    fullStack: fullStack.replace("FULLSTACK-DEV-2025", "JUNIOR-DEV-2024"),
  }).fetcher).fetch(source());
  assert.equal(duplicate.complete, false);
  assert.equal(duplicate.listings.length, 2);
  const foreign = parseCreateItSitemap(sitemap.replace(
    "https://create.pt/careers/software-developer",
    "https://evil.example/careers/software-developer",
  ));
  assert.equal(foreign.valid, false);
  assert.equal(foreign.urls.includes("https://evil.example/careers/software-developer"), false);
  assert.throws(() => parseCreateItDetail(fullStack, "https://evil.example/careers/software-developer"), /authorized/);
  assert.throws(() => parseStoredListing("html", { provider: "create-it", schemaVersion: 2 }), /version/);
});

test("Create IT stops after HTTP 429, preserving fetched listings as partial", async () => {
  const { fetcher, urls } = fixtureFetcher();
  const deniedUrl = "https://create.pt/careers/junior-software-developer";
  const result = await new HtmlCareersConnector(async (context) => {
    if (context.url === deniedUrl) {
      throw new ConnectorError("rate limited", {
        provider: "html", sourceId: context.source.id,
        sourceName: context.source.name, url: context.url, status: 429,
      });
    }
    return fetcher(context);
  }).fetch(source());
  assert.equal(result.complete, false);
  assert.deepEqual(result.listings.map((item) => item.externalId), ["FULLSTACK-DEV-2025"]);
  assert.deepEqual(urls, [
    CREATE_IT_CAREERS_URL,
    sitemapUrl,
    "https://create.pt/careers/full-stack-software-developer",
  ]);
});

test("Create IT HTML connector persists repeat runs, changes, partials and offline reprocessing", {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const suffix = randomUUID();
  const [company] = await db.insert(companies).values({
    name: `Create IT integration ${suffix}`,
    normalizedName: `create-it-integration-${suffix}`,
  }).returning();
  let registered: { id: string } | undefined;
  try {
    [registered] = await db.insert(sources).values({
      ...source(), companyId: company.id, isActive: false,
    }).returning({ id: sources.id });
    const first = await collectSource(registered.id, {
      connector: new HtmlCareersConnector(fixtureFetcher().fetcher),
    });
    assert.equal(first.status, "success");
    assert.equal(first.created, 3);
    const before = await db.select().from(sourceListings).where(eq(sourceListings.sourceId, registered.id));
    assert.equal(before.length, 3);
    const original = new Map(before.map((row) => [row.externalId, row]));
    const second = await collectSource(registered.id, {
      connector: new HtmlCareersConnector(fixtureFetcher().fetcher),
    });
    assert.equal(second.status, "success");
    assert.deepEqual([second.created, second.updated, second.unchanged], [0, 0, 3]);
    const after = await db.select().from(sourceListings).where(eq(sourceListings.sourceId, registered.id));
    for (const row of after) {
      assert.equal(row.id, original.get(row.externalId)?.id);
      assert.equal(row.jobId, original.get(row.externalId)?.jobId);
      assert.equal(row.contentHash, original.get(row.externalId)?.contentHash);
    }
    const changed = await collectSource(registered.id, {
      connector: new HtmlCareersConnector(fixtureFetcher({
        fullStack: fullStack.replace("<p>Build software with a cross-functional team.</p>",
          "<p>Build reliable services with a cross-functional team.</p>"),
      }).fetcher),
    });
    assert.equal(changed.updated, 1);
    const [modified] = await db.select().from(sourceListings).where(and(
      eq(sourceListings.sourceId, registered.id), eq(sourceListings.externalId, "FULLSTACK-DEV-2025"),
    ));
    assert.notEqual(modified.contentHash, original.get(modified.externalId)?.contentHash);
    const partial = await collectSource(registered.id, {
      connector: new HtmlCareersConnector(fixtureFetcher({
        missing: "https://create.pt/careers/software-developer",
      }).fetcher),
    });
    assert.equal(partial.status, "partial");
    assert.equal(partial.missing, 0);
    const stillPresent = await db.select().from(sourceListings).where(eq(sourceListings.sourceId, registered.id));
    assert.ok(stillPresent.every((row) => row.isPresent && row.consecutiveMisses === 0));
    const detached = stillPresent.find((row) => row.externalId === "JUNIOR-DEV-2024")!;
    await db.update(sourceListings).set({ jobId: null }).where(eq(sourceListings.id, detached.id));
    assert.equal((await backfillCanonicalJobs({ sourceIds: [registered.id] })).processed, 1);
    const [restored] = await db.select().from(sourceListings).where(eq(sourceListings.id, detached.id));
    assert.equal(restored.jobId, detached.jobId);
    assert.equal((await reclassifyJobs({ jobIds: stillPresent.map((row) => row.jobId!) })).found, 3);
    assert.equal((await db.select().from(sourceRuns).where(eq(sourceRuns.sourceId, registered.id))).length, 4);
  } finally {
    const rows = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.companyId, company.id));
    if (registered) await db.delete(sources).where(eq(sources.id, registered.id));
    if (rows.length) await db.delete(jobs).where(inArray(jobs.id, rows.map((row) => row.id)));
    await db.delete(companies).where(eq(companies.id, company.id));
    await closeDatabase();
  }
});
