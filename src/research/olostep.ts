import type { RawCompanyFacts } from "../brief/index.js";
import type { Source } from "../types.js";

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
): Promise<OlostepScrapeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);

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
        country: "AT",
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

    return {
      facts,
      sources: [{ url, fetchedAt }],
      markdownPreview: markdown.slice(0, 1500),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function hasOlostepKey(): boolean {
  return Boolean(process.env.OLOSTEP_API_KEY?.trim());
}
