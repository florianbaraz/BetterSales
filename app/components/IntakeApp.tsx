"use client";

import { FormEvent, useEffect, useState } from "react";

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
  researchProvider?: string;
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
  mazedEmbed?: boolean;
  mazedMcp?: boolean;
  mazedAgent?: boolean;
  store?: string;
  offer?: { offer: string; icp: string };
};

function BulletList({
  items,
  ordered,
}: {
  items: Array<string | { url: string; fetchedAt: string }>;
  ordered?: boolean;
}) {
  const Tag = ordered ? "ol" : "ul";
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

export function IntakeApp() {
  const [url, setUrl] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [language, setLanguage] = useState<"de" | "en">("de");
  const [sellerNotes, setSellerNotes] = useState("");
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
  const [insertBusy, setInsertBusy] = useState(false);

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
        setStatus(
          `Ready · store ${h.store || "file"} · Olostep ${h.olostep ? "✓" : "—"} · Apify ${h.apify ? "✓" : "—"} · Mazed embed ${h.mazedEmbed ? "✓" : "—"} · ${mcpBit}`,
        );
      } catch {
        if (!cancelled) setStatus("Server unreachable");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!publicOnly) {
      setStatus("Acknowledge public-only research before continuing");
      return;
    }
    setBusy(true);
    setStatus("Researching public pages…");
    try {
      const res = await fetch("/api/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          companyNameOverride: companyName.trim() || undefined,
          language,
          sellerNotes: sellerNotes.trim() || undefined,
          offer: offer.trim() || undefined,
          icp: icp.trim() || undefined,
          forceFixture,
          publicOnlyAcknowledged: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      setPayload(data);
      setMazed(data.mazed ?? mazed);
      setStatus(`Done via ${data.provider}`);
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

  async function insertBrief() {
    if (!markdown || !canMazed) return;
    setInsertBusy(true);
    setStatus("Asking Mazed MCP for a knowledge-write tool…");
    try {
      const res = await fetch("/api/mazed/brief", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      if (data.inserted) {
        setStatus(`Brief inserted via ${data.tool}`);
        return;
      }
      const next = data.alternatives?.[0] || "Paste the brief into the Mazed Canvas knowledge entry.";
      setStatus(`${data.reason || "Mazed cannot store the brief via MCP."} ${next}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setInsertBusy(false);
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
      window.open(data.joinUrl, "_blank", "noopener");
      setStatus(
        "Mazed video session opened — join URL is per-call (not a static embed)",
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setSessionBusy(false);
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
          Intake → research → ProspectBrief → Mazed video (self-sell)
        </p>
      </header>

      <main className="shell">
        <section className="compose" aria-labelledby="compose-title">
          <h1 id="compose-title">Prospect intake</h1>
          <p className="lede">
            Guided intake for a public company site. Research (Olostep → Apify →
            fixture), QA gate, then copy into Mazed KB and start a{" "}
            <strong>video</strong> call where the agent sells BetterSales itself.
          </p>

          <form className="form" onSubmit={onSubmit}>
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

            <div className="row">
              <label className="field">
                <span>Company name override (optional)</span>
                <input
                  type="text"
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="Correct scrape mistakes"
                />
              </label>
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
            </div>

            <label className="field">
              <span>Seller notes (optional)</span>
              <textarea
                rows={2}
                value={sellerNotes}
                onChange={(e) => setSellerNotes(e.target.value)}
                placeholder="Known pain, deal stage, contact role — seller_supplied, not scraped"
              />
            </label>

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
                <span>ICP (sales-call businesses)</span>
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

            <label className="check">
              <input
                type="checkbox"
                checked={publicOnly}
                onChange={(e) => setPublicOnly(e.target.checked)}
                required
              />
              <span>
                I confirm research uses public HTTP pages only (no login walls /
                no personal lead lists)
              </span>
            </label>

            <label className="check">
              <input
                type="checkbox"
                checked={forceFixture}
                onChange={(e) => setForceFixture(e.target.checked)}
              />
              <span>Use offline fixture (no live scrape)</span>
            </label>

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
              <button
                type="button"
                className="btn"
                disabled={!canMazed || !markdown || insertBusy}
                onClick={insertBrief}
              >
                {insertBusy ? "Inserting…" : "Insert brief into Mazed"}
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
                  {sessionBusy
                    ? "Starting…"
                    : "Start Mazed video (MCP)"}
                </button>
              ) : (
                <span className="btn call muted">
                  Set MAZED_EMBED_URL or MCP
                </span>
              )}
            </div>
          </form>

          <p className="status" role="status">
            {status}
          </p>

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
                <h2>Prospect brief</h2>
                <p className="meta">
                  {brief.companyName} · {brief.domain} · via{" "}
                  {payload?.provider || brief.researchProvider || "?"}
                  {brief.icp ? ` · ICP: ${brief.icp}` : ""}
                  {brief.language ? ` · lang: ${brief.language}` : ""}
                </p>
                <h3>Summary</h3>
                <p>{brief.summary}</p>
                <h3>Seller notes</h3>
                <p className="muted-block">
                  {brief.sellerNotes ||
                    "(none — seller_supplied notes optional)"}
                </p>
                <h3>Products / services</h3>
                <BulletList items={brief.productsOrServices} />
                <h3>Pain points</h3>
                <BulletList items={brief.likelyPainPoints} />
                <h3>Talking points</h3>
                <BulletList items={brief.talkingPoints} ordered />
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
