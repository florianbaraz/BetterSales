import { constants as fsConstants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPersonBrief, buildProspectBrief } from "../brief/index.js";
import { assertPublicHttpUrl } from "../compliance/index.js";
import type {
  ConsentRecord,
  OfferParams,
  ProspectBrief,
  ResearchFocusKey,
  ResearchResult,
} from "../types.js";
import { ProspectBriefSchema } from "../types.js";
import { crawlWithApify, hasApifyToken } from "./apify.js";
import { hasOlostepKey, scrapeWithOlostep } from "./olostep.js";
import { enrichPerson, sortSignals } from "./enrich.js";
import { buildPublicLeadUrls, researchPersonPages } from "./person.js";
import {
  emitBriefFields,
  emitProgress,
  type ResearchProgressSink,
} from "./progress.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANY_FIXTURE = "sample-brief.json";
const PERSON_FIXTURE = "sample-person-brief.json";

function publicScraperFailure(provider: "Olostep" | "Apify", err: unknown): string {
  console.error(`${provider} research failed`, err);
  return `${provider} failed`;
}

/** Resolve fixtures for local, dist/, and Vercel serverless (cwd + traced copy). */
async function resolveFixturePath(filename: string): Promise<string> {
  const candidates = [
    path.join(process.cwd(), "fixtures", filename),
    path.resolve(__dirname, "../../fixtures", filename),
    path.resolve(__dirname, "../../../fixtures", filename),
    path.resolve(__dirname, "../../../../fixtures", filename),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate, fsConstants.R_OK);
      return candidate;
    } catch {
      // try next
    }
  }
  throw new Error(
    `ENOENT fixture ${filename} (tried: ${candidates.join(" | ")})`,
  );
}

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

/** Without an explicit offer, pitch what is being sold instead of the BetterSales default. */
function effectiveOffer(input: {
  offer?: string;
  productSold?: string;
}): string | undefined {
  return input.offer?.trim() || input.productSold?.trim() || undefined;
}

export async function loadFixtureBrief(
  offerParams?: OfferParams,
): Promise<ProspectBrief> {
  const fixturePath = await resolveFixturePath(COMPANY_FIXTURE);
  const raw = JSON.parse(await readFile(fixturePath, "utf8")) as ProspectBrief;
  const brief = ProspectBriefSchema.parse(raw);
  const params = offerParams ?? getOfferParams();
  return {
    ...brief,
    suggestedOffer: `${params.offer} — demo fixture for ${brief.companyName}`,
    icp: params.icp,
    researchProvider: "fixture",
    researchMode: brief.researchMode ?? "company",
  };
}

/** Domain from lead email — never invent a demo host. */
function domainFromLeadEmail(leadEmail: string): string {
  const m = leadEmail
    .trim()
    .toLowerCase()
    .match(/@([a-z0-9.-]+\.[a-z]{2,})$/i);
  return m?.[1] ?? "person-lead";
}

/**
 * Offline person fixture must follow the typed lead. The sample JSON is a
 * Florian / tulimoa.com template — do not keep that domain, company, or
 * sources when researching anyone else.
 */
export async function loadPersonFixtureBrief(input: {
  leadName: string;
  leadEmail: string;
  consent: ConsentRecord;
  focus?: ResearchFocusKey[];
  offerParams?: OfferParams;
}): Promise<ProspectBrief> {
  const fixturePath = await resolveFixturePath(PERSON_FIXTURE);
  const raw = JSON.parse(
    await readFile(fixturePath, "utf8"),
  ) as ProspectBrief;
  const params = input.offerParams ?? getOfferParams();
  const focus = input.focus ?? [];
  const leadName = input.leadName.trim();
  const leadEmail = input.leadEmail.trim().toLowerCase();
  const domain = domainFromLeadEmail(leadEmail);
  const now = new Date().toISOString();
  const isDemoTemplateLead =
    domain === "tulimoa.com" && /^florian\s+baraz$/i.test(leadName);

  let signals = (raw.personSignals ?? []).filter(
    (s) => !focus.length || focus.includes(s.key),
  );
  // Ensure income stays unknown/low
  for (const s of signals) {
    if (s.key === "income_level" && s.confidence !== "unknown") {
      s.confidence = "low";
    }
  }
  if (!isDemoTemplateLead) {
    // Drop Florian-specific hypotheses; keep unknown placeholders only.
    signals = signals.map((s) => {
      if (s.key === "income_level") {
        return {
          ...s,
          value: "unknown — never invent income; no high-confidence claim",
          confidence: "unknown" as const,
          rationale:
            "EU/AT: income inferences must stay low-confidence or unknown",
        };
      }
      return {
        ...s,
        value: "unknown — no explicit public statement found",
        confidence: "unknown" as const,
        rationale: "Offline fixture for typed lead — not live scrape evidence",
      };
    });
  }

  const brief = ProspectBriefSchema.parse({
    ...raw,
    companyName: leadName,
    domain,
    sources: isDemoTemplateLead
      ? raw.sources
      : [{ url: `https://${domain}/`, fetchedAt: now }],
    summary: isDemoTemplateLead
      ? raw.summary
      : `Offline person/lead fixture for ${leadName} (${leadEmail}). Public-web signals only; income deliberately unknown. Replace with live Olostep/Apify research when keys are available.`,
    productsOrServices: isDemoTemplateLead
      ? raw.productsOrServices
      : ["Person/lead public web signals (offline fixture)"],
    talkingPoints: isDemoTemplateLead
      ? raw.talkingPoints
      : [
          `Consented lead: public pages → person signals → Mazed video for ${leadName}`,
          "Listen for budget language — never pitch expensive vacation if they cannot afford it",
          "BetterSales value: research → ProspectBrief → adaptive sales call",
        ],
    leadName,
    leadEmail,
    consent: input.consent,
    personSignals: sortSignals(signals.length ? signals : raw.personSignals ?? []),
    enrichment: {
      provider: "fixture",
      identityMatch: "none",
      identityNote: "Offline fixture — no live public sources were read",
      incomeBand: {
        band: "unknown",
        confidence: "unknown",
        basis: "Offline fixture — no role evidence, income never invented",
      },
      sourcesConsidered: 0,
      generatedAt: now,
    },
    suggestedOffer: `${params.offer} — person/lead demo for ${leadName}`,
    icp: params.icp,
    researchProvider: "fixture",
    researchMode: "person",
  });
  return brief;
}

/** USE_FIXTURE only when explicitly true|1 — never from unset/false/"0". */
export function isExplicitUseFixture(
  forceFixture?: boolean,
  envValue: string | undefined = process.env.USE_FIXTURE,
): boolean {
  if (forceFixture === true) return true;
  const v = (envValue ?? "").trim().toLowerCase();
  return v === "true" || v === "1";
}

function applyIntakeOverrides(
  brief: ProspectBrief,
  input: {
    companyNameOverride?: string;
    language?: "de" | "en";
    sellerNotes?: string;
    productSold?: string;
    offer?: string;
    icp?: string;
    leadName?: string;
    leadEmail?: string;
    consent?: ConsentRecord;
  },
): ProspectBrief {
  const override = input.companyNameOverride?.trim();
  if (override) {
    brief.companyName = override;
  }
  if (input.language) brief.language = input.language;
  const notes = input.sellerNotes?.trim();
  if (notes) brief.sellerNotes = notes;
  const productSold = input.productSold?.trim();
  if (productSold) brief.productSold = productSold;
  if (input.leadName?.trim()) brief.leadName = input.leadName.trim();
  if (input.leadEmail?.trim()) brief.leadEmail = input.leadEmail.trim();
  if (input.consent) brief.consent = input.consent;
  // Refresh personalized offer line when name/offer/ICP changed via intake
  if (override || input.offer || input.icp || input.leadName) {
    const params = getOfferParams({ offer: input.offer, icp: input.icp });
    if (input.icp?.trim()) brief.icp = params.icp;
    const who = brief.leadName || brief.companyName;
    brief.suggestedOffer = `${params.offer} — angepasst an ${who} (${brief.icp ?? params.icp})`;
  }
  return ProspectBriefSchema.parse(brief);
}

export async function researchCompany(input: {
  url: string;
  productSold?: string;
  offer?: string;
  icp?: string;
  forceFixture?: boolean;
  companyNameOverride?: string;
  language?: "de" | "en";
  sellerNotes?: string;
  onProgress?: ResearchProgressSink;
}): Promise<ResearchResult> {
  const offer = effectiveOffer(input);
  const offerParams = getOfferParams({ offer, icp: input.icp });
  const warnings: string[] = [];
  const onProgress = input.onProgress;

  const finish = (result: ResearchResult): ResearchResult => ({
    ...result,
    brief: applyIntakeOverrides(result.brief, {
      companyNameOverride: input.companyNameOverride,
      language: input.language,
      sellerNotes: input.sellerNotes,
      productSold: input.productSold,
      offer,
      icp: input.icp,
    }),
  });

  if (isExplicitUseFixture(input.forceFixture)) {
    emitProgress(onProgress, {
      type: "status",
      step: "fixture",
      message: "Using offline company fixture (no live scrape)",
    });
    const brief = await loadFixtureBrief(offerParams);
    return finish({
      brief,
      provider: "fixture",
      warnings: ["USE_FIXTURE=true"],
    });
  }

  const parsed = assertPublicHttpUrl(input.url);
  const startUrl = parsed.toString();

  if (hasOlostepKey()) {
    try {
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_start",
        url: startUrl,
        provider: "olostep",
      });
      const result = await scrapeWithOlostep(
        startUrl,
        process.env.OLOSTEP_API_KEY!,
        onProgress,
      );
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_ok",
        url: startUrl,
        provider: "olostep",
      });
      const brief = buildProspectBrief({
        startUrl,
        sources: result.sources,
        facts: result.facts,
        offerParams,
        researchProvider: "olostep",
      });
      return finish({
        brief,
        provider: "olostep",
        warnings,
        rawPreview: result.markdownPreview,
      });
    } catch (err) {
      const reason = publicScraperFailure("Olostep", err);
      warnings.push(reason);
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_fail",
        url: startUrl,
        provider: "olostep",
        reason,
      });
    }
  } else {
    warnings.push("OLOSTEP_API_KEY missing — skipping Olostep");
    emitProgress(onProgress, {
      type: "warning",
      message: "OLOSTEP_API_KEY missing — skipping Olostep",
    });
  }

  if (hasApifyToken()) {
    try {
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_start",
        url: startUrl,
        provider: "apify",
      });
      const result = await crawlWithApify(
        startUrl,
        process.env.APIFY_TOKEN!,
        onProgress,
      );
      const brief = buildProspectBrief({
        startUrl,
        sources: result.sources,
        facts: result.facts,
        offerParams,
        researchProvider: "apify",
        extraComplianceNotes: ["Apify fallback crawl (depth 1, ≤5 pages)"],
      });
      return finish({
        brief,
        provider: "apify",
        warnings,
        rawPreview: result.markdownPreview,
      });
    } catch (err) {
      const reason = publicScraperFailure("Apify", err);
      warnings.push(reason);
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_fail",
        url: startUrl,
        provider: "apify",
        reason,
      });
    }
  } else {
    warnings.push("APIFY_TOKEN missing — skipping Apify");
    emitProgress(onProgress, {
      type: "warning",
      message: "APIFY_TOKEN missing — skipping Apify",
    });
  }

  const detail = warnings.length ? ` (${warnings.join("; ")})` : "";
  const message = `Live company research failed for ${startUrl}${detail}. Fixture is only used when explicitly opted in (UI checkbox or USE_FIXTURE=true|1).`;
  console.error("Company live research unavailable", { startUrl, warnings });
  emitProgress(onProgress, {
    type: "status",
    step: "live_failed",
    message,
  });
  throw new Error(message);
}

export async function researchLead(input: {
  leadName: string;
  leadEmail: string;
  consentGranted: boolean;
  url?: string;
  productSold?: string;
  offer?: string;
  icp?: string;
  forceFixture?: boolean;
  language?: "de" | "en";
  sellerNotes?: string;
  researchFocus?: ResearchFocusKey[];
  onProgress?: ResearchProgressSink;
}): Promise<ResearchResult> {
  const leadName = input.leadName.trim();
  const leadEmail = input.leadEmail.trim().toLowerCase();
  const onProgress = input.onProgress;
  if (!leadName) throw new Error("leadName is required");
  if (!leadEmail || !leadEmail.includes("@")) {
    throw new Error("leadEmail is required");
  }
  if (!input.consentGranted) {
    throw new Error("Explicit consent is required before person research");
  }

  emitProgress(onProgress, {
    type: "status",
    step: "consent",
    message: `Consent recorded for ${leadName} <${leadEmail}> — public sources only`,
  });

  const offer = effectiveOffer(input);
  const offerParams = getOfferParams({ offer, icp: input.icp });
  const focus = input.researchFocus ?? [];
  const consent: ConsentRecord = {
    granted: true,
    recordedAt: new Date().toISOString(),
    purpose:
      "Demo research + Mazed video call; public sources only (EU/AT)",
    leadName,
    leadEmail,
  };

  const finish = (result: ResearchResult): ResearchResult => {
    const brief = applyIntakeOverrides(result.brief, {
      language: input.language,
      sellerNotes: input.sellerNotes,
      productSold: input.productSold,
      offer,
      icp: input.icp,
      leadName,
      leadEmail,
      consent,
    });
    emitBriefFields(onProgress, brief);
    emitProgress(onProgress, {
      type: "status",
      step: "done",
      message: `Person brief ready via ${result.provider}`,
    });
    return { ...result, brief };
  };

  if (isExplicitUseFixture(input.forceFixture)) {
    emitProgress(onProgress, {
      type: "status",
      step: "fixture",
      message: `Using offline person fixture for ${leadName} <${leadEmail}> (no live scrape)`,
    });
    emitProgress(onProgress, {
      type: "policy",
      message:
        "Public web preferred over LinkedIn. Fixture simulates email-domain fetch for the typed lead.",
    });
    const planned = buildPublicLeadUrls({
      leadName,
      leadEmail,
      companyUrl: input.url,
      onProgress,
    });
    emitProgress(onProgress, {
      type: "extract",
      step: "url_plan",
      message: `${planned.length} public candidate URL(s) for typed lead`,
      fields: { urls: planned.join(" | ") || "(none)" },
    });
    const brief = await loadPersonFixtureBrief({
      leadName,
      leadEmail,
      consent,
      focus,
      offerParams,
    });
    const fixtureUrl =
      brief.sources[0]?.url ||
      planned[0] ||
      `https://${domainFromLeadEmail(leadEmail)}/`;
    emitProgress(onProgress, {
      type: "url",
      step: "fetch_ok",
      url: fixtureUrl,
      provider: "fixture",
    });
    emitProgress(onProgress, {
      type: "status",
      step: "enrich_start",
      message: "Enrichment · offline fixture (no LLM call, no live sources)",
    });
    emitProgress(onProgress, {
      type: "extract",
      step: "enrich_result",
      message: "Enrichment done via fixture",
      fields: {
        identityMatch: brief.enrichment?.identityMatch ?? "none",
        incomeBand: `${brief.enrichment?.incomeBand.band ?? "unknown"} (${brief.enrichment?.incomeBand.confidence ?? "unknown"})`,
        knownSignals: (brief.personSignals ?? []).filter((s) => s.confidence !== "unknown").length,
      },
    });
    for (const s of brief.personSignals ?? []) {
      emitProgress(onProgress, { type: "signal", signal: s });
    }
    return finish({
      brief,
      provider: "fixture",
      warnings: ["USE_FIXTURE=true (person/lead)"],
    });
  }

  if (input.url?.trim()) {
    assertPublicHttpUrl(input.url);
  }

  const scraped = await researchPersonPages({
    leadName,
    leadEmail,
    focus,
    companyUrl: input.url,
    onProgress,
  });

  if (!scraped.sources.length) {
    const detail = scraped.warnings.length
      ? ` (${scraped.warnings.join("; ")})`
      : "";
    const message = `Live person research failed for ${leadName} <${leadEmail}>${detail}. Fixture is only used when explicitly opted in (UI checkbox or USE_FIXTURE=true|1).`;
    emitProgress(onProgress, {
      type: "status",
      step: "live_failed",
      message,
    });
    throw new Error(message);
  }

  const enrichment = await enrichPerson({
    leadName,
    leadEmail,
    focus,
    offer: offerParams.offer,
    docs: scraped.docs,
    onProgress,
  });

  const brief = buildPersonBrief({
    leadName,
    leadEmail,
    sources: scraped.sources,
    enrichment,
    consent,
    offerParams,
    researchProvider: scraped.provider,
    extraComplianceNotes: [
      "Person/lead research from public sources: email-domain pages, public web search, GitHub public API, optional seller URL",
      "LinkedIn/social pages not fetched (ToS/login wall); search snippets only as low-confidence hints",
    ],
  });

  return finish({
    brief,
    provider: scraped.provider,
    warnings: [...scraped.warnings, ...enrichment.warnings],
    rawPreview: scraped.preview,
  });
}

/** Unified entry used by API — company URL and/or person lead. */
export async function researchIntake(input: {
  mode?: "company" | "person";
  url?: string;
  leadName?: string;
  leadEmail?: string;
  consentGranted?: boolean;
  productSold?: string;
  offer?: string;
  icp?: string;
  forceFixture?: boolean;
  companyNameOverride?: string;
  language?: "de" | "en";
  sellerNotes?: string;
  researchFocus?: ResearchFocusKey[];
  onProgress?: ResearchProgressSink;
}): Promise<ResearchResult> {
  const mode =
    input.mode === "person" ||
    (!input.url?.trim() && Boolean(input.leadName?.trim()))
      ? "person"
      : "company";

  if (mode === "person") {
    return researchLead({
      leadName: input.leadName || "",
      leadEmail: input.leadEmail || "",
      consentGranted: Boolean(input.consentGranted),
      url: input.url,
      productSold: input.productSold,
      offer: input.offer,
      icp: input.icp,
      forceFixture: input.forceFixture,
      language: input.language,
      sellerNotes: input.sellerNotes,
      researchFocus: input.researchFocus,
      onProgress: input.onProgress,
    });
  }

  const onProgress = input.onProgress;
  emitProgress(onProgress, {
    type: "status",
    step: "company",
    message: `Company research for ${input.url}`,
  });
  const result = await researchCompany({
    url: input.url || "",
    productSold: input.productSold,
    offer: input.offer,
    icp: input.icp,
    forceFixture: input.forceFixture,
    companyNameOverride: input.companyNameOverride,
    language: input.language,
    sellerNotes: input.sellerNotes,
    onProgress,
  });
  emitBriefFields(onProgress, result.brief);
  emitProgress(onProgress, {
    type: "status",
    step: "done",
    message: `Company brief ready via ${result.provider}`,
  });
  return result;
}
