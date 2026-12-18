import type { RawCompanyFacts } from "../brief/index.js";
import type { Source } from "../types.js";
import { emitProgress, type ResearchProgressSink } from "./progress.js";

const OLOSTEP_BASE = "https://api.olostep.com";

const LLM_SCHEMA = {
  type: "object",
  properties: {
    companyName: { type: "string" },
    tagline: { type: "string" },
    productsOrServices: {
      type: "array",
      items: { type: "string" },
    },
    likelyPainPoints: {
      type: "array",
      items: { type: "string" },
    },
    talkingPoints: {
      type: "array",
      items: { type: "string" },
    },
    publicContacts: {
      type: "object",
      properties: {
        genericEmails: { type: "array", items: { type: "string" } },
        phones: { type: "array", items: { type: "string" } },
        address: { type: "string" },
      },
    },
    impressumHints: { type: "string" },
    ctaOrOffers: { type: "array", items: { type: "string" } },
    summary: { type: "string" },
  },
  required: ["companyName", "productsOrServices", "summary"],
} as const;

/** Olostep rejects `country: "AT"` (nodeCountry not available) — opt in via OLOSTEP_COUNTRY. */
function olostepCountry(): { country?: string } {
  const c = process.env.OLOSTEP_COUNTRY?.trim();
  return c ? { country: c } : {};
}

export type OlostepScrapeResult = {
  facts: RawCompanyFacts;
  sources: Source[];
  markdownPreview: string;
};

function parseJsonContent(raw: unknown): RawCompanyFacts {
  if (raw == null) return {};
  if (typeof raw === "object") return raw as RawCompanyFacts;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as RawCompanyFacts;
    } catch {
      return { summary: raw.slice(0, 2000) };
    }
  }
  return {};
}

export async function scrapeWithOlostep(
  url: string,
  apiKey: string,
  onProgress?: ResearchProgressSink,
): Promise<OlostepScrapeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);
  const startedAt = Date.now();

  emitProgress(onProgress, {
    type: "status",
    step: "olostep_start",
    message: `Olostep query started · ${url}`,
  });
  emitProgress(onProgress, {
    type: "extract",
    step: "query",
    message: `Querying Olostep scrape API for ${url}`,
    fields: {
      provider: "olostep",
      endpoint: `${OLOSTEP_BASE}/v1/scrapes`,
      url,
      country: olostepCountry().country ?? "default",
      formats: "markdown,json",
    },
  });

  // Heartbeat while the long scrape request is in flight (can take ~1–2 min)
  const heartbeat = setInterval(() => {
    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    emitProgress(onProgress, {
      type: "status",
      step: "olostep_wait",
      message: `Olostep still querying (${elapsedSec}s) · ${url}`,
    });
  }, 4000);

  try {
    const res = await fetch(`${OLOSTEP_BASE}/v1/scrapes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url_to_scrape: url,
        formats: ["markdown", "json"],
        ...olostepCountry(),
        llm_extract: { schema: LLM_SCHEMA },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Olostep HTTP ${res.status}: ${body.slice(0, 400)}`);
    }

    const data = (await res.json()) as {
      result?: {
        markdown_content?: string;
        json_content?: unknown;
      };
      id?: string;
    };

    const fetchedAt = new Date().toISOString();
    const markdown = data.result?.markdown_content ?? "";
    const facts = parseJsonContent(data.result?.json_content);
    if (!facts.markdownSnippet && markdown) {
      facts.markdownSnippet = markdown.slice(0, 4000);
    }
    if (!facts.summary && markdown) {
      facts.summary = markdown.slice(0, 600);
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    emitProgress(onProgress, {
      type: "extract",
      step: "olostep_result",
      message: `Olostep returned public text for ${url} (${elapsedSec}s)`,
      fields: {
        summaryChars: (facts.summary || "").length,
        markdownChars: markdown.length,
        companyName: facts.companyName || "(none)",
      },
    });

    return {
      facts,
      sources: [{ url, fetchedAt }],
      markdownPreview: markdown.slice(0, 1500),
    };
  } finally {
    clearInterval(heartbeat);
    clearTimeout(timer);
  }
}

async function postOlostepScrape(
  body: Record<string, unknown>,
  apiKey: string,
  timeoutMs: number,
): Promise<{ markdown: string; json: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const res = await fetch(`${OLOSTEP_BASE}/v1/scrapes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (res.status === 400 && "country" in body && /country/i.test(text)) {
        const { country: _drop, ...rest } = body;
        return postOlostepScrape(rest, apiKey, timeoutMs);
      }
      throw new Error(`Olostep HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      result?: { markdown_content?: string; json_content?: unknown };
    };
    return {
      markdown: data.result?.markdown_content ?? "",
      json: data.result?.json_content,
    };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Olostep timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Markdown-only scrape (no Olostep LLM extract) — fast path for person research. */
export async function scrapeMarkdownWithOlostep(
  url: string,
  apiKey: string,
  timeoutMs: number,
): Promise<{ markdown: string; fetchedAt: string }> {
  const { markdown } = await postOlostepScrape(
    { url_to_scrape: url, formats: ["markdown"], ...olostepCountry() },
    apiKey,
    timeoutMs,
  );
  return { markdown, fetchedAt: new Date().toISOString() };
}

export type SearchHit = {
  title: string;
  link: string;
  snippet: string;
  position: number;
};

/** Google results via Olostep's pre-built `@olostep/google-search` parser. */
export async function searchWithOlostep(
  searchUrl: string,
  apiKey: string,
  timeoutMs: number,
): Promise<{ hits: SearchHit[]; knowledgeGraph?: string; fetchedAt: string }> {
  const { json } = await postOlostepScrape(
    {
      url_to_scrape: searchUrl,
      formats: ["json"],
      parser: { id: "@olostep/google-search" },
    },
    apiKey,
    timeoutMs,
  );
  const parsed = (typeof json === "string" ? JSON.parse(json) : json) as {
    organic?: Array<Partial<SearchHit>>;
    knowledgeGraph?: { title?: string; type?: string; description?: string };
  } | null;
  const hits: SearchHit[] = (parsed?.organic ?? [])
    .filter((h) => h.link && h.title)
    .slice(0, 8)
    .map((h, i) => ({
      title: String(h.title),
      link: String(h.link),
      snippet: String(h.snippet ?? ""),
      position: Number(h.position ?? i + 1),
    }));
  const kg = parsed?.knowledgeGraph;
  const knowledgeGraph = kg?.title
    ? [kg.title, kg.type, kg.description].filter(Boolean).join(" — ")
    : undefined;
  return { hits, knowledgeGraph, fetchedAt: new Date().toISOString() };
}

export function hasOlostepKey(): boolean {
  return Boolean(process.env.OLOSTEP_API_KEY?.trim());
}
