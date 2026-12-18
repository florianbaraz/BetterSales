/**
 * Person / lead research from name + email (public HTTP pages only).
 * Prefer public web (email domain / about). Do NOT use LinkedIn scrapers
 * as primary — ToS/login/EU risk. Confidence is never "high" for income.
 */
import type { RawCompanyFacts } from "../brief/index.js";
import type {
  PersonSignal,
  ResearchFocusKey,
  Source,
} from "../types.js";
import { hasApifyToken, crawlWithApify } from "./apify.js";
import { hasOlostepKey, scrapeWithOlostep } from "./olostep.js";
import {
  emitProgress,
  type ResearchProgressSink,
} from "./progress.js";

export type PersonResearchInput = {
  leadName: string;
  leadEmail: string;
  focus: ResearchFocusKey[];
  companyUrl?: string;
  onProgress?: ResearchProgressSink;
};

export type PersonPageFacts = RawCompanyFacts & {
  personName?: string;
  jobOrProfession?: string;
  bioSnippet?: string;
  attitudes?: string[];
  veganOrDiet?: string;
  bioOrganicInterest?: string;
  sustainability?: string;
  incomeLevelHint?: string;
  companyOrProject?: string;
};

const LINKEDIN_HOST = /(^|\.)linkedin\.com$/i;

function emailDomain(email: string): string | null {
  const m = email.trim().toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/i);
  return m?.[1] ?? null;
}

export function isLinkedInUrl(raw: string): boolean {
  try {
    const u = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return LINKEDIN_HOST.test(u.hostname);
  } catch {
    return /linkedin\.com/i.test(raw);
  }
}

/**
 * Public candidate URLs for a lead — no LinkedIn, no login walls.
 * Prefer email domain homepage / about; optional company URL.
 */
export function buildPublicLeadUrls(input: PersonResearchInput): string[] {
  const urls: string[] = [];
  const onProgress = input.onProgress;
  const company = input.companyUrl?.trim();
  if (company) {
    if (isLinkedInUrl(company)) {
      emitProgress(onProgress, {
        type: "policy",
        message:
          "Skipped LinkedIn URL — public web preferred (ToS/login/EU risk). Not using LinkedIn scrapers as primary.",
      });
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_skip",
        url: company,
        reason: "linkedin_blocked",
      });
    } else {
      try {
        const u = new URL(
          company.includes("://") ? company : `https://${company}`,
        );
        if (u.protocol === "http:" || u.protocol === "https:") {
          urls.push(u.toString());
        }
      } catch {
        /* skip */
      }
    }
  }
  const domain = emailDomain(input.leadEmail);
  if (
    domain &&
    !/^(gmail|googlemail|yahoo|hotmail|outlook|icloud|proton|gmx|web)\./i.test(
      domain,
    )
  ) {
    urls.push(`https://${domain}/`);
    urls.push(`https://${domain}/about`);
    urls.push(`https://www.${domain}/`);
  }
  const seen = new Set<string>();
  return urls.filter((u) => {
    if (isLinkedInUrl(u)) return false;
    const key = u.replace(/\/$/, "").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function asSignal(
  key: PersonSignal["key"],
  label: string,
  value: string | undefined,
  confidence: PersonSignal["confidence"],
  rationale?: string,
): PersonSignal {
  const v = value?.trim();
  if (!v || /^unknown|n\/?a|none|unbekannt$/i.test(v)) {
    return {
      key,
      label,
      value: "unknown — no explicit public statement found",
      confidence: "unknown",
      rationale: rationale ?? "No clear public evidence",
    };
  }
  return { key, label, value: v.slice(0, 400), confidence, rationale };
}

/** Map scraped facts → confidence-labeled signals (income never above low). */
export function inferPersonSignals(
  facts: PersonPageFacts,
  focus: ResearchFocusKey[],
  onProgress?: ResearchProgressSink,
): PersonSignal[] {
  const wanted = new Set(
    focus.length
      ? focus
      : ([
          "income_level",
          "job_profession",
          "personal_attitudes",
          "vegan",
          "bio",
          "sustainability",
        ] as ResearchFocusKey[]),
  );
  const out: PersonSignal[] = [];

  if (wanted.has("job_profession")) {
    out.push(
      asSignal(
        "job_profession",
        "Job / profession",
        facts.jobOrProfession || facts.companyOrProject,
        facts.jobOrProfession ? "medium" : "low",
        "From public page text / title",
      ),
    );
  }
  if (wanted.has("personal_attitudes")) {
    const joined = (facts.attitudes ?? []).filter(Boolean).join("; ");
    out.push(
      asSignal(
        "personal_attitudes",
        "Personal attitudes",
        joined || undefined,
        joined ? "low" : "unknown",
        "Inferred tone from public copy — low confidence",
      ),
    );
  }
  if (wanted.has("vegan")) {
    out.push(
      asSignal(
        "vegan",
        "Vegan / diet",
        facts.veganOrDiet,
        /vegan|plant.?based|vegetar/i.test(facts.veganOrDiet ?? "")
          ? "low"
          : "unknown",
        "Only if diet words appear on public pages",
      ),
    );
  }
  if (wanted.has("bio")) {
    out.push(
      asSignal(
        "bio",
        "Bio / organic interest",
        facts.bioOrganicInterest || facts.bioSnippet,
        /bio|organic|ökologisch|oekologisch/i.test(
          `${facts.bioOrganicInterest ?? ""} ${facts.bioSnippet ?? ""}`,
        )
          ? "low"
          : "unknown",
      ),
    );
  }
  if (wanted.has("sustainability")) {
    out.push(
      asSignal(
        "sustainability",
        "Sustainability",
        facts.sustainability,
        /sustainab|nachhalt|climate|klima|esg/i.test(
          facts.sustainability ?? "",
        )
          ? "low"
          : "unknown",
      ),
    );
  }
  if (wanted.has("income_level")) {
    const hint = facts.incomeLevelHint?.trim();
    const explicit =
      hint &&
      !/^unknown|n\/?a|none|unbekannt|not stated/i.test(hint) &&
      /income|gehalt|salary|verdiene|€|eur|euro|k\b|budget/i.test(hint);
    out.push({
      key: "income_level",
      label: "Income level",
      value: explicit
        ? `${hint!.slice(0, 200)} (LOW confidence — public hint only; do not treat as verified)`
        : "unknown — never invent income; no high-confidence claim",
      confidence: explicit ? "low" : "unknown",
      rationale:
        "EU/AT: income inferences must stay low-confidence or unknown",
    });
  }

  for (const s of out) {
    emitProgress(onProgress, { type: "signal", signal: s });
  }
  return out;
}

function factsFromMarkdown(
  leadName: string,
  markdown: string,
  title?: string,
): PersonPageFacts {
  const blob = markdown.slice(0, 12_000);
  const lower = blob.toLowerCase();
  return {
    companyName: title?.split(/[|\-–—]/)[0]?.trim() || leadName,
    personName: leadName,
    jobOrProfession: /founder|ceo|gründer|vertrieb|sales|hackathon/i.test(blob)
      ? (blob.match(
          /(?:founder|ceo|gründer|co-?founder|head of [a-z ]+|sales)[^\n.]{0,80}/i,
        )?.[0] ?? "Possible professional role mentioned on public page")
      : undefined,
    veganOrDiet: /vegan|plant-based|vegetar/i.test(lower)
      ? "Diet-related words appear on a public page (low confidence)"
      : undefined,
    bioOrganicInterest: /bio\b|organic|ökologisch/i.test(lower)
      ? "Bio/organic wording on public page (low confidence)"
      : undefined,
    sustainability: /sustainab|nachhalt|climate|klima|esg/i.test(lower)
      ? "Sustainability-related wording on public page (low confidence)"
      : undefined,
    incomeLevelHint: "unknown",
    summary: blob.slice(0, 800),
    productsOrServices: [],
    markdownSnippet: blob.slice(0, 4000),
  };
}

async function scrapePersonUrl(
  url: string,
  onProgress?: ResearchProgressSink,
): Promise<{
  facts: PersonPageFacts;
  sources: Source[];
  preview: string;
  provider: "olostep" | "apify";
} | null> {
  if (isLinkedInUrl(url)) {
    emitProgress(onProgress, {
      type: "url",
      step: "fetch_skip",
      url,
      reason: "linkedin_blocked",
    });
    return null;
  }

  emitProgress(onProgress, {
    type: "url",
    step: "fetch_start",
    url,
    provider: hasOlostepKey() ? "olostep" : hasApifyToken() ? "apify" : undefined,
  });
  emitProgress(onProgress, {
    type: "status",
    step: "scrape_url",
    message: `Scraping public page · ${url}`,
  });

  if (hasOlostepKey()) {
    try {
      const result = await scrapeWithOlostep(
        url,
        process.env.OLOSTEP_API_KEY!,
        onProgress,
      );
      const base = result.facts as PersonPageFacts;
      const enriched = {
        ...factsFromMarkdown(
          base.companyName || "",
          result.markdownPreview || base.markdownSnippet || "",
          base.companyName,
        ),
        ...base,
        incomeLevelHint: "unknown",
      };
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_ok",
        url,
        provider: "olostep",
      });
      emitProgress(onProgress, {
        type: "extract",
        step: "page_extract",
        message: `Extracted public text from ${url}`,
        fields: {
          summaryChars: (enriched.summary || "").length,
          products: (enriched.productsOrServices ?? []).length,
        },
      });
      return {
        facts: enriched,
        sources: result.sources,
        preview: result.markdownPreview,
        provider: "olostep",
      };
    } catch (err) {
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_fail",
        url,
        provider: "olostep",
        reason: "Olostep failed",
      });
      console.error("Olostep person research failed", err);
      if (hasApifyToken()) {
        emitProgress(onProgress, {
          type: "status",
          step: "apify_fallback",
          message: `Olostep missed — trying Apify for ${url}`,
        });
      }
    }
  }

  if (hasApifyToken()) {
    try {
      emitProgress(onProgress, {
        type: "status",
        step: "apify_crawl",
        message: `Apify public-site crawl (not LinkedIn) for ${url}`,
      });
      const result = await crawlWithApify(
        url,
        process.env.APIFY_TOKEN!,
        onProgress,
      );
      // crawlWithApify already emits per-page fetch_ok; keep seed URL summary
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_ok",
        url,
        provider: "apify",
        reason: "seed_url",
      });
      return {
        facts: {
          ...result.facts,
          incomeLevelHint: "unknown",
        } as PersonPageFacts,
        sources: result.sources,
        preview: result.markdownPreview,
        provider: "apify",
      };
    } catch (err) {
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_fail",
        url,
        provider: "apify",
        reason: "Apify failed",
      });
      console.error("Apify person research failed", err);
      return null;
    }
  }

  emitProgress(onProgress, {
    type: "url",
    step: "fetch_fail",
    url,
    reason: "no_scraper_keys",
  });
  return null;
}

export type PersonScrapeBundle = {
  facts: PersonPageFacts;
  sources: Source[];
  warnings: string[];
  preview?: string;
  provider: "olostep" | "apify" | "fixture";
};

/**
 * Research a person/lead using public pages derived from email domain / optional URL.
 * Does not cold-email, open login walls, or scrape LinkedIn as primary.
 */
export async function researchPersonPages(
  input: PersonResearchInput,
): Promise<PersonScrapeBundle> {
  const warnings: string[] = [];
  const onProgress = input.onProgress;

  emitProgress(onProgress, {
    type: "policy",
    message:
      "Public web only — email-domain / about pages. LinkedIn scrapers are not primary (ToS/login/EU).",
  });
  emitProgress(onProgress, {
    type: "status",
    step: "plan_urls",
    message: `Planning public URLs for ${input.leadName} <${input.leadEmail}>`,
  });

  const urls = buildPublicLeadUrls(input);
  emitProgress(onProgress, {
    type: "extract",
    step: "url_plan",
    message: `${urls.length} public candidate URL(s)`,
    fields: { urls: urls.join(" | ") || "(none)" },
  });

  if (!urls.length) {
    warnings.push(
      "No public candidate URLs from email domain — fixture/heuristic only",
    );
    emitProgress(onProgress, {
      type: "warning",
      message: warnings[warnings.length - 1]!,
    });
  }

  const sources: Source[] = [];
  let merged: PersonPageFacts = {
    companyName: input.leadName,
    personName: input.leadName,
    summary: "",
    incomeLevelHint: "unknown",
  };
  let preview = "";
  let provider: "olostep" | "apify" | "fixture" = "fixture";

  for (const url of urls.slice(0, 3)) {
    const hit = await scrapePersonUrl(url, onProgress);
    if (!hit) {
      warnings.push(`No scrape for ${url}`);
      continue;
    }
    provider = hit.provider;
    sources.push(...hit.sources);
    merged = {
      ...merged,
      ...hit.facts,
      personName: input.leadName,
      productsOrServices: [
        ...(merged.productsOrServices ?? []),
        ...(hit.facts.productsOrServices ?? []),
      ].slice(0, 8),
      summary:
        hit.facts.summary ||
        merged.summary ||
        `Public pages related to ${input.leadName}`,
    };
    preview = hit.preview || preview;
    if (merged.summary && sources.length) break;
  }

  if (!sources.length) {
    warnings.push(
      "Live person scrape unavailable — using offline person fixture path",
    );
    emitProgress(onProgress, {
      type: "warning",
      message: warnings[warnings.length - 1]!,
    });
  }

  merged.incomeLevelHint = "unknown";

  return { facts: merged, sources, warnings, preview, provider };
}
