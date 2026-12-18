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
import {
  getSessionBindState,
  initSessionBind,
  pollAndBindSession,
} from "../mazed/session-bind.js";
import { evaluateBriefQaGate } from "../qa/gate.js";
import {
  getOfferParams,
  isExplicitUseFixture,
  researchIntake,
} from "../research/index.js";
import { hasXaiKey, xaiConfig } from "../research/enrich.js";
import type { ResearchProgressSink } from "../research/progress.js";
import {
  loadLastBrief,
  saveBrief,
  type IntakeMeta,
} from "../store/index.js";
import {
  ProspectBriefSchema,
  RESEARCH_FOCUS_OPTIONS,
  type ProspectBrief,
  type ResearchFocusKey,
} from "../types.js";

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
    /** Grok/xAI key present → LLM enrichment after scrape (else keyword heuristic). */
    xai: hasXaiKey(),
    xaiModel: hasXaiKey() ? xaiConfig().model : null,
    /** True only when USE_FIXTURE is explicitly true|1 (never from unset/false). */
    useFixture: isExplicitUseFixture(false),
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
    initSessionBind(session.sessionId, agentId);
    return ok({
      ...session,
      bind: getSessionBindState(session.sessionId),
      hint: "Poll GET /api/mazed/session/poll?sessionId=… mid-call for budget constraints",
    });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 502);
  }
}

/** Mid-call: poll transcript → detect constraints → optional Mazed update. */
export async function handleMazedSessionPoll(body: {
  sessionId?: string;
  agentId?: string;
  pushUpdates?: boolean;
}): Promise<ApiOk<unknown> | ApiError> {
  const sessionId = String(body?.sessionId ?? "").trim();
  if (!sessionId) return fail("sessionId is required", 400);
  if (!isMazedMcpConfigured()) {
    return fail("MAZED_MCP_TOKEN is not set", 503);
  }
  try {
    const bind = await pollAndBindSession(sessionId, {
      agentId: body.agentId,
      pushUpdates: body.pushUpdates !== false,
    });
    return ok({ bind });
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
  mode?: "company" | "person";
  leadName?: string;
  leadEmail?: string;
  consentGranted?: boolean;
  productSold?: string;
  offer?: string;
  icp?: string;
  forceFixture?: boolean;
  companyNameOverride?: string;
  language?: "de" | "en";
  sellerNotes?: string;
  publicOnlyAcknowledged?: boolean;
  researchFocus?: ResearchFocusKey[];
};

function parseResearchMode(body: ResearchBody): {
  mode: "company" | "person";
  url: string;
  leadName: string;
  leadEmail: string;
  error?: string;
} {
  const url = String(body?.url ?? "").trim();
  const leadName = String(body?.leadName ?? "").trim();
  const leadEmail = String(body?.leadEmail ?? "").trim();
  const mode: "company" | "person" =
    body.mode === "person" || (!url && Boolean(leadName))
      ? "person"
      : "company";
  if (mode === "company" && !url) {
    return { mode, url, leadName, leadEmail, error: "url is required for company research" };
  }
  if (mode === "person" && (!leadName || !leadEmail)) {
    return {
      mode,
      url,
      leadName,
      leadEmail,
      error: "leadName and leadEmail are required for person research",
    };
  }
  return { mode, url, leadName, leadEmail };
}

/**
 * Shared research runner — optional onProgress for SSE live feed.
 */
export async function runResearch(
  body: ResearchBody,
  onProgress?: ResearchProgressSink,
): Promise<ApiOk<Record<string, unknown>> | ApiError> {
  try {
    const parsed = parseResearchMode(body);
    if (parsed.error) return fail(parsed.error, 400);
    const { mode, url, leadName, leadEmail } = parsed;

    if (!body.publicOnlyAcknowledged) {
      return fail(
        "publicOnlyAcknowledged must be true (public HTTP sources only)",
        400,
      );
    }

    if (mode === "person" && !body.consentGranted) {
      return fail(
        "consentGranted must be true before person/lead research",
        400,
      );
    }

    const language = body.language === "en" ? "en" : "de";
    const focus = Array.isArray(body.researchFocus)
      ? body.researchFocus.filter((k): k is ResearchFocusKey =>
          RESEARCH_FOCUS_OPTIONS.some((o) => o.key === k),
        )
      : undefined;

    const result = await researchIntake({
      mode,
      url: url || undefined,
      leadName: leadName || undefined,
      leadEmail: leadEmail || undefined,
      consentGranted: Boolean(body.consentGranted),
      productSold: body.productSold,
      offer: body.offer,
      icp: body.icp,
      forceFixture: body.forceFixture === true,
      companyNameOverride: body.companyNameOverride,
      language,
      sellerNotes: body.sellerNotes,
      researchFocus: focus,
      onProgress,
    });

    const intake: IntakeMeta = {
      companyUrl: url || undefined,
      companyNameOverride: body.companyNameOverride?.trim() || undefined,
      language,
      sellerNotes: body.sellerNotes?.trim() || undefined,
      productSold: body.productSold?.trim() || undefined,
      offer: body.offer?.trim() || undefined,
      icp: body.icp?.trim() || undefined,
      publicOnlyAcknowledged: true,
      forceFixture: body.forceFixture === true,
      researchMode: mode,
      leadName: leadName || undefined,
      leadEmail: leadEmail || undefined,
      consentGranted: mode === "person" ? true : undefined,
      consentRecordedAt:
        mode === "person" ? result.brief.consent?.recordedAt : undefined,
      researchFocus: focus,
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
      complianceCard: [
        ...COMPLIANCE_CARD,
        ...(mode === "person"
          ? ([
              "Consent recorded before research",
              "Person signals confidence-labeled",
              "Public web preferred — LinkedIn not primary",
            ] as const)
          : []),
      ],
      mazed: getMazedConfig(),
      qaGate: gate,
      researchFocusOptions: RESEARCH_FOCUS_OPTIONS,
    });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), 500);
  }
}

export async function handleResearch(
  body: ResearchBody,
): Promise<ApiOk<Record<string, unknown>> | ApiError> {
  return runResearch(body);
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
          companyUrl: body.intake.companyUrl
            ? String(body.intake.companyUrl)
            : brief.sources[0]?.url,
          companyNameOverride: body.intake.companyNameOverride,
          language: body.intake.language === "en" ? "en" : "de",
          sellerNotes: body.intake.sellerNotes,
          productSold: body.intake.productSold,
          offer: body.intake.offer,
          icp: body.intake.icp,
          publicOnlyAcknowledged: Boolean(body.intake.publicOnlyAcknowledged),
          forceFixture: body.intake.forceFixture,
          researchMode: body.intake.researchMode,
          leadName: body.intake.leadName,
          leadEmail: body.intake.leadEmail,
          consentGranted: body.intake.consentGranted,
          consentRecordedAt: body.intake.consentRecordedAt,
          researchFocus: body.intake.researchFocus,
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
