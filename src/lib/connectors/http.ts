import { ConnectorError } from "./errors";
import type { ConnectorRequestContext, HtmlFetcher, JsonFetcher } from "./types";

const DEFAULT_TIMEOUT_MS = 15_000;

type FetchJsonOptions = {
  timeoutMs?: number;
  fetchImplementation?: typeof fetch;
};

export function createJsonFetcher({
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImplementation = fetch,
}: FetchJsonOptions = {}): JsonFetcher {
  return async (context: ConnectorRequestContext) => {
    let response: Response;

    try {
      response = await fetchImplementation(context.url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "justwork/0.1 (+personal job radar)",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new ConnectorError(`HTTP request failed: ${detail}`, {
        provider: context.provider,
        sourceId: context.source.id,
        sourceName: context.source.name,
        url: context.url,
        cause,
      });
    }

    if (!response.ok) {
      const responseText = await response.text().catch(() => "");
      const suffix = responseText ? `: ${responseText.slice(0, 200)}` : "";

      throw new ConnectorError(
        `HTTP request returned ${response.status} ${response.statusText}${suffix}`,
        {
          provider: context.provider,
          sourceId: context.source.id,
          sourceName: context.source.name,
          url: context.url,
          status: response.status,
        },
      );
    }

    try {
      return await response.json();
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new ConnectorError(`Response is not valid JSON: ${detail}`, {
        provider: context.provider,
        sourceId: context.source.id,
        sourceName: context.source.name,
        url: context.url,
        status: response.status,
        cause,
      });
    }
  };
}

export const fetchJson = createJsonFetcher();

const MAX_HTML_BYTES = 2_000_000;

export function createHtmlFetcher({
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImplementation = fetch,
  allowXml = false,
}: FetchJsonOptions & { allowXml?: boolean } = {}): HtmlFetcher {
  return async (context) => {
    let response: Response;
    try {
      response = await fetchImplementation(context.url, {
        headers: {
          Accept: allowXml ? "text/html, application/xml" : "text/html",
          "User-Agent": "justwork/0.1 (+personal job radar)",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      throw new ConnectorError("HTML request failed", {
        provider: context.provider,
        sourceId: context.source.id,
        sourceName: context.source.name,
        url: context.url,
        cause,
      });
    }

    const options = {
      provider: context.provider,
      sourceId: context.source.id,
      sourceName: context.source.name,
      url: context.url,
      status: response.status,
    };
    if (!response.ok) throw new ConnectorError(`HTML request returned ${response.status}`, options);
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (!contentType.includes("text/html") &&
        !(allowXml && (contentType.includes("application/xml") || contentType.includes("text/xml")))) {
      throw new ConnectorError("Response is not HTML or authorized XML", options);
    }
    const advertisedSize = Number(response.headers.get("content-length"));
    if (advertisedSize > MAX_HTML_BYTES) throw new ConnectorError("HTML response too large", options);
    if (!response.body) throw new ConnectorError("HTML response has no body", options);

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let html = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_HTML_BYTES) throw new Error("HTML response too large");
        html += decoder.decode(value, { stream: true });
      }
      html += decoder.decode();
      return html;
    } catch (cause) {
      throw new ConnectorError("Could not read HTML response", { ...options, cause });
    } finally {
      void reader.cancel().catch(() => undefined);
    }
  };
}

export const fetchHtml = createHtmlFetcher();
