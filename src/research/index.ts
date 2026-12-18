import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildProspectBrief } from "../brief/index.js";
import { assertPublicHttpUrl } from "../compliance/index.js";
import type { OfferParams, ProspectBrief, ResearchResult } from "../types.js";
import { ProspectBriefSchema } from "../types.js";
import { crawlWithApify, hasApifyToken } from "./apify.js";
import { hasOlostepKey, scrapeWithOlostep } from "./olostep.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.resolve(__dirname, "../../fixtures/sample-brief.json");

export function getOfferParams(overrides?: Partial<OfferParams>): OfferParams {
  return {
    offer:
      overrides?.offer?.trim() ||
      process.env.OFFER?.trim() ||
      "BetterSales — turns public company research into better sales calls",
    icp:
      overrides?.icp?.trim() ||
      process.env.ICP?.trim() ||
      "B2B sellers and teams that run sales calls (EU/AT)",
  };
}

export async function loadFixtureBrief(
  offerParams?: OfferParams,
): Promise<ProspectBrief> {
  const raw = JSON.parse(await readFile(FIXTURE_PATH, "utf8")) as ProspectBrief;
  const brief = ProspectBriefSchema.parse(raw);
  const params = offerParams ?? getOfferParams();
  return {
    ...brief,
    suggestedOffer: `${params.offer} — demo fixture for ${brief.companyName}`,
    icp: params.icp,
    researchProvider: "fixture",
  };
}

export async function researchCompany(input: {
  url: string;
  offer?: string;
  icp?: string;
  forceFixture?: boolean;
}): Promise<ResearchResult> {
  const offerParams = getOfferParams({ offer: input.offer, icp: input.icp });
  const warnings: string[] = [];
  const forceFixture =
    input.forceFixture ||
    process.env.USE_FIXTURE === "true" ||
    process.env.USE_FIXTURE === "1";

  if (forceFixture) {
    const brief = await loadFixtureBrief(offerParams);
    return { brief, provider: "fixture", warnings: ["USE_FIXTURE=true"] };
  }

  const parsed = assertPublicHttpUrl(input.url);
  const startUrl = parsed.toString();

  if (hasOlostepKey()) {
    try {
      const result = await scrapeWithOlostep(
        startUrl,
        process.env.OLOSTEP_API_KEY!,
      );
      const brief = buildProspectBrief({
        startUrl,
        sources: result.sources,
        facts: result.facts,
        offerParams,
        researchProvider: "olostep",
      });
      return {
        brief,
        provider: "olostep",
        warnings,
        rawPreview: result.markdownPreview,
      };
    } catch (err) {
      warnings.push(
        `Olostep failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    warnings.push("OLOSTEP_API_KEY missing — skipping Olostep");
  }

  if (hasApifyToken()) {
    try {
      const result = await crawlWithApify(startUrl, process.env.APIFY_TOKEN!);
      const brief = buildProspectBrief({
        startUrl,
        sources: result.sources,
        facts: result.facts,
        offerParams,
        researchProvider: "apify",
        extraComplianceNotes: ["Apify fallback crawl (depth 1, ≤5 pages)"],
      });
      return {
        brief,
        provider: "apify",
        warnings,
        rawPreview: result.markdownPreview,
      };
    } catch (err) {
      warnings.push(
        `Apify failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    warnings.push("APIFY_TOKEN missing — skipping Apify");
  }

  warnings.push("Falling back to offline fixture brief");
  const brief = await loadFixtureBrief(offerParams);
  // Keep the user's URL as an extra source note for demo honesty
  brief.sources = [
    {
      url: startUrl,
      fetchedAt: new Date().toISOString(),
    },
    ...brief.sources,
  ];
  brief.summary = `[Offline fixture — live scrape unavailable] Requested: ${startUrl}. ${brief.summary}`;
  return { brief, provider: "fixture", warnings };
}
