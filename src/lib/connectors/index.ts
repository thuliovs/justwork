import { AshbyConnector } from "./ashby";
import { GreenhouseConnector } from "./greenhouse";
import { HtmlCareersConnector } from "./html";
import { LeverConnector } from "./lever";
import type { JobConnector, SupportedSourceType } from "./types";

const connectors: Record<SupportedSourceType, JobConnector> = {
  greenhouse: new GreenhouseConnector(),
  lever: new LeverConnector(),
  ashby: new AshbyConnector(),
  html: new HtmlCareersConnector(),
};

export function getConnector(provider: string): JobConnector | undefined {
  if (provider !== "greenhouse" && provider !== "lever" && provider !== "ashby" && provider !== "html") {
    return undefined;
  }

  return connectors[provider];
}

export { AshbyConnector, GreenhouseConnector, LeverConnector, HtmlCareersConnector };
export { ConnectorError, ConnectorPayloadError } from "./errors";
export { createJsonFetcher, createHtmlFetcher, fetchJson, fetchHtml } from "./http";
export type {
  ConnectorResult,
  ConnectorSource,
  JobConnector,
  HtmlFetcher,
  NormalizedJobListing,
  SupportedSourceType,
  WorkplaceType,
} from "./types";
