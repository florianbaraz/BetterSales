import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  handleCompliance,
  handleHealth,
  handleLastBrief,
  handleManualBrief,
  handleMazedBrief,
  handleMazedConfig,
  handleMazedMcpProbe,
  handleMazedSession,
  handleQaGate,
  handleResearch,
  isApiError,
} from "./server/handlers.js";
import { isMazedMcpConfigured } from "./mazed/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3847);
const HOST = process.env.HOST || "127.0.0.1";

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "demo/public")));

async function send(
  res: express.Response,
  result: { status: number; data: unknown } | { status: number; error: string },
) {
  if (isApiError(result)) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(result.status).json(result.data);
}

app.get("/api/health", (_req, res) => {
  void send(res, handleHealth());
});

app.get("/api/mazed", (_req, res) => {
  void send(res, handleMazedConfig());
});

app.get("/api/mazed/mcp", async (_req, res) => {
  await send(res, await handleMazedMcpProbe());
});

app.post("/api/mazed/brief", async (_req, res) => {
  await send(res, await handleMazedBrief());
});

app.post("/api/mazed/session", async (req, res) => {
  await send(res, await handleMazedSession(req.body ?? {}));
});

app.get("/api/compliance", (_req, res) => {
  void send(res, handleCompliance());
});

app.get("/api/brief/last", async (_req, res) => {
  await send(res, await handleLastBrief());
});

app.post("/api/brief/qa-gate", (req, res) => {
  void send(res, handleQaGate(req.body ?? {}));
});

app.post("/api/research", async (req, res) => {
  await send(res, await handleResearch(req.body ?? {}));
});

app.post("/api/brief/manual", async (req, res) => {
  await send(res, await handleManualBrief(req.body ?? {}));
});

app.listen(PORT, HOST, () => {
  console.log(`BetterSales Express demo → http://${HOST}:${PORT}`);
  console.log(
    `(Prefer \`npm run dev\` for Next.js Intake UI on :3000.) Keys: Olostep=${Boolean(process.env.OLOSTEP_API_KEY?.trim())} Apify=${Boolean(process.env.APIFY_TOKEN?.trim())} MazedEmbed=${Boolean(process.env.MAZED_EMBED_URL?.trim())} MazedMcp=${isMazedMcpConfigured()}`,
  );
});
