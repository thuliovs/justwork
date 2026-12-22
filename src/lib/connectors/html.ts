import * as cheerio from "cheerio";

import { ConnectorError, ConnectorPayloadError, wrapConnectorError } from "./errors";
import { createHtmlFetcher } from "./http";
import type {
  ConnectorResult,
  ConnectorSource,
  HtmlFetcher,
  JobConnector,
  NormalizedJobListing,
  WorkplaceType,
} from "./types";

export const BLIP_JOBS_URL = "https://www.blip.pt/jobs/";
export const CREATE_IT_CAREERS_URL = "https://create.pt/careers";
const CREATE_IT_SITEMAP_URL = "https://create.pt/sitemap-en.xml";
const BLIP_ORIGIN = "https://www.blip.pt";
const CREATE_IT_ORIGIN = "https://create.pt";
const CREATE_IT_DETAIL_PATH = /^\/careers\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DETAIL_PATH = /^\/jobs\/([a-z0-9]+)\/[a-z0-9-]+\/$/i;
const MAX_DETAILS = 6;
const MAX_CREATE_PAGES = 12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function date(value: unknown): Date | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function accessDenied(error: unknown): boolean {
  return error instanceof ConnectorError && (error.status === 403 || error.status === 429);
}

function detailUrl(href: string): { url: string; id: string } {
  let url: URL;
  try {
    url = new URL(href, BLIP_JOBS_URL);
  } catch {
    throw new ConnectorPayloadError("html", "invalid job URL");
  }
  const match = url.pathname.match(DETAIL_PATH);
  if (
    url.origin !== BLIP_ORIGIN ||
    url.username || url.password || url.search || url.hash ||
    !match
  ) {
    throw new ConnectorPayloadError("html", "job URL is outside the authorized Blip paths");
  }
  return { url: url.href, id: match[1].toLowerCase() };
}

function createItDetailUrl(href: string): string {
  let url: URL;
  try {
    url = new URL(href, CREATE_IT_CAREERS_URL);
  } catch {
    throw new ConnectorPayloadError("html", "invalid Create IT job URL");
  }
  if (url.origin !== CREATE_IT_ORIGIN || url.username || url.password ||
      url.search || url.hash || !CREATE_IT_DETAIL_PATH.test(url.pathname)) {
    throw new ConnectorPayloadError("html", "Create IT job URL is outside authorized paths");
  }
  return url.href;
}

function safeApplyUrl(value: unknown): string | undefined {
  const candidate = text(value);
  if (!candidate) return undefined;
  try {
    const url = new URL(candidate);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    // An invalid destination is never followed or exposed.
  }
  return undefined;
}

function createItApplyUrl(value: unknown): string | undefined {
  const candidate = text(value);
  if (!candidate) return undefined;
  try {
    const url = new URL(candidate);
    if (url.protocol === "mailto:" && url.pathname.toLowerCase() === "carreiras@create.pt" &&
        !url.hash &&
        [...url.searchParams.keys()].every((key) => key === "subject" || key === "body")) {
      return url.href;
    }
  } catch {
    // Do not accept arbitrary mail destinations.
  }
  return undefined;
}

type Card = { externalId: string; title: string; url: string; locationText?: string };

export function parseBlipIndex(html: string) {
  const $ = cheerio.load(html);
  const results = $("#js-job-search-results");
  const countText = $(".job-count").first().text().replace(/\s+/g, " ").trim();
  const match = countText.match(/^Showing\s+(\d+)\s+to\s+(\d+)\s+of\s+(\d+)\s+matching jobs$/i);
  const total = match ? Number(match[3]) : null;
  const cards: Card[] = [];
  let invalid = 0;
  const seen = new Set<string>();

  results.find(".card.card-job").each((_, element) => {
    const card = $(element);
    const link = card.find(".card-title a.js-view-job").first();
    const id = text(card.find(".card-job-actions.js-job[data-id]").first().attr("data-id"))?.toLowerCase();
    const title = text(link.text());
    const href = link.attr("href");
    if (!id || !/^[a-z0-9]+$/.test(id) || !title || !href) {
      invalid += 1;
      return;
    }
    // Reject links outside the allowlist even when the remaining inventory is incomplete.
    const parsed = detailUrl(href);
    if (parsed.id !== id || seen.has(id)) {
      invalid += 1;
      return;
    }
    seen.add(id);
    cards.push({
      externalId: id,
      title,
      url: parsed.url,
      locationText: text(card.find(".job-meta li").first().text()),
    });
  });

  // The page must explicitly announce the complete first-page range.
  const complete = Boolean(
    results.length === 1 && match &&
    Number(match[1]) === 1 && Number(match[2]) === total &&
    total !== null && total > 0 && total <= MAX_DETAILS &&
    total === cards.length && invalid === 0,
  );
  return { cards, total, complete };
}

function jobPosting($: cheerio.CheerioAPI): Record<string, unknown> | undefined {
  for (const element of $('script[type="application/ld+json"]').toArray()) {
    try {
      const value: unknown = JSON.parse($(element).html() ?? "");
      const candidates = Array.isArray(value)
        ? value
        : isRecord(value) && Array.isArray(value["@graph"])
          ? value["@graph"]
          : [value];
      const job = candidates.find((candidate) =>
        isRecord(candidate) &&
        (candidate["@type"] === "JobPosting" ||
          (Array.isArray(candidate["@type"]) && candidate["@type"].includes("JobPosting"))),
      );
      if (isRecord(job)) return job;
    } catch {
      // Other JSON-LD blocks may be malformed; the HTML fields still provide evidence.
    }
  }
  return undefined;
}

function locationFromPosting(posting: Record<string, unknown> | undefined): string | undefined {
  const location = Array.isArray(posting?.jobLocation)
    ? posting.jobLocation[0]
    : posting?.jobLocation;
  if (!isRecord(location)) return undefined;
  const address = Array.isArray(location.address) ? location.address[0] : location.address;
  if (!isRecord(address)) return undefined;
  const parts = [text(address.addressLocality), text(address.addressCountry)].filter(Boolean);
  return parts.length ? parts.join(", ") : undefined;
}

export function parseBlipDetail(html: string, card: Card): NormalizedJobListing {
  const $ = cheerio.load(html);
  const detail = $("#js-job-detail");
  if (detail.length !== 1) throw new ConnectorPayloadError("html", "missing job detail");
  const id = text(detail.attr("data-id"))?.toLowerCase();
  const marker = text($('meta[name="JobIdentifier"]').attr("content"))?.toLowerCase();
  const posting = jobPosting($);
  const structuredId = text(posting?.identifier)?.toLowerCase();
  if (id !== card.externalId || (marker && marker !== id) || (structuredId && structuredId !== id)) {
    throw new ConnectorPayloadError("html", "job identifiers disagree");
  }
  const canonical = text($('link[rel="canonical"]').attr("href"));
  const canonicalUrl = canonical ? detailUrl(canonical).url : card.url;
  if (canonicalUrl !== card.url) throw new ConnectorPayloadError("html", "canonical URL disagrees with card");
  const structuredUrl = text(posting?.url);
  if (structuredUrl && detailUrl(structuredUrl).url !== card.url) {
    throw new ConnectorPayloadError("html", "structured URL disagrees with card");
  }
  const heading = text($("h1.hero-heading").first().text());
  const title = text(posting?.title) ?? heading;
  if (!title || title !== card.title || (heading && heading !== title)) {
    throw new ConnectorPayloadError("html", "job titles disagree");
  }
  const organization = posting?.hiringOrganization;
  const companyName = isRecord(organization) ? text(organization.name) : undefined;
  const article = detail.find("article.cms-content").first();
  const description = text(article.text().replace(/\s+/g, " ")) ??
    (text(posting?.description)
      ? text(cheerio.load(text(posting?.description)!).text().replace(/\s+/g, " "))
      : undefined);
  const locationText = card.locationText ??
    text($(".hero .job-meta li").first().text()) ??
    locationFromPosting(posting);
  const workplaceType: WorkplaceType | undefined =
    posting?.jobLocationType === "TELECOMMUTE" ? "remote" : undefined;
  const applyUrl = safeApplyUrl($("#js-apply-external").attr("href"));
  const postedAt = date(posting?.datePosted);
  const validThrough = date(posting?.validThrough);

  const rawPayload: BlipRawPayload = {
    schemaVersion: 1,
    provider: "blip",
    externalId: id,
    title,
    sourceUrl: card.url,
    canonicalUrl,
    ...(companyName ? { companyName } : {}),
    ...(applyUrl ? { applyUrl } : {}),
    ...(description ? { description } : {}),
    ...(locationText ? { locationText } : {}),
    ...(workplaceType ? { workplaceType } : {}),
    ...(postedAt ? { postedAt: postedAt.toISOString() } : {}),
    ...(validThrough ? { validThrough: validThrough.toISOString() } : {}),
  };
  return parseBlipPayload(rawPayload);
}

type BlipRawPayload = {
  schemaVersion: 1;
  provider: "blip";
  externalId: string;
  title: string;
  sourceUrl: string;
  canonicalUrl: string;
  companyName?: string;
  applyUrl?: string;
  description?: string;
  locationText?: string;
  workplaceType?: WorkplaceType;
  postedAt?: string;
  validThrough?: string;
};

export function parseBlipPayload(payload: unknown): NormalizedJobListing {
  if (!isRecord(payload) || payload.schemaVersion !== 1 || payload.provider !== "blip") {
    throw new ConnectorPayloadError("html", "unsupported stored payload version");
  }
  const externalId = text(payload.externalId);
  const title = text(payload.title);
  const sourceUrl = text(payload.sourceUrl);
  const canonicalUrl = text(payload.canonicalUrl);
  if (!externalId || !title || !sourceUrl || !canonicalUrl ||
      !/^[a-z0-9]+$/.test(externalId) ||
      detailUrl(sourceUrl).id !== externalId ||
      detailUrl(canonicalUrl).url !== sourceUrl) {
    throw new ConnectorPayloadError("html", "invalid stored listing identity");
  }
  const policy = payload.workplaceType;
  if (policy !== undefined && !["remote", "hybrid", "onsite", "unknown"].includes(String(policy))) {
    throw new ConnectorPayloadError("html", "invalid workplace type");
  }
  return {
    externalId,
    title,
    sourceUrl,
    canonicalUrl,
    companyName: text(payload.companyName),
    applyUrl: safeApplyUrl(payload.applyUrl),
    description: text(payload.description),
    locationText: text(payload.locationText),
    workplaceType: policy as WorkplaceType | undefined,
    postedAt: date(payload.postedAt),
    validThrough: date(payload.validThrough),
    rawPayload: payload,
  };
}

export function parseCreateItIndex(html: string): { titles: string[]; valid: boolean } {
  const $ = cheerio.load(html);
  const headings = $("#open-positions");
  const sections = headings.closest(".collapsible").find(".c-collapse");
  if (headings.length !== 1 || sections.length !== 1) return { titles: [], valid: false };
  const buttons = sections.find("button");
  const titles = buttons.map((_, element) =>
    text($(element).find(".header-text .title").text())).get();
  const realTitles = titles.filter((title) => title !== "Spontaneous Job Application");
  return {
    titles: realTitles,
    valid: buttons.length > 0 && buttons.length === titles.length &&
      realTitles.length > 0 && realTitles.length <= MAX_CREATE_PAGES &&
      new Set(realTitles).size === realTitles.length,
  };
}

export function parseCreateItSitemap(xml: string): { urls: string[]; valid: boolean } {
  const $ = cheerio.load(xml, { xml: true });
  if ($("urlset").length !== 1 || $("url").length === 0) return { urls: [], valid: false };
  const urls: string[] = [];
  let valid = true;
  $("url > loc").each((_, element) => {
    const location = text($(element).text());
    if (!location) {
      valid = false;
      return;
    }
    // Other pages in the official sitemap are not job candidates.
    let url: URL;
    try {
      url = new URL(location);
    } catch {
      valid = false;
      return;
    }
    if (!CREATE_IT_DETAIL_PATH.test(url.pathname)) return;
    try {
      urls.push(createItDetailUrl(location));
    } catch {
      valid = false;
    }
  });
  return { urls, valid: valid && urls.length <= MAX_CREATE_PAGES &&
    new Set(urls).size === urls.length };
}

export function parseCreateItDetail(
  html: string,
  url: string,
): NormalizedJobListing | null {
  const sourceUrl = createItDetailUrl(url);
  const $ = cheerio.load(html);
  const posting = jobPosting($);
  if (!posting) return null; // Non-job career page from the official sitemap.
  const canonical = text($('link[rel="canonical"]').attr("href"));
  if (!canonical || createItDetailUrl(canonical) !== sourceUrl) {
    throw new ConnectorPayloadError("html", "Create IT canonical URL disagrees with sitemap");
  }
  const title = text($("h1").first().text());
  if (!title || title !== text(posting.title)) {
    throw new ConnectorPayloadError("html", "Create IT job title disagrees with JSON-LD");
  }
  const identifier = posting.identifier;
  const externalId = isRecord(identifier) ? text(identifier.value) : text(identifier);
  if (!externalId || !/^[a-z0-9-]+$/i.test(externalId)) {
    throw new ConnectorPayloadError("html", "Create IT job identifier is missing");
  }
  const organization = posting.hiringOrganization;
  const companyName = isRecord(organization) ? text(organization.name) : undefined;
  const richtext = $(".content-view-richtext").first();
  richtext.find("script, style, iframe, object, embed").remove();
  const description = text(richtext.text().replace(/\s+/g, " ")) ??
    text(posting.description);
  if (!description) throw new ConnectorPayloadError("html", "Create IT job description is missing");
  const locationText = locationFromPosting(posting);
  const policy = posting.jobLocationType;
  const workplaceType: WorkplaceType | undefined = policy === "HYBRID"
    ? "hybrid" : policy === "TELECOMMUTE" ? "remote" : undefined;
  const postedAt = date(posting.datePosted);
  const validThrough = date(posting.validThrough);
  const applyUrl = createItApplyUrl(richtext.find('a[href^="mailto:"]').first().attr("href"));
  const rawPayload: CreateItRawPayload = {
    schemaVersion: 1,
    provider: "create-it",
    externalId,
    title,
    sourceUrl,
    canonicalUrl: sourceUrl,
    ...(companyName ? { companyName } : {}),
    ...(description ? { description } : {}),
    ...(locationText ? { locationText } : {}),
    ...(workplaceType ? { workplaceType } : {}),
    ...(applyUrl ? { applyUrl } : {}),
    ...(postedAt ? { postedAt: postedAt.toISOString() } : {}),
    ...(validThrough ? { validThrough: validThrough.toISOString() } : {}),
  };
  return parseCreateItPayload(rawPayload);
}

type CreateItRawPayload = Omit<BlipRawPayload, "provider"> & { provider: "create-it" };

export function parseCreateItPayload(payload: unknown): NormalizedJobListing {
  if (!isRecord(payload) || payload.schemaVersion !== 1 || payload.provider !== "create-it") {
    throw new ConnectorPayloadError("html", "unsupported Create IT stored payload version");
  }
  const externalId = text(payload.externalId);
  const title = text(payload.title);
  const sourceUrl = text(payload.sourceUrl);
  const canonicalUrl = text(payload.canonicalUrl);
  if (!externalId || !/^[a-z0-9-]+$/i.test(externalId) || !title ||
      !sourceUrl || !canonicalUrl ||
      createItDetailUrl(sourceUrl) !== createItDetailUrl(canonicalUrl) ||
      sourceUrl !== createItDetailUrl(sourceUrl)) {
    throw new ConnectorPayloadError("html", "invalid Create IT stored listing identity");
  }
  const workplaceType = payload.workplaceType;
  if (workplaceType !== undefined &&
      !["remote", "hybrid", "onsite", "unknown"].includes(String(workplaceType))) {
    throw new ConnectorPayloadError("html", "invalid Create IT workplace type");
  }
  return {
    externalId,
    title,
    sourceUrl,
    canonicalUrl,
    companyName: text(payload.companyName),
    description: text(payload.description),
    locationText: text(payload.locationText),
    workplaceType: workplaceType as WorkplaceType | undefined,
    applyUrl: createItApplyUrl(payload.applyUrl),
    postedAt: date(payload.postedAt),
    validThrough: date(payload.validThrough),
    rawPayload: payload,
  };
}

export function parseHtmlPayload(payload: unknown): NormalizedJobListing {
  if (isRecord(payload) && payload.provider === "create-it") return parseCreateItPayload(payload);
  return parseBlipPayload(payload);
}

async function collectCreateIt(source: ConnectorSource, getHtml: HtmlFetcher): Promise<ConnectorResult> {
  const context = { provider: "html" as const, source, url: CREATE_IT_CAREERS_URL };
  let index: ReturnType<typeof parseCreateItIndex>;
  let sitemap: ReturnType<typeof parseCreateItSitemap>;
  try {
    index = parseCreateItIndex(await getHtml(context));
    sitemap = parseCreateItSitemap(await getHtml({ ...context, url: CREATE_IT_SITEMAP_URL }));
  } catch (error) {
    throw wrapConnectorError("Create IT index fetch failed", context, error);
  }
  const listings: NormalizedJobListing[] = [];
  let complete = index.valid && sitemap.valid;
  if (sitemap.urls.length > MAX_CREATE_PAGES) complete = false;
  const expected = new Set(index.titles);
  const matched = new Set<string>();
  const identifiers = new Set<string>();
  for (const url of sitemap.urls.slice(0, MAX_CREATE_PAGES)) {
    try {
      const listing = parseCreateItDetail(await getHtml({ ...context, url }), url);
      if (!listing) continue;
      if (!expected.has(listing.title) || matched.has(listing.title) ||
          identifiers.has(listing.externalId)) {
        complete = false;
        continue;
      }
      matched.add(listing.title);
      identifiers.add(listing.externalId);
      listings.push(listing);
    } catch (error) {
      // Preserve listings already fetched, but stop requesting when access is denied.
      complete = false;
      if (accessDenied(error)) break;
    }
  }
  return {
    provider: "html",
    sourceId: source.id,
    requestUrl: CREATE_IT_CAREERS_URL,
    fetchedAt: new Date(),
    complete: complete && matched.size === expected.size && matched.size > 0,
    listings,
  };
}

export class HtmlCareersConnector implements JobConnector {
  readonly provider = "html" as const;

  constructor(private readonly getHtml: HtmlFetcher = createHtmlFetcher({ allowXml: true })) {}

  async fetch(source: ConnectorSource): Promise<ConnectorResult> {
    if (source.type !== "html") {
      throw new ConnectorPayloadError("html", "unsupported source type");
    }
    if (source.baseUrl === CREATE_IT_CAREERS_URL) {
      return collectCreateIt(source, this.getHtml);
    }
    if (source.baseUrl !== BLIP_JOBS_URL) {
      throw new ConnectorPayloadError("html", "only registered careers pages are supported");
    }
    const context = { provider: this.provider, source, url: BLIP_JOBS_URL } as const;
    let index: ReturnType<typeof parseBlipIndex>;
    try {
      index = parseBlipIndex(await this.getHtml(context));
    } catch (error) {
      throw wrapConnectorError("Blip index fetch failed", context, error);
    }
    const listings: NormalizedJobListing[] = [];
    let complete = index.complete;
    for (const card of index.cards.slice(0, MAX_DETAILS)) {
      const detailContext = { ...context, url: card.url };
      try {
        listings.push(parseBlipDetail(await this.getHtml(detailContext), card));
      } catch (error) {
        // A missing detail cannot imply removal; a denial stops remaining requests.
        complete = false;
        if (accessDenied(error)) break;
      }
    }
    return {
      provider: this.provider,
      sourceId: source.id,
      requestUrl: BLIP_JOBS_URL,
      fetchedAt: new Date(),
      complete: complete && listings.length === index.total,
      listings,
    };
  }
}
