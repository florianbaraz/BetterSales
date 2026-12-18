"use client";

import { FormEvent, useEffect, useRef, useState } from "react";

type QaGate = {
  ok: boolean;
  errors: string[];
  warnings: string[];
  canStartMazed: boolean;
};

type MazedConfig = {
  embedUrl: string | null;
  disclosureDe: string;
  disclosureEn: string;
  canvasChecklist: string[];
  humanSteps: string[];
  mcp?: { canStartSession?: boolean };
};

type PersonSignal = {
  key: string;
  label: string;
  value: string;
  confidence: string;
  rationale?: string;
  evidence?: { url: string; quote: string }[];
};

type Enrichment = {
  provider: "xai" | "heuristic" | "fixture";
  model?: string;
  identityMatch: "strong" | "likely" | "weak" | "none";
  identityNote?: string;
  incomeBand: { band: string; confidence: string; basis: string };
  sourcesConsidered: number;
};

type Brief = {
  companyName: string;
  domain: string;
  summary: string;
  productsOrServices: string[];
  likelyPainPoints: string[];
  talkingPoints: string[];
  suggestedOffer: string;
  sources: { url: string; fetchedAt: string }[];
  complianceNotes: string[];
  icp?: string;
  language?: "de" | "en";
  sellerNotes?: string;
  productSold?: string;
  researchProvider?: string;
  researchMode?: "company" | "person";
  leadName?: string;
  leadEmail?: string;
  consent?: {
    granted: boolean;
    recordedAt: string;
    purpose: string;
  };
  personSignals?: PersonSignal[];
  enrichment?: Enrichment;
};

type ResearchPayload = {
  brief: Brief;
  markdown: string;
  provider: string;
  warnings?: string[];
  complianceCard?: string[];
  mazed?: MazedConfig;
  qaGate?: QaGate;
};

type Health = {
  olostep?: boolean;
  apify?: boolean;
  xai?: boolean;
  xaiModel?: string | null;
  useFixture?: boolean;
  mazedEmbed?: boolean;
  mazedMcp?: boolean;
  mazedAgent?: boolean;
  store?: string;
  offer?: { offer: string; icp: string };
};

type FeedItem = {
  id: string;
  at: string;
  tone:
    | "info"
    | "ok"
    | "warn"
    | "signal"
    | "field"
    | "policy"
    | "query"
    | "enrich";
  title: string;
  detail?: string;
  href?: string;
};

const DEMO_LEAD_NAME = "Florian Baraz";
const DEMO_LEAD_EMAIL = "florian@tulimoa.com";
const DEMO_PRODUCT_SOLD = "Automated sales agent (BetterSales)";

const FOCUS_OPTIONS: Array<{ key: string; label: string }> = [
  { key: "income_level", label: "Income level (low-confidence only)" },
  { key: "job_profession", label: "Job / profession" },
  { key: "personal_attitudes", label: "Personal attitudes" },
  { key: "vegan", label: "Vegan / diet signals" },
  { key: "bio", label: "Bio / organic interest" },
  { key: "sustainability", label: "Sustainability" },
];

function BulletList({
  items,
  ordered,
  emptyLabel,
}: {
  items: Array<string | { url: string; fetchedAt: string }>;
  ordered?: boolean;
  emptyLabel?: string;
}) {
  const Tag = ordered ? "ol" : "ul";
  if (!items.length && emptyLabel) {
    return (
      <Tag>
        <li>{emptyLabel}</li>
      </Tag>
    );
  }
  return (
    <Tag>
      {items.map((item, i) => (
        <li key={i}>
          {typeof item === "string" ? (
            item
          ) : (
            <>
              <a href={item.url} target="_blank" rel="noopener noreferrer">
                {item.url}
              </a>
              {` · ${item.fetchedAt}`}
            </>
          )}
        </li>
      ))}
    </Tag>
  );
}

function progressToFeed(raw: Record<string, unknown>, id: string): FeedItem | null {
  const at = String(raw.at || new Date().toISOString());
  const type = String(raw.type || "");
  if ((type === "status" || type === "extract") && String(raw.step || "").startsWith("enrich")) {
    const fields = raw.fields as Record<string, unknown> | undefined;
    return {
      id,
      at,
      tone: "enrich",
      title: String(raw.message || raw.step),
      detail: fields
        ? Object.entries(fields)
            .filter(([, v]) => v !== null && v !== "")
            .map(([k, v]) => `${k}: ${v}`)
            .join(" · ")
        : undefined,
    };
  }
  if (type === "status") {
    const step = String(raw.step || "");
    const waiting =
      /_wait|_poll|apify_start|olostep_start|scrape_url|apify_fallback|follow_up/i.test(
        step,
      );
    return {
      id,
      at,
      tone: waiting ? "query" : "info",
      title: String(raw.message || raw.step || "Status"),
      detail: step ? `step: ${step}` : undefined,
    };
  }
  if (type === "policy") {
    return {
      id,
      at,
      tone: "policy",
      title: String(raw.message || "Policy"),
    };
  }
  if (type === "warning") {
    return {
      id,
      at,
      tone: "warn",
      title: String(raw.message || "Warning"),
    };
  }
  if (type === "url") {
    const step = String(raw.step || "");
    const url = String(raw.url || "");
    const provider = raw.provider ? String(raw.provider) : "";
    const verb =
      step === "fetch_ok"
        ? "Fetched"
        : step === "fetch_fail"
          ? "Failed"
          : step === "fetch_skip"
            ? "Skipped"
            : "Querying";
    const tone =
      step === "fetch_ok"
        ? "ok"
        : step === "fetch_fail" || step === "fetch_skip"
          ? "warn"
          : "query";
    return {
      id,
      at,
      tone,
      title: `${verb}${provider ? ` · ${provider}` : ""}`,
      href: url || undefined,
      detail: [url, raw.reason && String(raw.reason)].filter(Boolean).join(" · ") || undefined,
    };
  }
  if (type === "extract") {
    const fields = raw.fields as Record<string, unknown> | undefined;
    const step = String(raw.step || "");
    const isQuery =
      step === "query" ||
      step === "url_plan" ||
      step === "apify_pages" ||
      step === "search_results";
    const href =
      typeof fields?.url === "string"
        ? fields.url
        : typeof fields?.startUrl === "string"
          ? fields.startUrl
          : undefined;
    return {
      id,
      at,
      tone: isQuery ? "query" : "info",
      title: String(raw.message || "Extract"),
      href,
      detail: fields
        ? Object.entries(fields)
            .map(([k, v]) => `${k}: ${v}`)
            .join(" · ")
        : undefined,
    };
  }
  if (type === "signal") {
    const s = raw.signal as PersonSignal | undefined;
    if (!s) return null;
    return {
      id,
      at,
      tone: "signal",
      title: `Insight · ${s.label} [${s.confidence}]`,
      detail: [s.value, s.evidence?.[0] ? `“${s.evidence[0].quote}”` : null]
        .filter(Boolean)
        .join(" · "),
    };
  }
  if (type === "brief_field") {
    return {
      id,
      at,
      tone: "field",
      title: `Brief · ${String(raw.field)}`,
      detail: String(raw.value || "").slice(0, 220),
    };
  }
  return {
    id,
    at,
    tone: "info",
    title: type || "event",
    detail: JSON.stringify(raw).slice(0, 160),
  };
}

export function IntakeApp() {
  const [mode, setMode] = useState<"person" | "company">("person");
  const [url, setUrl] = useState("");
  const [leadName, setLeadName] = useState("");
  const [leadEmail, setLeadEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [focus, setFocus] = useState<string[]>(FOCUS_OPTIONS.map((o) => o.key));
  const [companyName, setCompanyName] = useState("");
  const [language, setLanguage] = useState<"de" | "en">("de");
  const [sellerNotes, setSellerNotes] = useState("");
  const [productSold, setProductSold] = useState("");
  const [offer, setOffer] = useState("");
  const [icp, setIcp] = useState("");
  const [publicOnly, setPublicOnly] = useState(false);
  const [forceFixture, setForceFixture] = useState(false);

  const [status, setStatus] = useState("Loading…");
  const [health, setHealth] = useState<Health | null>(null);
  const [mazed, setMazed] = useState<MazedConfig | null>(null);
  const [payload, setPayload] = useState<ResearchPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [constraints, setConstraints] = useState<
    Array<{ id: string; summary: string; hardRule: string }>
  >([]);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const feedSeq = useRef(0);
  const researchStartedAt = useRef<number | null>(null);

  const qa = payload?.qaGate;
  const canMazed = Boolean(qa?.canStartMazed);
  const markdown = payload?.markdown ?? "";

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [h, m] = await Promise.all([
          fetch("/api/health").then((r) => r.json()),
          fetch("/api/mazed").then((r) => r.json()),
        ]);
        if (cancelled) return;
        setHealth(h);
        setMazed(m);
        const mcpBit = h.mazedMcp
          ? h.mazedAgent
            ? "MCP✓"
            : "MCP(no agent)"
          : "MCP—";
        const fixtureBit = h.useFixture
          ? " · USE_FIXTURE env on (offline)"
          : "";
        setStatus(
          `Ready · store ${h.store || "file"} · Olostep ${h.olostep ? "✓" : "—"} · Apify ${h.apify ? "✓" : "—"} · Grok ${h.xai ? `✓ (${h.xaiModel})` : "— (heuristic signals)"} · Mazed embed ${h.mazedEmbed ? "✓" : "—"} · ${mcpBit}${fixtureBit}`,
        );
      } catch {
        if (!cancelled) setStatus("Server unreachable");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [feed]);

  useEffect(() => {
    if (!busy) {
      researchStartedAt.current = null;
      return;
    }
    researchStartedAt.current = Date.now();
    setElapsedSec(0);
    const tick = setInterval(() => {
      const started = researchStartedAt.current;
      if (!started) return;
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => clearInterval(tick);
  }, [busy]);

  function pushFeed(item: FeedItem) {
    setFeed((prev) => [...prev, item].slice(-120));
  }

  function toggleFocus(key: string) {
    setFocus((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  /** Prefill only — never sets forceFixture or starts research. */
  function useDemoLead() {
    setMode("person");
    setLeadName(DEMO_LEAD_NAME);
    setLeadEmail(DEMO_LEAD_EMAIL);
    setProductSold((prev) => prev || DEMO_PRODUCT_SOLD);
    setForceFixture(false);
    setStatus("Demo lead filled — review consent before research");
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!publicOnly) {
      setStatus("Acknowledge public-only research before continuing");
      return;
    }
    if (mode === "person" && !consent) {
      setStatus("Explicit consent required before person/lead research");
      return;
    }
    setBusy(true);
    setPayload(null);
    setFeed([]);
    feedSeq.current = 0;
    setStatus("Researching — live activity below…");

    const body = {
      mode,
      url: url.trim() || undefined,
      leadName: mode === "person" ? leadName.trim() : undefined,
      leadEmail: mode === "person" ? leadEmail.trim() : undefined,
      consentGranted: mode === "person" ? true : undefined,
      companyNameOverride: companyName.trim() || undefined,
      language,
      sellerNotes: sellerNotes.trim() || undefined,
      productSold: productSold.trim() || undefined,
      offer: offer.trim() || undefined,
      icp: icp.trim() || undefined,
      forceFixture,
      publicOnlyAcknowledged: true,
      researchFocus: mode === "person" ? focus : undefined,
    };

    try {
      const res = await fetch("/api/research/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(body),
      });
      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(
          (errJson as { error?: string }).error || res.statusText || "Stream failed",
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let donePayload: ResearchPayload | null = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";
        for (const chunk of chunks) {
          const line = chunk
            .split("\n")
            .find((l) => l.startsWith("data:"));
          if (!line) continue;
          const json = line.slice(5).trim();
          if (!json) continue;
          const evt = JSON.parse(json) as Record<string, unknown>;
          if (evt.kind === "progress") {
            feedSeq.current += 1;
            const item = progressToFeed(evt, `f-${feedSeq.current}`);
            if (item) pushFeed(item);
            if (evt.type === "status" && evt.message) {
              setStatus(String(evt.message));
            }
          } else if (evt.kind === "done") {
            donePayload = evt as unknown as ResearchPayload;
          } else if (evt.kind === "error") {
            throw new Error(String(evt.error || "Research failed"));
          }
        }
      }

      if (!donePayload?.brief) {
        throw new Error("Stream ended without a brief");
      }
      setPayload(donePayload);
      setMazed(donePayload.mazed ?? mazed);
      setStatus(`Done via ${donePayload.provider}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function copyMarkdown() {
    if (!markdown || !canMazed) return;
    try {
      await navigator.clipboard.writeText(markdown);
      setStatus("Brief markdown copied — paste into Mazed KB");
    } catch {
      setStatus("Clipboard failed — use GET /api/brief/last");
    }
  }

  async function startMcpSession() {
    if (!canMazed) return;
    setSessionBusy(true);
    setStatus("Starting Mazed video session via MCP…");
    try {
      const res = await fetch("/api/mazed/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      if (!data.joinUrl) throw new Error("No joinUrl from Mazed MCP");
      setSessionId(data.sessionId || null);
      window.open(data.joinUrl, "_blank", "noopener");
      setStatus(
        "Mazed video session opened — poll mid-call for budget constraints",
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setSessionBusy(false);
    }
  }

  async function pollSession() {
    if (!sessionId) {
      setStatus("Start a Mazed MCP session first");
      return;
    }
    setStatus("Polling Mazed session for constraints…");
    try {
      const res = await fetch("/api/mazed/session/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, pushUpdates: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      const bind = data.bind;
      setConstraints(bind?.constraints || []);
      setStatus(
        bind?.constraints?.length
          ? `Constraints: ${bind.constraints.map((c: { summary: string }) => c.summary).join("; ")}`
          : "No budget constraints detected yet — keep polling mid-call",
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  const brief = payload?.brief;
  const hasEmbed = Boolean(mazed?.embedUrl);
  const canMcp = Boolean(mazed?.mcp?.canStartSession);
  const lang = brief?.language || language;

  return (
    <>
      <header className="top">
        <p className="brand">BetterSales</p>
        <p className="tag">
          Lead intake → live public research → person brief → Mazed video
        </p>
      </header>

      <main className="shell">
        <aside className="jury-note" role="note" aria-labelledby="jury-note-title">
          <p className="jury-kicker">Note for the hackathon jury</p>
          <h2 id="jury-note-title">Why the last step is still manual</h2>
          <p>
            BetterSales is meant to be an agent system for{" "}
            <strong>warm leads</strong>, e.g. from Meta Ads lead forms. When a
            lead arrives, the agent automatically researches the person on the
            public web and turns the findings into a brief for the{" "}
            <strong>Mazed Sales agent</strong>, the AI that runs the sales call.
          </p>
          <p>
            Ideally, the research data would flow to the Mazed Sales agent
            automatically, read straight from our database or pushed in via MCP.{" "}
            <strong>
              Mazed&apos;s software cannot receive context that way yet
            </strong>
            , so this is not yet a fully automatic end-to-end system: in this demo
            you enter the lead below, research runs live, and the brief is handed
            to the Mazed Sales agent by copy-paste.
          </p>
        </aside>

        <section className="compose" aria-labelledby="compose-title">
          <h1 id="compose-title">Prospect intake</h1>
          <p className="lede">
            Enter a lead or company, confirm consent, then stream public research
            into a person brief for Mazed video. LinkedIn scrapers are not
            primary.
          </p>

          <form className="form" onSubmit={onSubmit}>
            <fieldset className="form-section">
              <legend>Lead identity</legend>
              <div className="mode-toggle" role="group" aria-label="Research mode">
                <label className="check inline">
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === "person"}
                    onChange={() => setMode("person")}
                  />
                  <span>Person / lead</span>
                </label>
                <label className="check inline">
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === "company"}
                    onChange={() => setMode("company")}
                  />
                  <span>Company URL</span>
                </label>
              </div>

              {mode === "person" ? (
                <>
                  <div className="section-toolbar">
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={useDemoLead}
                    >
                      Use demo lead
                    </button>
                    <span className="section-hint">Optional · off by default</span>
                  </div>
                  <div className="row">
                    <label className="field">
                      <span>Lead name</span>
                      <input
                        type="text"
                        required
                        value={leadName}
                        onChange={(e) => setLeadName(e.target.value)}
                        placeholder="Name"
                        autoComplete="name"
                      />
                    </label>
                    <label className="field">
                      <span>Lead email</span>
                      <input
                        type="email"
                        required
                        value={leadEmail}
                        onChange={(e) => setLeadEmail(e.target.value)}
                        placeholder="email@…"
                        autoComplete="email"
                      />
                    </label>
                  </div>
                  <label className="field">
                    <span>Optional public company / site URL</span>
                    <input
                      type="url"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://example.com (optional)"
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="field">
                    <span>Company URL</span>
                    <input
                      type="url"
                      required
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://example-company.at"
                      autoComplete="url"
                    />
                  </label>
                  <label className="field">
                    <span>Company name override (optional)</span>
                    <input
                      type="text"
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      placeholder="Correct scrape mistakes"
                    />
                  </label>
                </>
              )}

              <div className="row">
                <label className="field">
                  <span>Call language</span>
                  <select
                    value={language}
                    onChange={(e) =>
                      setLanguage(e.target.value === "en" ? "en" : "de")
                    }
                  >
                    <option value="de">Deutsch (DE)</option>
                    <option value="en">English (EN)</option>
                  </select>
                </label>
                <label className="field">
                  <span>Seller notes (optional)</span>
                  <input
                    type="text"
                    value={sellerNotes}
                    onChange={(e) => setSellerNotes(e.target.value)}
                    placeholder="seller_supplied — not scraped"
                  />
                </label>
              </div>
            </fieldset>

            <fieldset className="form-section">
              <legend>Consent &amp; compliance</legend>
              {mode === "person" ? (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                    required
                  />
                  <span>
                    I consent that my data (name, email, public-web research) may
                    be used for this BetterSales demo research and Mazed video
                    call (EU/AT)
                  </span>
                </label>
              ) : null}
              <label className="check">
                <input
                  type="checkbox"
                  checked={publicOnly}
                  onChange={(e) => setPublicOnly(e.target.checked)}
                  required
                />
                <span>
                  I confirm research uses public HTTP pages only (no login walls /
                  LinkedIn scrapers not primary)
                </span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={forceFixture}
                  onChange={(e) => setForceFixture(e.target.checked)}
                />
                <span>
                  Use offline fixture only (default is live Olostep/Apify —
                  leave unchecked)
                </span>
              </label>
            </fieldset>

            {mode === "person" ? (
              <fieldset className="form-section">
                <legend>Research signals</legend>
                <p className="section-lede">
                  Choose which public-web signals to emphasize in the brief.
                </p>
                <div
                  className="focus-grid"
                  role="group"
                  aria-label="Research focus"
                >
                  {FOCUS_OPTIONS.map((opt) => (
                    <label key={opt.key} className="check">
                      <input
                        type="checkbox"
                        checked={focus.includes(opt.key)}
                        onChange={() => toggleFocus(opt.key)}
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}

            <fieldset className="form-section">
              <legend>Offer</legend>
              <label className="field">
                <span>What is being sold</span>
                <input
                  type="text"
                  value={productSold}
                  onChange={(e) => setProductSold(e.target.value)}
                  placeholder="e.g. Automated sales agent (demo) · Washing machine"
                />
              </label>
              <p className="section-lede">
                Passed to the Mazed Sales agent as the product for this call. If
                Offer is empty, this also becomes the offer.
              </p>
              <div className="row">
                <label className="field">
                  <span>Offer (default: BetterSales self-sell)</span>
                  <input
                    type="text"
                    value={offer}
                    onChange={(e) => setOffer(e.target.value)}
                    placeholder={
                      health?.offer?.offer ||
                      "BetterSales — turns public company research into better sales calls"
                    }
                  />
                </label>
                <label className="field">
                  <span>ICP</span>
                  <input
                    type="text"
                    value={icp}
                    onChange={(e) => setIcp(e.target.value)}
                    placeholder={
                      health?.offer?.icp ||
                      "B2B sellers and teams that run sales calls (EU/AT)"
                    }
                  />
                </label>
              </div>
            </fieldset>

            <fieldset className="form-section actions-section">
              <legend>Actions</legend>
              <div className="actions">
                <button type="submit" className="btn primary" disabled={busy}>
                  {busy ? "Researching…" : "Research"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!canMazed || !markdown}
                  onClick={copyMarkdown}
                >
                  Copy for Mazed KB
                </button>
                {hasEmbed ? (
                  <a
                    className={`btn call${!canMazed ? " muted" : ""}`}
                    href={canMazed ? mazed!.embedUrl! : undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-disabled={!canMazed}
                    onClick={(e) => {
                      if (!canMazed) e.preventDefault();
                    }}
                  >
                    Mazed video call
                  </a>
                ) : canMcp ? (
                  <button
                    type="button"
                    className="btn call"
                    disabled={!canMazed || sessionBusy}
                    onClick={startMcpSession}
                  >
                    {sessionBusy ? "Starting…" : "Start Mazed video (MCP)"}
                  </button>
                ) : (
                  <span className="btn call muted">
                    Set MAZED_EMBED_URL or MCP
                  </span>
                )}
                {sessionId ? (
                  <button type="button" className="btn" onClick={pollSession}>
                    Poll session constraints
                  </button>
                ) : null}
              </div>
            </fieldset>
          </form>

          <p className="status" role="status">
            {status}
          </p>

          {(busy || feed.length > 0) && (
            <div className="activity-feed" aria-live="polite">
              <h2>Live research feed</h2>
              <p className="fine">
                Each scrape/query appears here in real time — planned public
                sources, search results, pages fetched (Olostep/Apify/GitHub),
                then the Grok enrichment pass and brief fields. Live runs take
                ~30–60s.
                {busy ? ` · ${elapsedSec}s elapsed · ${feed.length} events` : null}
              </p>
              <ol className="feed-list">
                {feed.map((item) => (
                  <li key={item.id} className={`feed-item tone-${item.tone}`}>
                    <span className="feed-time">
                      {new Date(item.at).toLocaleTimeString("de-AT", {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })}
                    </span>
                    <span className="feed-title">{item.title}</span>
                    {item.href ? (
                      <a
                        className="feed-url"
                        href={item.href}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {item.href}
                      </a>
                    ) : null}
                    {item.detail ? (
                      <span className="feed-detail">{item.detail}</span>
                    ) : null}
                  </li>
                ))}
              </ol>
              <div ref={feedEndRef} />
            </div>
          )}

          {constraints.length > 0 ? (
            <div className="constraints-box">
              <h2>Mid-call constraints</h2>
              <ul>
                {constraints.map((c) => (
                  <li key={c.id}>
                    <strong>{c.summary}</strong>
                    <div className="fine">{c.hardRule}</div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {payload?.warnings && payload.warnings.length > 0 ? (
            <ul className="warnings">
              {payload.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}

          {qa ? (
            <div className="qa-gate">
              <h2>QA gate</h2>
              <p className={`qa-status ${canMazed ? "pass" : "fail"}`}>
                {canMazed
                  ? "QA gate passed — Copy for Mazed / Start session enabled"
                  : "QA gate blocked — fix errors before Mazed handoff"}
              </p>
              {qa.errors.length > 0 ? (
                <BulletList items={qa.errors} />
              ) : null}
              {qa.warnings.length > 0 ? (
                <BulletList items={qa.warnings} />
              ) : null}
            </div>
          ) : null}
        </section>

        {brief ? (
          <section className="results" aria-live="polite">
            <div className="split">
              <article className="brief-panel">
                <h2>
                  {brief.researchMode === "person"
                    ? "Person brief"
                    : "Prospect brief"}
                </h2>
                <p className="meta">
                  {brief.leadName || brief.companyName}
                  {brief.leadEmail ? ` · ${brief.leadEmail}` : ""} ·{" "}
                  {brief.domain} · via{" "}
                  {payload?.provider || brief.researchProvider || "?"}
                  {brief.icp ? ` · ICP: ${brief.icp}` : ""}
                  {brief.language ? ` · lang: ${brief.language}` : ""}
                </p>
                {brief.consent ? (
                  <>
                    <h3>Consent</h3>
                    <p className="muted-block">
                      Granted {brief.consent.granted ? "yes" : "no"} ·{" "}
                      {brief.consent.recordedAt} · {brief.consent.purpose}
                    </p>
                  </>
                ) : null}
                {brief.productSold ? (
                  <>
                    <h3>What is being sold</h3>
                    <p>{brief.productSold}</p>
                  </>
                ) : null}
                <h3>Summary</h3>
                <p>{brief.summary}</p>
                {brief.enrichment ? (
                  <div className="enrichment-box">
                    <div className="income-band">
                      <span className="income-label">Probable income band</span>
                      <strong>{brief.enrichment.incomeBand.band}</strong>
                      <span className={`conf conf-${brief.enrichment.incomeBand.confidence}`}>
                        {brief.enrichment.incomeBand.confidence} confidence
                      </span>
                      <span className="fine">{brief.enrichment.incomeBand.basis}</span>
                    </div>
                    <p className="fine">
                      Enrichment via{" "}
                      {brief.enrichment.provider === "xai"
                        ? `Grok (${brief.enrichment.model ?? "xAI"})`
                        : brief.enrichment.provider}{" "}
                      · identity match: {brief.enrichment.identityMatch} ·{" "}
                      {brief.enrichment.sourcesConsidered} public source(s)
                      {brief.enrichment.identityNote
                        ? ` · ${brief.enrichment.identityNote}`
                        : ""}
                    </p>
                  </div>
                ) : null}
                {brief.personSignals?.length ? (
                  <>
                    <h3>Personal signals (sorted by confidence)</h3>
                    <ul className="signal-list">
                      {brief.personSignals.map((s) => (
                        <li key={s.key} className={s.confidence === "unknown" ? "muted" : undefined}>
                          <span className={`conf conf-${s.confidence}`}>{s.confidence}</span>{" "}
                          <strong>{s.label}</strong>: {s.value}
                          {s.rationale ? (
                            <div className="fine">{s.rationale}</div>
                          ) : null}
                          {s.evidence?.map((e) => (
                            <div key={`${e.url}-${e.quote}`} className="evidence">
                              “{e.quote}” —{" "}
                              <a href={e.url} target="_blank" rel="noopener noreferrer">
                                {e.url}
                              </a>
                            </div>
                          ))}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                <h3>Seller notes</h3>
                <p className="muted-block">
                  {brief.sellerNotes ||
                    "(none — seller_supplied notes optional)"}
                </p>
                <h3>Products / services</h3>
                <BulletList items={brief.productsOrServices} />
                <h3>Pain points (hypotheses — ask, do not state as fact)</h3>
                <BulletList
                  items={brief.likelyPainPoints}
                  emptyLabel="(none — do not invent)"
                />
                <h3>Talking points (hypotheses — ask, do not state as fact)</h3>
                <BulletList
                  items={brief.talkingPoints}
                  ordered
                  emptyLabel="(none — do not invent)"
                />
                <h3>Suggested offer</h3>
                <p>{brief.suggestedOffer}</p>
                <h3>Sources</h3>
                <ul className="sources">
                  {brief.sources.map((s) => (
                    <li key={s.url}>
                      <a href={s.url} target="_blank" rel="noopener noreferrer">
                        {s.url}
                      </a>
                      {` · ${s.fetchedAt}`}
                    </li>
                  ))}
                </ul>
              </article>

              <aside className="side">
                <div className="compliance">
                  <h2>Compliance</h2>
                  <BulletList items={payload?.complianceCard || []} />
                  <p className="fine">
                    No cold-dial from scraped numbers. Judge-initiated Mazed{" "}
                    <strong>video</strong> session only. AI disclosure first.
                    Mobiles redacted.
                  </p>
                </div>
                <div className="mazed-box">
                  <h2>Mazed video</h2>
                  <BulletList items={mazed?.humanSteps || []} ordered />
                  <details>
                    <summary>Canvas checklist</summary>
                    <BulletList items={mazed?.canvasChecklist || []} ordered />
                  </details>
                  <details>
                    <summary>Disclosure (copy into greeting node)</summary>
                    <pre className="disclosure">
                      {lang === "en"
                        ? mazed?.disclosureEn || ""
                        : mazed?.disclosureDe || ""}
                    </pre>
                  </details>
                </div>
              </aside>
            </div>
          </section>
        ) : null}
      </main>
    </>
  );
}
