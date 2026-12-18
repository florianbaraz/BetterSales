import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { briefToMazedMarkdown } from "./brief/index.js";
import { COMPLIANCE_CARD } from "./compliance/index.js";
import { getMazedConfig } from "./mazed/index.js";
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
    offer: getOfferParams(),
  });
});

app.get("/api/mazed", (_req, res) => {
  res.json(getMazedConfig());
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
  console.log(`Vienna sales agent demo → http://${HOST}:${PORT}`);
  console.log(
    `Keys: Olostep=${Boolean(process.env.OLOSTEP_API_KEY?.trim())} Apify=${Boolean(process.env.APIFY_TOKEN?.trim())} MazedEmbed=${Boolean(process.env.MAZED_EMBED_URL?.trim())}`,
  );
});
