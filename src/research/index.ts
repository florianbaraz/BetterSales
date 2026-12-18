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
import {
  inferPersonSignals,
  researchPersonPages,
} from "./person.js";
import {
  emitBriefFields,
  emitProgress,
  type ResearchProgressSink,
} from "./progress.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANY_FIXTURE = "sample-brief.json";
const PERSON_FIXTURE = "sample-person-brief.json";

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
  const signals = (raw.personSignals ?? []).filter(
    (s) => !focus.length || focus.includes(s.key),
  );
  // Ensure income stays unknown/low
  for (const s of signals) {
    if (s.key === "income_level" && s.confidence !== "unknown") {
      s.confidence = "low";
    }
  }
  const brief = ProspectBriefSchema.parse({
    ...raw,
    companyName: raw.companyName || input.leadName,
    leadName: input.leadName,
    leadEmail: input.leadEmail,
    consent: input.consent,
    personSignals: signals.length ? signals : raw.personSignals,
    suggestedOffer: `${params.offer} — person/lead demo for ${input.leadName}`,
    icp: params.icp,
    researchProvider: "fixture",
    researchMode: "person",
  });
  return brief;
}

function applyIntakeOverrides(
  brief: ProspectBrief,
  input: {
    companyNameOverride?: string;
    language?: "de" | "en";
    sellerNotes?: string;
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
  offer?: string;
  icp?: string;
  forceFixture?: boolean;
  companyNameOverride?: string;
  language?: "de" | "en";
  sellerNotes?: string;
}): Promise<ResearchResult> {
  const offerParams = getOfferParams({ offer: input.offer, icp: input.icp });
  const warnings: string[] = [];
  const forceFixture =
    input.forceFixture ||
    process.env.USE_FIXTURE === "true" ||
    process.env.USE_FIXTURE === "1";

  const finish = (result: ResearchResult): ResearchResult => ({
    ...result,
    brief: applyIntakeOverrides(result.brief, {
      companyNameOverride: input.companyNameOverride,
      language: input.language,
      sellerNotes: input.sellerNotes,
      offer: input.offer,
      icp: input.icp,
    }),
  });

  if (forceFixture) {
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
      return finish({
        brief,
        provider: "olostep",
        warnings,
        rawPreview: result.markdownPreview,
      });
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
      return finish({
        brief,
        provider: "apify",
        warnings,
        rawPreview: result.markdownPreview,
      });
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
  return finish({ brief, provider: "fixture", warnings });
}

export async function researchLead(input: {
  leadName: string;
  leadEmail: string;
  consentGranted: boolean;
  url?: string;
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

  const offerParams = getOfferParams({ offer: input.offer, icp: input.icp });
  const focus = input.researchFocus ?? [];
  const consent: ConsentRecord = {
    granted: true,
    recordedAt: new Date().toISOString(),
    purpose:
      "Demo research + Mazed video call; public sources only (EU/AT)",
    leadName,
    leadEmail,
  };

  const forceFixture =
    input.forceFixture ||
    process.env.USE_FIXTURE === "true" ||
    process.env.USE_FIXTURE === "1";

  const finish = (result: ResearchResult): ResearchResult => {
    const brief = applyIntakeOverrides(result.brief, {
      language: input.language,
      sellerNotes: input.sellerNotes,
      offer: input.offer,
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

  if (forceFixture) {
    emitProgress(onProgress, {
      type: "status",
      step: "fixture",
      message: "Using offline person fixture (no live scrape)",
    });
    const brief = await loadPersonFixtureBrief({
      leadName,
      leadEmail,
      consent,
      focus,
      offerParams,
    });
    // Still emit planned public URLs so the feed shows the intended path
    emitProgress(onProgress, {
      type: "policy",
      message:
        "Public web preferred over LinkedIn. Fixture simulates email-domain fetch.",
    });
    emitProgress(onProgress, {
      type: "url",
      step: "fetch_ok",
      url: brief.sources[0]?.url || `https://${leadEmail.split("@")[1]}/`,
      provider: "fixture",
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
    emitProgress(onProgress, {
      type: "status",
      step: "fixture_fallback",
      message: "Falling back to offline person fixture brief",
    });
    const brief = await loadPersonFixtureBrief({
      leadName,
      leadEmail,
      consent,
      focus,
      offerParams,
    });
    brief.summary = `[Offline person fixture — live scrape limited] Lead: ${leadName}. ${brief.summary}`;
    for (const s of brief.personSignals ?? []) {
      emitProgress(onProgress, { type: "signal", signal: s });
    }
    return finish({
      brief,
      provider: "fixture",
      warnings: [
        ...scraped.warnings,
        "Falling back to offline person fixture brief",
      ],
    });
  }

  emitProgress(onProgress, {
    type: "status",
    step: "infer_signals",
    message: "Inferring person signals (confidence-labeled)",
  });
  const personSignals = inferPersonSignals(
    scraped.facts,
    focus,
    onProgress,
  );
  const brief = buildPersonBrief({
    leadName,
    leadEmail,
    sources: scraped.sources,
    facts: scraped.facts,
    personSignals,
    consent,
    offerParams,
    researchProvider: scraped.provider,
    extraComplianceNotes: [
      "Person/lead research from public pages derived from email domain / optional URL",
      "LinkedIn scrapers not used as primary (public web preferred)",
    ],
  });

  return finish({
    brief,
    provider: scraped.provider,
    warnings: scraped.warnings,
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
  if (input.url) {
    emitProgress(onProgress, {
      type: "url",
      step: "fetch_start",
      url: input.url,
    });
  }
  const result = await researchCompany({
    url: input.url || "",
    offer: input.offer,
    icp: input.icp,
    forceFixture: input.forceFixture,
    companyNameOverride: input.companyNameOverride,
    language: input.language,
    sellerNotes: input.sellerNotes,
  });
  if (input.url) {
    emitProgress(onProgress, {
      type: "url",
      step: "fetch_ok",
      url: result.brief.sources[0]?.url || input.url,
      provider: result.provider,
    });
  }
  emitBriefFields(onProgress, result.brief);
  emitProgress(onProgress, {
    type: "status",
    step: "done",
    message: `Company brief ready via ${result.provider}`,
  });
  return result;
}
