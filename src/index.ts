import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  handleCompliance,
  handleHealth,
  handleLastBrief,
  handleManualBrief,
  handleMazedConfig,
  handleMazedMcpProbe,
  handleMazedSession,
  handleMazedSessionPoll,
  handleQaGate,
  handleResearch,
  isApiError,
  runResearch,
} from "./server/handlers.js";
import { isMazedMcpConfigured } from "./mazed/index.js";
import type { ResearchProgressEvent } from "./research/progress.js";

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

app.post("/api/mazed/session", async (req, res) => {
  await send(res, await handleMazedSession(req.body ?? {}));
});

app.post("/api/mazed/session/poll", async (req, res) => {
  await send(res, await handleMazedSessionPoll(req.body ?? {}));
});

app.get("/api/mazed/session/poll", async (req, res) => {
  await send(
    res,
    await handleMazedSessionPoll({
      sessionId: String(req.query.sessionId ?? ""),
      agentId: req.query.agentId ? String(req.query.agentId) : undefined,
      pushUpdates: req.query.pushUpdates !== "0",
    }),
  );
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

app.post("/api/research/stream", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  const write = (payload: unknown) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
  const onProgress = (event: ResearchProgressEvent) => {
    write({ kind: "progress", ...event });
  };
  try {
    const result = await runResearch(req.body ?? {}, onProgress);
    if (isApiError(result)) {
      write({ kind: "error", error: result.error, status: result.status });
    } else {
      write({ kind: "done", ...result.data });
    }
  } catch (err) {
    write({
      kind: "error",
      error: err instanceof Error ? err.message : String(err),
      status: 500,
    });
  } finally {
    res.end();
  }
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
