import { briefToMazedMarkdown } from "../brief/index.js";
import { COMPLIANCE_CARD } from "../compliance/index.js";
import {
  getConfiguredMazedAgentId,
  getMazedConfig,
  isMazedMcpConfigured,
  listMazedAgents,
  listMazedMcpTools,
  startMazedWebSession,
} from "../mazed/index.js";
import { publishProspectBrief } from "../mazed/kb.js";
import { evaluateBriefQaGate } from "../qa/gate.js";
import { getOfferParams, researchCompany } from "../research/index.js";
import {
  loadLastBrief,
  saveBrief,
  type IntakeMeta,
} from "../store/index.js";
import { ProspectBriefSchema, type ProspectBrief } from "../types.js";

export type ApiError = { error: string; status: number };
export type ApiOk<T> = { data: T; status: number };

function ok<T>(data: T, status = 200): ApiOk<T> {
  return { data, status };
}

function fail(error: string, status: number): ApiError {
  return { error, status };
}

export function isApiError(v: ApiOk<unknown> | ApiError): v is ApiError {
  return "error" in v && !("data" in v);
}

export function healthPayload() {
  return {
    ok: true,
    olostep: Boolean(process.env.OLOSTEP_API_KEY?.trim()),
    apify: Boolean(process.env.APIFY_TOKEN?.trim()),
    mazedEmbed: Boolean(process.env.MAZED_EMBED_URL?.trim()),
    mazedMcp: isMazedMcpConfigured(),
    mazedAgent: Boolean(getConfiguredMazedAgentId()),
    offer: getOfferParams(),
    store: process.env.BRIEF_STORE_DIR?.trim()
      ? "file:custom"
      : process.env.VERCEL
        ? "file:tmp"
        : "file:data",
  };
}

export function handleHealth(): ApiOk<ReturnType<typeof healthPayload>> {
  return ok(healthPayload());
}

export function handleMazedConfig() {
  return ok(getMazedConfig());
}

export function handleCompliance() {
  return ok({ card: COMPLIANCE_CARD });
}

export async function handleMazedMcpProbe(): Promise<
  ApiOk<Record<string, unknown>> | ApiError
> {
  if (!isMazedMcpConfigured()) {
    return fail("Set MAZED_MCP_TOKEN in .env (see README Mazed MCP)", 503);
  }
  try {
    const [tools, agents] = await Promise.all([
      listMazedMcpTools(),
      listMazedAgents().catch(() => [] as Awaited<ReturnType<typeof listMazedAgents>>),
    ]);
    return ok({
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
    return fail(err instanceof Error ? err.message : String(err), 502);
  }
}

export async function handleMazedBrief(): Promise<
  ApiOk<Awaited<ReturnType<typeof publishProspectBrief>>> | ApiError
> {
  if (!isMazedMcpConfigured()) {
    return fail("MAZED_MCP_TOKEN is not set", 503);
  }
  const record = await loadLastBrief();
  if (!record) return fail("No brief stored yet", 404);
  const gate = evaluateBriefQaGate(record.brief, {
    publicOnlyAcknowledged: record.intake?.publicOnlyAcknowledged,
  });
  if (!gate.canStartMazed) {
    return fail("QA gate blocked sending this brief to Mazed", 409);
  }
  try {
    return ok(await publishProspectBrief(briefToMazedMarkdown(record.brief)));
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 502);
  }
}

export async function handleMazedSession(body: {
  agentId?: string;
}): Promise<ApiOk<unknown> | ApiError> {
  const agentId =
    String(body?.agentId ?? "").trim() || getConfiguredMazedAgentId();
  if (!isMazedMcpConfigured()) {
    return fail("MAZED_MCP_TOKEN is not set", 503);
  }
  if (!agentId) {
    return fail("Pass agentId or set MAZED_AGENT_ID in .env", 400);
  }
  try {
    const session = await startMazedWebSession(agentId);
    return ok(session);
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 502);
  }
}

export async function handleLastBrief(): Promise<
  ApiOk<Record<string, unknown>> | ApiError
> {
  const record = await loadLastBrief();
  if (!record) {
    return fail("No brief stored yet", 404);
  }
  const gate = evaluateBriefQaGate(record.brief, {
    publicOnlyAcknowledged: record.intake?.publicOnlyAcknowledged,
  });
  return ok({
    brief: record.brief,
    intake: record.intake ?? null,
    id: record.id,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    markdown: briefToMazedMarkdown(record.brief),
    qaGate: gate,
  });
}

export type ResearchBody = {
  url?: string;
  offer?: string;
  icp?: string;
  forceFixture?: boolean;
  companyNameOverride?: string;
  language?: "de" | "en";
  sellerNotes?: string;
  publicOnlyAcknowledged?: boolean;
};

export async function handleResearch(
  body: ResearchBody,
): Promise<ApiOk<Record<string, unknown>> | ApiError> {
  try {
    const url = String(body?.url ?? "").trim();
    if (!url) return fail("url is required", 400);

    if (!body.publicOnlyAcknowledged) {
      return fail(
        "publicOnlyAcknowledged must be true (public HTTP sources only)",
        400,
      );
    }

    const language = body.language === "en" ? "en" : "de";
    const result = await researchCompany({
      url,
      offer: body.offer,
      icp: body.icp,
      forceFixture: Boolean(body.forceFixture),
      companyNameOverride: body.companyNameOverride,
      language,
      sellerNotes: body.sellerNotes,
    });

    const intake: IntakeMeta = {
      companyUrl: url,
      companyNameOverride: body.companyNameOverride?.trim() || undefined,
      language,
      sellerNotes: body.sellerNotes?.trim() || undefined,
      offer: body.offer?.trim() || undefined,
      icp: body.icp?.trim() || undefined,
      publicOnlyAcknowledged: true,
      forceFixture: Boolean(body.forceFixture),
    };

    const record = await saveBrief(result.brief, intake);
    const gate = evaluateBriefQaGate(result.brief, {
      publicOnlyAcknowledged: true,
    });

    return ok({
      ...result,
      id: record.id,
      intake,
      markdown: briefToMazedMarkdown(result.brief),
      complianceCard: COMPLIANCE_CARD,
      mazed: getMazedConfig(),
      qaGate: gate,
    });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 500);
  }
}

export async function handleManualBrief(body: {
  brief?: unknown;
  intake?: Partial<IntakeMeta>;
}): Promise<ApiOk<Record<string, unknown>> | ApiError> {
  try {
    const brief = ProspectBriefSchema.parse(
      (body as { brief?: unknown }).brief ?? body,
    ) as ProspectBrief;
    brief.researchProvider = brief.researchProvider ?? "manual";

    const intake: IntakeMeta | undefined = body.intake
      ? {
          companyUrl: String(body.intake.companyUrl ?? brief.sources[0]?.url ?? ""),
          companyNameOverride: body.intake.companyNameOverride,
          language: body.intake.language === "en" ? "en" : "de",
          sellerNotes: body.intake.sellerNotes,
          offer: body.intake.offer,
          icp: body.intake.icp,
          publicOnlyAcknowledged: Boolean(body.intake.publicOnlyAcknowledged),
          forceFixture: body.intake.forceFixture,
        }
      : undefined;

    if (intake && !intake.publicOnlyAcknowledged) {
      return fail(
        "publicOnlyAcknowledged must be true for manual intake",
        400,
      );
    }

    const record = await saveBrief(brief, intake);
    const gate = evaluateBriefQaGate(brief, {
      publicOnlyAcknowledged: intake?.publicOnlyAcknowledged,
    });

    return ok({
      brief,
      id: record.id,
      intake: intake ?? null,
      markdown: briefToMazedMarkdown(brief),
      complianceCard: COMPLIANCE_CARD,
      mazed: getMazedConfig(),
      qaGate: gate,
    });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 400);
  }
}

export function handleQaGate(body: {
  brief?: unknown;
  publicOnlyAcknowledged?: boolean;
}): ApiOk<ReturnType<typeof evaluateBriefQaGate>> | ApiError {
  try {
    const brief = ProspectBriefSchema.parse(body.brief ?? body);
    return ok(
      evaluateBriefQaGate(brief, {
        publicOnlyAcknowledged: body.publicOnlyAcknowledged,
      }),
    );
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 400);
  }
}
