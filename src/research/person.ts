/**
 * Person / lead research from name + email (public sources only, EU/AT).
 *
 * Plans public sources (see lead-sources.ts), fetches them in parallel under a
 * time budget (Vercel SSE route is capped at 60s), follows a few person-relevant
 * search results, and returns per-source text for the enrichment pass.
 * LinkedIn / social pages are never fetched.
 */
import type { ResearchFocusKey, Source } from "../types.js";
import { crawlWithApify, hasApifyToken } from "./apify.js";
import { lookupGithubProfile } from "./github.js";
import {
  emailDomain,
  isBlockedFetchUrl,
  nameParts,
  normalizeText,
  planLeadSources,
  type LeadSourceKind,
  type PlannedLeadSource,
  type ScrapedDoc,
} from "./lead-sources.js";
import {
  hasOlostepKey,
  scrapeMarkdownWithOlostep,
  searchWithOlostep,
  type SearchHit,
} from "./olostep.js";
import { emitProgress, type ResearchProgressSink } from "./progress.js";

export {
  buildPublicLeadUrls,
  isLinkedInUrl,
  planLeadSources,
} from "./lead-sources.js";

export type PersonResearchInput = {
  leadName: string;
  leadEmail: string;
  focus: ResearchFocusKey[];
  companyUrl?: string;
  onProgress?: ResearchProgressSink;
  /** Overall fetch budget in ms (default PERSON_SCRAPE_BUDGET_MS or 26s). */
  budgetMs?: number;
};

export type PersonScrapeBundle = {
  docs: ScrapedDoc[];
  sources: Source[];
  warnings: string[];
  preview?: string;
  provider: "olostep" | "apify" | "github" | "fixture";
};

const MAX_FOLLOW_UPS = 3;
const MIN_FOLLOW_UP_MS = 6000;

function scrapeBudgetMs(override?: number): number {
  if (override && override > 0) return override;
  const env = Number(process.env.PERSON_SCRAPE_BUDGET_MS);
  return Number.isFinite(env) && env > 0 ? env : 26_000;
}

function looksEmpty(markdown: string): boolean {
  const t = markdown.trim();
  if (t.length < 80) return true;
  return (
    t.length < 1500 &&
    /\b404\b|not found|seite nicht gefunden|page not found/i.test(t.slice(0, 400))
  );
}

function searchDocText(
  query: string,
  hits: SearchHit[],
  knowledgeGraph?: string,
): string {
  const lines = [`Search query: ${query}`];
  if (knowledgeGraph) lines.push(`Knowledge panel: ${knowledgeGraph}`);
  for (const h of hits) {
    lines.push(`${h.position}. ${h.title} — ${h.link}`);
    if (h.snippet) lines.push(`   ${h.snippet}`);
  }
  return lines.join("\n");
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Pick search results worth opening: must mention the surname, never a blocked
 * (LinkedIn/social) host, prefer exact full-name hits, GitHub profiles,
 * personal domains, university pages and about/team/speaker pages.
 */
export function pickFollowUpLinks(
  hits: SearchHit[],
  leadName: string,
  alreadyPlanned: Set<string>,
  max = MAX_FOLLOW_UPS,
): string[] {
  const { full, surname } = nameParts(leadName);
  if (!surname) return [];
  const scored: Array<{ link: string; score: number; position: number }> = [];
  const seen = new Set<string>();
  for (const h of hits) {
    let u: URL;
    try {
      u = new URL(h.link);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    if (isBlockedFetchUrl(h.link)) continue;
    if (/(^|\.)google\.[a-z.]+$/i.test(u.hostname)) continue;
    const key = h.link.replace(/\/$/, "").toLowerCase();
    if (alreadyPlanned.has(key) || seen.has(key)) continue;
    const hay = normalizeText(`${h.title} ${h.snippet}`);
    if (!hay.includes(surname)) continue;
    seen.add(key);
    let score = 0;
    if (hay.includes(full)) score += 2;
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "github.com" && u.pathname.split("/").filter(Boolean).length === 1) {
      score += 2;
    }
    if (host.replace(/[^a-z]/g, "").includes(surname)) score += 2;
    if (/\.(ac|edu)\.[a-z]{2}$|\.edu$/.test(host)) score += 1;
    if (/about|team|people|speaker|author|profil|person|mitarbeiter/i.test(u.pathname)) {
      score += 1;
    }
    scored.push({ link: h.link, score, position: h.position });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.position - b.position)
    .slice(0, max)
    .map((s) => s.link);
}

const KIND_ORDER: Record<LeadSourceKind, number> = {
  seller_url: 0,
  domain_page: 1,
  github: 2,
  search_result_page: 3,
  web_search: 4,
};

/**
 * Research a person/lead from public sources derived from the typed name,
 * email domain and optional URL. No cold outreach, no login walls.
 */
export async function researchPersonPages(
  input: PersonResearchInput,
): Promise<PersonScrapeBundle> {
  const { onProgress, leadName, leadEmail } = input;
  const warnings: string[] = [];
  const docs: ScrapedDoc[] = [];
  const hits: SearchHit[] = [];
  const providers = new Set<"olostep" | "apify" | "github">();
  const olostepKey = hasOlostepKey() ? process.env.OLOSTEP_API_KEY!.trim() : "";
  const apifyToken = hasApifyToken() ? process.env.APIFY_TOKEN!.trim() : "";
  const startedAt = Date.now();
  const deadline = startedAt + scrapeBudgetMs(input.budgetMs);
  const remaining = () => Math.max(0, deadline - Date.now());
  const domain = emailDomain(leadEmail);

  emitProgress(onProgress, {
    type: "policy",
    message:
      "Public sources only — email-domain pages, public web search, GitHub public API, university pages. LinkedIn/social pages are never fetched (ToS/login wall); no username or URL guessing.",
  });
  emitProgress(onProgress, {
    type: "status",
    step: "plan_urls",
    message: `Planning public sources for ${leadName} <${leadEmail}>`,
  });

  const plan = planLeadSources({
    leadName,
    leadEmail,
    companyUrl: input.companyUrl,
    onProgress,
  });
  emitProgress(onProgress, {
    type: "extract",
    step: "url_plan",
    message: `${plan.length} public source(s) planned (${plan.filter((p) => p.firstParty).length} first-party)`,
    fields: {
      urls: plan.map((p) => p.url).join(" | ") || "(none)",
      kinds: plan.map((p) => p.kind).join(", "),
    },
  });

  if (!olostepKey) {
    const msg = apifyToken
      ? "OLOSTEP_API_KEY missing — web search skipped; Apify crawls the email domain; GitHub public API still used"
      : "OLOSTEP_API_KEY and APIFY_TOKEN missing — only the GitHub public API can be queried";
    warnings.push(msg);
    emitProgress(onProgress, { type: "warning", message: msg });
  }

  let pending = 0;
  const heartbeat = setInterval(() => {
    if (!pending) return;
    emitProgress(onProgress, {
      type: "status",
      step: "scrape_wait",
      message: `Still fetching ${pending} public source(s) (${Math.round((Date.now() - startedAt) / 1000)}s)`,
    });
  }, 5000);

  const addDoc = (doc: Omit<ScrapedDoc, "id">) => {
    docs.push({ ...doc, id: "", text: doc.text.slice(0, 12_000) });
  };

  const scrapePage = async (p: PlannedLeadSource): Promise<void> => {
    if (olostepKey) {
      emitProgress(onProgress, { type: "url", step: "fetch_start", url: p.url, provider: "olostep" });
      const r = await scrapeMarkdownWithOlostep(p.url, olostepKey, remaining());
      if (looksEmpty(r.markdown)) {
        emitProgress(onProgress, { type: "url", step: "fetch_skip", url: p.url, provider: "olostep", reason: "empty_or_404" });
        return;
      }
      providers.add("olostep");
      addDoc({ ...p, text: r.markdown, fetchedAt: r.fetchedAt });
      emitProgress(onProgress, { type: "url", step: "fetch_ok", url: p.url, provider: "olostep", reason: p.label });
      return;
    }
    const isRoot = p.kind === "seller_url" || /^https?:\/\/[^/]+\/$/.test(p.url);
    if (apifyToken && isRoot) {
      emitProgress(onProgress, { type: "url", step: "fetch_start", url: p.url, provider: "apify" });
      const r = await crawlWithApify(p.url, apifyToken, onProgress, { maxWaitMs: remaining() });
      providers.add("apify");
      for (const page of r.pages) {
        if (looksEmpty(page.text)) continue;
        addDoc({
          ...p,
          url: page.url,
          text: page.text,
          fetchedAt: r.sources[0]?.fetchedAt ?? new Date().toISOString(),
        });
      }
      return;
    }
    emitProgress(onProgress, {
      type: "url",
      step: "fetch_skip",
      url: p.url,
      reason: apifyToken ? "apify_crawls_root_only" : "no_scraper_keys",
    });
  };

  const runTask = async (p: PlannedLeadSource): Promise<void> => {
    pending += 1;
    try {
      if (p.kind === "domain_page" || p.kind === "seller_url" || p.kind === "search_result_page") {
        await scrapePage(p);
      } else if (p.kind === "web_search") {
        if (!olostepKey) {
          emitProgress(onProgress, { type: "url", step: "fetch_skip", url: p.url, reason: "search_needs_OLOSTEP_API_KEY" });
          return;
        }
        emitProgress(onProgress, { type: "url", step: "fetch_start", url: p.url, provider: "olostep/google-search" });
        const r = await searchWithOlostep(p.url, olostepKey, remaining());
        providers.add("olostep");
        hits.push(...r.hits);
        emitProgress(onProgress, {
          type: "extract",
          step: "search_results",
          message: `${r.hits.length} public search result(s) for ${p.query}`,
          fields: {
            query: p.query ?? "",
            top: r.hits.slice(0, 3).map((h) => h.title).join(" | ") || "(none)",
          },
        });
        if (r.hits.length || r.knowledgeGraph) {
          addDoc({ ...p, text: searchDocText(p.query ?? "", r.hits, r.knowledgeGraph), fetchedAt: r.fetchedAt });
        }
      } else if (p.kind === "github") {
        emitProgress(onProgress, { type: "url", step: "fetch_start", url: p.url, provider: "github-api" });
        const doc = await lookupGithubProfile({ leadName, leadEmail, timeoutMs: remaining() });
        if (!doc) {
          emitProgress(onProgress, { type: "url", step: "fetch_skip", url: p.url, provider: "github-api", reason: "no matching public profile" });
          return;
        }
        providers.add("github");
        addDoc(doc);
        emitProgress(onProgress, { type: "url", step: "fetch_ok", url: doc.url, provider: "github-api", reason: doc.label });
      }
    } catch (err) {
      console.error(`Person source failed: ${p.label}`, err);
      warnings.push(`${p.label}: fetch failed`);
      emitProgress(onProgress, {
        type: "url",
        step: "fetch_fail",
        url: p.url,
        reason: "Fetch failed",
      });
    } finally {
      pending -= 1;
    }
  };

  try {
    await Promise.all(plan.map(runTask));

    if (olostepKey && hits.length) {
      const planned = new Set(
        [...plan, ...docs].map((p) => p.url.replace(/\/$/, "").toLowerCase()),
      );
      const links = pickFollowUpLinks(hits, leadName, planned);
      if (links.length && remaining() >= MIN_FOLLOW_UP_MS) {
        emitProgress(onProgress, {
          type: "status",
          step: "follow_up",
          message: `Opening ${links.length} person-relevant search result(s)`,
        });
        await Promise.all(
          links.map((url) =>
            runTask({
              kind: "search_result_page",
              url,
              label: "Search result page (mentions the lead's name)",
              firstParty: Boolean(domain) && hostOf(url).endsWith(domain!),
            }),
          ),
        );
      } else if (links.length) {
        const msg = `Time budget reached — skipped ${links.length} search result page(s)`;
        warnings.push(msg);
        emitProgress(onProgress, { type: "warning", message: msg });
      }
    }
  } finally {
    clearInterval(heartbeat);
  }

  docs.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  docs.forEach((d, i) => {
    d.id = `S${i + 1}`;
  });

  const seen = new Set<string>();
  const sources: Source[] = [];
  for (const d of docs) {
    const key = d.url.replace(/\/$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push({ url: d.url, fetchedAt: d.fetchedAt });
  }

  emitProgress(onProgress, {
    type: "extract",
    step: "scrape_summary",
    message: `${docs.length} public source(s) collected in ${Math.round((Date.now() - startedAt) / 1000)}s`,
    fields: {
      firstParty: docs.filter((d) => d.firstParty).length,
      search: docs.filter((d) => d.kind === "web_search").length,
      github: docs.filter((d) => d.kind === "github").length,
      chars: docs.reduce((n, d) => n + d.text.length, 0),
    },
  });

  if (!docs.length) {
    const msg = "Live person scrape unavailable — no public source returned usable text";
    warnings.push(msg);
    emitProgress(onProgress, { type: "warning", message: msg });
  }

  const provider = providers.has("olostep")
    ? "olostep"
    : providers.has("apify")
      ? "apify"
      : providers.has("github")
        ? "github"
        : "fixture";

  return {
    docs,
    sources,
    warnings,
    preview: docs[0]?.text.slice(0, 1500),
    provider,
  };
}
