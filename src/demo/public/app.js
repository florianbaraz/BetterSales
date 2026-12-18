const form = document.getElementById("research-form");
const statusEl = document.getElementById("status");
const warningsEl = document.getElementById("warnings");
const results = document.getElementById("results");
const copyBtn = document.getElementById("copy-md");
const insertBtn = document.getElementById("insert-kb");
const callLink = document.getElementById("call-link");
const callMcpBtn = document.getElementById("call-mcp");
const callMissing = document.getElementById("call-missing");
const qaGateEl = document.getElementById("qa-gate");
const qaStatusEl = document.getElementById("qa-status");
const qaErrorsEl = document.getElementById("qa-errors");
const qaWarningsEl = document.getElementById("qa-warnings");

let lastMarkdown = "";
let mazedConfig = null;
let qaCanStart = false;

function list(el, items) {
  el.innerHTML = "";
  for (const item of items) {
    const li = document.createElement("li");
    if (typeof item === "string") {
      li.textContent = item;
    } else if (item?.url) {
      const a = document.createElement("a");
      a.href = item.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = item.url;
      li.append(a, document.createTextNode(` · ${item.fetchedAt}`));
    }
    el.appendChild(li);
  }
}

function setCallButton(embedUrl, mcp = null) {
  const hasEmbed = Boolean(embedUrl && embedUrl !== "#");
  const canMcp = Boolean(mcp?.canStartSession);
  callLink.hidden = !hasEmbed;
  callMcpBtn.hidden = hasEmbed || !canMcp;
  callMissing.hidden = hasEmbed || canMcp;

  const allow = qaCanStart;
  copyBtn.disabled = !(lastMarkdown && allow);
  insertBtn.disabled = !(lastMarkdown && allow);
  if (hasEmbed) {
    callLink.href = allow ? embedUrl : "#";
    callLink.classList.toggle("muted", !allow);
    callLink.style.pointerEvents = allow ? "" : "none";
  } else {
    callLink.removeAttribute("href");
  }
  callMcpBtn.disabled = !allow;
}

function renderQaGate(gate) {
  qaGateEl.hidden = false;
  qaCanStart = Boolean(gate?.canStartMazed);
  qaStatusEl.textContent = qaCanStart
    ? "QA gate passed — Copy for Mazed / Start session enabled"
    : "QA gate blocked — fix errors before Mazed handoff";
  qaStatusEl.className = `qa-status ${qaCanStart ? "pass" : "fail"}`;
  list(qaErrorsEl, gate?.errors || []);
  list(qaWarningsEl, gate?.warnings || []);
}

function renderBrief(payload) {
  const { brief, markdown, complianceCard, mazed, provider, warnings, qaGate } =
    payload;
  lastMarkdown = markdown || "";
  mazedConfig = mazed;
  results.hidden = false;
  renderQaGate(qaGate || { canStartMazed: false, errors: ["No QA gate"], warnings: [] });
  copyBtn.disabled = !lastMarkdown || !qaCanStart;
  insertBtn.disabled = !lastMarkdown || !qaCanStart;

  document.getElementById("brief-meta").textContent =
    `${brief.companyName} · ${brief.domain} · via ${provider || brief.researchProvider || "?"}` +
    (brief.icp ? ` · ICP: ${brief.icp}` : "") +
    (brief.language ? ` · lang: ${brief.language}` : "");
  document.getElementById("summary").textContent = brief.summary;
  document.getElementById("suggested").textContent = brief.suggestedOffer;
  document.getElementById("seller-notes-out").textContent =
    brief.sellerNotes || "(none — seller_supplied notes optional)";
  list(document.getElementById("products"), brief.productsOrServices);
  list(document.getElementById("pains"), brief.likelyPainPoints);
  list(document.getElementById("talks"), brief.talkingPoints);
  list(document.getElementById("sources"), brief.sources);

  list(document.getElementById("compliance-card"), complianceCard || []);
  list(document.getElementById("mazed-steps"), mazed?.humanSteps || []);
  list(document.getElementById("mazed-checklist"), mazed?.canvasChecklist || []);
  const lang = brief.language || "de";
  document.getElementById("disclosure").textContent =
    lang === "en" ? mazed?.disclosureEn || "" : mazed?.disclosureDe || "";

  setCallButton(mazed?.embedUrl || null, mazed?.mcp || null);

  warningsEl.innerHTML = "";
  if (warnings?.length) {
    warningsEl.hidden = false;
    list(warningsEl, warnings);
  } else {
    warningsEl.hidden = true;
  }
}

async function bootstrap() {
  try {
    const [health, mazed] = await Promise.all([
      fetch("/api/health").then((r) => r.json()),
      fetch("/api/mazed").then((r) => r.json()),
    ]);
    if (health.offer?.offer) document.getElementById("offer").placeholder = health.offer.offer;
    if (health.offer?.icp) document.getElementById("icp").placeholder = health.offer.icp;
    mazedConfig = mazed;
    setCallButton(mazed.embedUrl, mazed.mcp);
    const mcpBit = health.mazedMcp
      ? health.mazedAgent
        ? "MCP✓"
        : "MCP(no agent)"
      : "MCP—";
    statusEl.textContent = `Ready · store ${health.store || "file"} · Olostep ${health.olostep ? "✓" : "—"} · Apify ${health.apify ? "✓" : "—"} · Mazed embed ${health.mazedEmbed ? "✓" : "—"} · ${mcpBit}`;
  } catch {
    statusEl.textContent = "Server unreachable";
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!document.getElementById("publicOnly").checked) {
    statusEl.textContent = "Acknowledge public-only research before continuing";
    return;
  }
  statusEl.textContent = "Researching public pages…";
  warningsEl.hidden = true;
  copyBtn.disabled = true;
  insertBtn.disabled = true;
  qaCanStart = false;
  const body = {
    url: document.getElementById("url").value.trim(),
    companyNameOverride: document.getElementById("companyName").value.trim() || undefined,
    language: document.getElementById("language").value || "de",
    sellerNotes: document.getElementById("sellerNotes").value.trim() || undefined,
    offer: document.getElementById("offer").value.trim() || undefined,
    icp: document.getElementById("icp").value.trim() || undefined,
    forceFixture: document.getElementById("forceFixture").checked,
    publicOnlyAcknowledged: true,
  };
  try {
    const res = await fetch("/api/research", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    renderBrief(data);
    statusEl.textContent = `Done via ${data.provider}`;
  } catch (err) {
    statusEl.textContent = err instanceof Error ? err.message : String(err);
  }
});

copyBtn.addEventListener("click", async () => {
  if (!lastMarkdown || !qaCanStart) return;
  try {
    await navigator.clipboard.writeText(lastMarkdown);
    statusEl.textContent = "Brief markdown copied — paste into Mazed KB";
  } catch {
    statusEl.textContent = "Clipboard failed — select markdown from API /api/brief/last";
  }
});

insertBtn.addEventListener("click", async () => {
  if (!lastMarkdown || !qaCanStart) return;
  statusEl.textContent = "Asking Mazed MCP for a knowledge-write tool…";
  insertBtn.disabled = true;
  try {
    const res = await fetch("/api/mazed/brief", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    if (data.inserted) {
      statusEl.textContent = `Brief inserted via ${data.tool}`;
      return;
    }
    const next = data.alternatives?.[0] || data.reason || "Mazed cannot store the brief via MCP";
    statusEl.textContent = `${data.reason} ${next}`;
  } catch (err) {
    statusEl.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    insertBtn.disabled = !(lastMarkdown && qaCanStart);
  }
});

callMcpBtn.addEventListener("click", async () => {
  if (!qaCanStart) return;
  statusEl.textContent = "Starting Mazed video session via MCP…";
  callMcpBtn.disabled = true;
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
    statusEl.textContent =
      "Mazed video session opened — join URL is per-call (not a static embed)";
  } catch (err) {
    statusEl.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    callMcpBtn.disabled = !qaCanStart;
  }
});

bootstrap();
