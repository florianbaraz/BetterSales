import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { briefToMazedMarkdown } from "./brief/index.js";
import { COMPLIANCE_CARD } from "./compliance/index.js";
import {
  getConfiguredMazedAgentId,
  getMazedConfig,
  isMazedMcpConfigured,
  listMazedAgents,
  listMazedMcpTools,
  startMazedWebSession,
} from "./mazed/index.js";
import { getOfferParams, researchCompany } from "./research/index.js";
import { loadLastBrief, saveBrief } from "./store.js";
import { ProspectBriefSchema } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3847);
const HOST = process.env.HOST || "0.0.0.0";

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "demo/public")));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    olostep: Boolean(process.env.OLOSTEP_API_KEY?.trim()),
    apify: Boolean(process.env.APIFY_TOKEN?.trim()),
    mazedEmbed: Boolean(process.env.MAZED_EMBED_URL?.trim()),
    mazedMcp: isMazedMcpConfigured(),
    mazedAgent: Boolean(getConfiguredMazedAgentId()),
    offer: getOfferParams(),
  });
});

app.get("/api/mazed", (_req, res) => {
  res.json(getMazedConfig());
});

/** Probe Mazed MCP: tool names only (no secrets). */
app.get("/api/mazed/mcp", async (_req, res) => {
  if (!isMazedMcpConfigured()) {
    res.status(503).json({
      configured: false,
      error: "Set MAZED_MCP_TOKEN in .env (see README Mazed MCP)",
    });
    return;
  }
  try {
    const [tools, agents] = await Promise.all([
      listMazedMcpTools(),
      listMazedAgents().catch(() => [] as Awaited<ReturnType<typeof listMazedAgents>>),
    ]);
    res.json({
      configured: true,
      url: getMazedConfig().mcp.url,
      agentId: getConfiguredMazedAgentId(),
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description?.slice(0, 160) ?? "",
      })),
      agents: agents.map((a) => ({
        id: a.id,
        name: a.name,
        status: a.status,
        deployed: Boolean(a.active_deployment),
      })),
    });
  } catch (err) {
    res.status(502).json({
      configured: true,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

/**
 * Mint a per-session Mazed join URL via MCP (mazed_start_session).
 * Prefer this when MAZED_EMBED_URL is unset but MCP + MAZED_AGENT_ID are set.
 */
app.post("/api/mazed/session", async (req, res) => {
  const agentId =
    String(req.body?.agentId ?? "").trim() || getConfiguredMazedAgentId();
  if (!isMazedMcpConfigured()) {
    res.status(503).json({ error: "MAZED_MCP_TOKEN is not set" });
    return;
  }
  if (!agentId) {
    res.status(400).json({
      error: "Pass agentId or set MAZED_AGENT_ID in .env",
    });
    return;
  }
  try {
    const session = await startMazedWebSession(agentId);
    res.json(session);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

app.get("/api/compliance", (_req, res) => {
  res.json({ card: COMPLIANCE_CARD });
});

app.get("/api/brief/last", async (_req, res) => {
  const brief = await loadLastBrief();
  if (!brief) {
    res.status(404).json({ error: "No brief stored yet" });
    return;
  }
  res.json({
    brief,
    markdown: briefToMazedMarkdown(brief),
  });
});

app.post("/api/research", async (req, res) => {
  try {
    const url = String(req.body?.url ?? "").trim();
    if (!url) {
      res.status(400).json({ error: "url is required" });
      return;
    }
    const result = await researchCompany({
      url,
      offer: req.body?.offer,
      icp: req.body?.icp,
      forceFixture: Boolean(req.body?.forceFixture),
    });
    await saveBrief(result.brief);
    res.json({
      ...result,
      markdown: briefToMazedMarkdown(result.brief),
      complianceCard: COMPLIANCE_CARD,
      mazed: getMazedConfig(),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

/** Accept a manually pasted brief (scrape fail path). */
app.post("/api/brief/manual", async (req, res) => {
  try {
    const brief = ProspectBriefSchema.parse(req.body?.brief ?? req.body);
    brief.researchProvider = brief.researchProvider ?? "manual";
    await saveBrief(brief);
    res.json({
      brief,
      markdown: briefToMazedMarkdown(brief),
      complianceCard: COMPLIANCE_CARD,
      mazed: getMazedConfig(),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

app.listen(PORT, HOST, () => {
  console.log(`BetterSales demo → http://${HOST}:${PORT}`);
  console.log(
    `Keys: Olostep=${Boolean(process.env.OLOSTEP_API_KEY?.trim())} Apify=${Boolean(process.env.APIFY_TOKEN?.trim())} MazedEmbed=${Boolean(process.env.MAZED_EMBED_URL?.trim())} MazedMcp=${isMazedMcpConfigured()}`,
  );
});
