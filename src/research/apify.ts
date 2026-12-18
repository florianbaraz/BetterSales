import type { RawCompanyFacts } from "../brief/index.js";
import type { Source } from "../types.js";
import { emitProgress, type ResearchProgressSink } from "./progress.js";

const APIFY_BASE = "https://api.apify.com/v2";
const ACTOR = "apify~website-content-crawler";

type ApifyRun = {
  data?: {
    id?: string;
    status?: string;
    defaultDatasetId?: string;
  };
};

type DatasetItem = {
  url?: string;
  text?: string;
  markdown?: string;
  metadata?: { title?: string };
};

export type ApifyCrawlResult = {
  facts: RawCompanyFacts;
  sources: Source[];
  markdownPreview: string;
  pages: Array<{ url: string; text: string }>;
};

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

function heuristicFacts(
  startUrl: string,
  items: DatasetItem[],
): RawCompanyFacts {
  const titles = items
    .map((i) => i.metadata?.title)
    .filter((t): t is string => Boolean(t));
  const blob = items
    .map((i) => i.markdown || i.text || "")
    .join("\n\n")
    .slice(0, 12_000);

  const host = (() => {
    try {
      return new URL(startUrl).hostname.replace(/^www\./, "");
    } catch {
      return startUrl;
    }
  })();

  const companyName =
    titles[0]?.split(/[|\-–—]/)[0]?.trim() || host.split(".")[0] || host;

  const products: string[] = [];
  for (const line of blob.split("\n")) {
    const t = line.replace(/^#+\s*/, "").trim();
    if (t.length > 20 && t.length < 120 && /dienst|service|produkt|solution|software|beratung/i.test(t)) {
      products.push(t);
    }
    if (products.length >= 5) break;
  }

  return {
    companyName,
    tagline: titles[0],
    productsOrServices: products.length
      ? products
      : ["Öffentliche Website-Inhalte (heuristisch)"],
    likelyPainPoints: [
      "Manuelle Recherche vor Sales-Gesprächen",
      "Wenig kontextbezogene Erstansprache",
    ],
    talkingPoints: [
      `Website von ${companyName} zeigt öffentliche Angebote`,
      "Kurzer Discovery-Call anhand öffentlicher Fakten",
      "Nächster Schritt: Termin oder E-Mail",
    ],
    summary: blob.slice(0, 800) || `Crawl von ${host}`,
    markdownSnippet: blob.slice(0, 4000),
  };
}

export async function crawlWithApify(
  url: string,
  token: string,
  onProgress?: ResearchProgressSink,
  opts?: { maxWaitMs?: number },
): Promise<ApifyCrawlResult> {
  const pollDeadline = Date.now() + (opts?.maxWaitMs ?? 120_000);
  // Start without waitForFinish so we can stream poll status into the SSE feed
  // (a blocking waitForFinish=120 left the UI silent for up to ~2 minutes).
  emitProgress(onProgress, {
    type: "status",
    step: "apify_start",
    message: `Apify query started · website-content-crawler · ${url}`,
  });
  emitProgress(onProgress, {
    type: "extract",
    step: "query",
    message: `Querying Apify actor for ${url}`,
    fields: {
      provider: "apify",
      actor: ACTOR.replace("~", "/"),
      startUrl: url,
      maxPages: 5,
      maxDepth: 1,
    },
  });

  const startRes = await fetch(`${APIFY_BASE}/actors/${ACTOR}/runs`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      startUrls: [{ url }],
      maxCrawlPages: 5,
      maxCrawlDepth: 1,
      crawlerType: "playwright:firefox",
      saveMarkdown: true,
      proxyConfiguration: { useApifyProxy: true },
    }),
  });

  if (!startRes.ok) {
    const body = await startRes.text().catch(() => "");
    throw new Error(`Apify start HTTP ${startRes.status}: ${body.slice(0, 400)}`);
  }

  let run = (await startRes.json()) as ApifyRun;
  let status = run.data?.status ?? "";
  const runId = run.data?.id;
  if (!runId) throw new Error("Apify: missing run id");

  emitProgress(onProgress, {
    type: "status",
    step: "apify_poll",
    message: `Apify run ${runId.slice(0, 8)}… status ${status || "READY"} · scraping ${url}`,
  });

  // Poll up to ~2 minutes (40 × 3s), emitting live status so the feed stays active
  for (
    let i = 0;
    i < 40 &&
    Date.now() + 3000 < pollDeadline &&
    !["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(status);
    i++
  ) {
    await sleep(3000);
    const poll = await fetch(`${APIFY_BASE}/actor-runs/${runId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!poll.ok) break;
    run = (await poll.json()) as ApifyRun;
    status = run.data?.status ?? "";
    const elapsedSec = (i + 1) * 3;
    emitProgress(onProgress, {
      type: "status",
      step: "apify_poll",
      message: `Apify still running (${elapsedSec}s) · ${status || "…"} · ${url}`,
    });
  }

  if (status !== "SUCCEEDED") {
    emitProgress(onProgress, {
      type: "warning",
      message: `Apify run ended with status ${status || "unknown"} for ${url}`,
    });
    throw new Error(`Apify run ended with status ${status || "unknown"}`);
  }

  const datasetId = run.data?.defaultDatasetId;
  if (!datasetId) throw new Error("Apify: missing dataset id");

  emitProgress(onProgress, {
    type: "status",
    step: "apify_dataset",
    message: `Apify succeeded — reading crawled pages for ${url}`,
  });

  const itemsRes = await fetch(
    `${APIFY_BASE}/datasets/${datasetId}/items?format=json`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!itemsRes.ok) {
    throw new Error(`Apify dataset HTTP ${itemsRes.status}`);
  }

  const items = (await itemsRes.json()) as DatasetItem[];
  const fetchedAt = new Date().toISOString();
  const sources: Source[] = items
    .map((i) => i.url)
    .filter((u): u is string => Boolean(u))
    .slice(0, 5)
    .map((u) => ({ url: u, fetchedAt }));

  if (sources.length === 0) {
    sources.push({ url, fetchedAt });
  }

  for (const source of sources) {
    emitProgress(onProgress, {
      type: "url",
      step: "fetch_ok",
      url: source.url,
      provider: "apify",
      reason: "crawled_page",
    });
  }
  emitProgress(onProgress, {
    type: "extract",
    step: "apify_pages",
    message: `Apify returned ${sources.length} page(s) from ${url}`,
    fields: {
      pages: sources.length,
      urls: sources.map((s) => s.url).join(" | "),
    },
  });

  const facts = heuristicFacts(url, items);
  const markdownPreview = items
    .map((i) => i.markdown || i.text || "")
    .join("\n")
    .slice(0, 1500);
  const pages = items
    .filter((i) => i.url && (i.markdown || i.text))
    .slice(0, 5)
    .map((i) => ({ url: i.url!, text: (i.markdown || i.text || "").slice(0, 8000) }));

  return { facts, sources, markdownPreview, pages };
}

export function hasApifyToken(): boolean {
  return Boolean(process.env.APIFY_TOKEN?.trim());
}
