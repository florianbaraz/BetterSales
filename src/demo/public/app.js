const form = document.getElementById("research-form");
const statusEl = document.getElementById("status");
const warningsEl = document.getElementById("warnings");
const results = document.getElementById("results");
const copyBtn = document.getElementById("copy-md");
const callLink = document.getElementById("call-link");
const callMcpBtn = document.getElementById("call-mcp");
const callMissing = document.getElementById("call-missing");

let lastMarkdown = "";
let mazedConfig = null;

function list(el, items, ordered = false) {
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
  if (hasEmbed) {
    callLink.href = embedUrl;
  } else {
    callLink.removeAttribute("href");
  }
}

function renderBrief(payload) {
  const { brief, markdown, complianceCard, mazed, provider, warnings } = payload;
  lastMarkdown = markdown || "";
  mazedConfig = mazed;
  results.hidden = false;
  copyBtn.disabled = !lastMarkdown;

  document.getElementById("brief-meta").textContent =
    `${brief.companyName} · ${brief.domain} · via ${provider || brief.researchProvider || "?"}` +
    (brief.icp ? ` · ICP: ${brief.icp}` : "");
  document.getElementById("summary").textContent = brief.summary;
  document.getElementById("suggested").textContent = brief.suggestedOffer;
  list(document.getElementById("products"), brief.productsOrServices);
  list(document.getElementById("pains"), brief.likelyPainPoints);
  list(document.getElementById("talks"), brief.talkingPoints);
  list(document.getElementById("sources"), brief.sources);

  list(document.getElementById("compliance-card"), complianceCard || []);
  list(document.getElementById("mazed-steps"), mazed?.humanSteps || []);
  list(document.getElementById("mazed-checklist"), mazed?.canvasChecklist || []);
  document.getElementById("disclosure").textContent =
    mazed?.disclosureDe || "";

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
    document.getElementById("offer").value = "";
    document.getElementById("icp").value = "";
    mazedConfig = mazed;
    setCallButton(mazed.embedUrl, mazed.mcp);
    const mcpBit = health.mazedMcp
      ? health.mazedAgent
        ? "MCP✓"
        : "MCP(no agent)"
      : "MCP—";
    statusEl.textContent = `Ready · Olostep ${health.olostep ? "✓" : "—"} · Apify ${health.apify ? "✓" : "—"} · Mazed embed ${health.mazedEmbed ? "✓" : "—"} · ${mcpBit}`;
  } catch {
    statusEl.textContent = "Server unreachable";
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  statusEl.textContent = "Researching public pages…";
  warningsEl.hidden = true;
  copyBtn.disabled = true;
  const body = {
    url: document.getElementById("url").value.trim(),
    offer: document.getElementById("offer").value.trim() || undefined,
    icp: document.getElementById("icp").value.trim() || undefined,
    forceFixture: document.getElementById("forceFixture").checked,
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
  if (!lastMarkdown) return;
  try {
    await navigator.clipboard.writeText(lastMarkdown);
    statusEl.textContent = "Brief markdown copied — paste into Mazed KB";
  } catch {
    statusEl.textContent = "Clipboard failed — select markdown from API /api/brief/last";
  }
});

callMcpBtn.addEventListener("click", async () => {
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
    statusEl.textContent = "Mazed video session opened — join URL is per-call (not a static embed)";
  } catch (err) {
    statusEl.textContent = err instanceof Error ? err.message : String(err);
  } finally {
    callMcpBtn.disabled = false;
  }
});

bootstrap();
