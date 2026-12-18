/**
 * Mid-call Mazed binding: poll session transcript, detect constraints,
 * optionally push hard rules into agent draft instructions + KB session hint.
 */
import { detectCallConstraints, mergeConstraints, constraintsToInstructionBlock, type CallConstraint } from "../session/constraints.js";
import {
  callMazedMcpTool,
  getConfiguredMazedAgentId,
  isMazedMcpConfigured,
} from "./mcp.js";

export type SessionBindState = {
  sessionId: string;
  agentId: string;
  constraints: CallConstraint[];
  lastPolledAt: string | null;
  transcriptSnippet: string;
  agentUpdated: boolean;
  kbHintPushed: boolean;
  warnings: string[];
};

const sessionStates = new Map<string, SessionBindState>();

export function getSessionBindState(sessionId: string): SessionBindState | null {
  return sessionStates.get(sessionId) ?? null;
}

export function initSessionBind(
  sessionId: string,
  agentId: string,
): SessionBindState {
  const state: SessionBindState = {
    sessionId,
    agentId,
    constraints: [],
    lastPolledAt: null,
    transcriptSnippet: "",
    agentUpdated: false,
    kbHintPushed: false,
    warnings: [],
  };
  sessionStates.set(sessionId, state);
  return state;
}

function extractTranscript(raw: unknown): {
  utterances: Array<{ role?: string; text?: string }>;
  flat: string;
} {
  const sc = raw as {
    session?: {
      transcript?: unknown;
      messages?: unknown;
      turns?: unknown;
    };
    transcript?: unknown;
  };
  const session = sc.session ?? sc;
  const candidates = [
    (session as { transcript?: unknown }).transcript,
    (session as { messages?: unknown }).messages,
    (session as { turns?: unknown }).turns,
    sc.transcript,
  ];
  for (const c of candidates) {
    if (Array.isArray(c)) {
      const utterances = c.map((item) => {
        const o = item as Record<string, unknown>;
        return {
          role: String(o.role ?? o.speaker ?? o.author ?? ""),
          text: String(o.text ?? o.content ?? o.message ?? o.body ?? ""),
        };
      });
      return {
        utterances,
        flat: utterances.map((u) => u.text).filter(Boolean).join("\n"),
      };
    }
    if (typeof c === "string" && c.trim()) {
      return { utterances: [{ role: "user", text: c }], flat: c };
    }
  }
  // Fallback: stringify structured content for pattern scan
  const flat = JSON.stringify(raw).slice(0, 8000);
  return { utterances: [{ role: "user", text: flat }], flat };
}

async function pushKbSessionHint(
  constraints: CallConstraint[],
): Promise<boolean> {
  const kbId = process.env.MAZED_KB_ID?.trim() || "kb_9pl7oc6y11i3";
  const text = [
    "# Live session constraints (BetterSales)",
    "These rules override pitch aggressiveness for the current demo call.",
    constraintsToInstructionBlock(constraints),
    "",
    "Never invent income. Public sources only. AI disclosure already given.",
  ].join("\n");
  const result = await callMazedMcpTool("mazed_update_knowledge_base", {
    knowledge_base_id: kbId,
    add_sources: [
      {
        type: "text",
        title: `session-constraints-${Date.now()}`,
        text: text.slice(0, 20_000),
      },
    ],
  });
  return !result.isError;
}

async function appendConstraintsToAgentInstructions(
  agentId: string,
  constraints: CallConstraint[],
): Promise<boolean> {
  const got = await callMazedMcpTool("mazed_get_agent", { agent_id: agentId });
  if (got.isError) return false;
  const sc = got.structuredContent as {
    revision?: number;
    spec?: {
      spec?: string;
      name?: string;
      blocks?: Record<string, Record<string, unknown>>;
    };
  };
  const revision = sc.revision;
  const spec = sc.spec;
  if (revision == null || !spec?.blocks) return false;

  const talk = spec.blocks.talk;
  if (!talk || talk.kind !== "conversation.agent") return false;
  const block = constraintsToInstructionBlock(constraints);
  const current = String(talk.instructions ?? "");
  if (current.includes("LIVE SESSION CONSTRAINTS") && current.includes(constraints[0]?.id ?? "___")) {
    // Already contains first constraint id marker — still refresh full block
  }
  // Strip previous LIVE SESSION block then append
  const cleaned = current.replace(
    /\n## LIVE SESSION CONSTRAINTS[\s\S]*$/m,
    "",
  );
  talk.instructions = `${cleaned.trim()}\n${block}`.trim();

  const updated = await callMazedMcpTool("mazed_update_agent", {
    agent_id: agentId,
    revision,
    spec,
  });
  if (updated.isError) return false;

  // Deploy so a *new* retrieval mid-flow / next session sees it.
  // Live turn may already hold the old instructions — KB hint still helps retrieval.
  const dep = await callMazedMcpTool("mazed_deploy_agent", {
    agent_id: agentId,
  });
  return !dep.isError;
}

/**
 * Poll Mazed session, detect budget/vacation constraints, push hard rules.
 */
export async function pollAndBindSession(
  sessionId: string,
  options?: { agentId?: string; pushUpdates?: boolean },
): Promise<SessionBindState> {
  if (!isMazedMcpConfigured()) {
    throw new Error("MAZED_MCP_TOKEN is not set");
  }
  const agentId =
    options?.agentId?.trim() ||
    getSessionBindState(sessionId)?.agentId ||
    getConfiguredMazedAgentId();
  if (!agentId) throw new Error("MAZED_AGENT_ID missing");

  let state = getSessionBindState(sessionId);
  if (!state) state = initSessionBind(sessionId, agentId);

  const result = await callMazedMcpTool("mazed_get_session", {
    session_id: sessionId,
  });
  if (result.isError) {
    state.warnings.push(
      result.content?.[0]?.text || "mazed_get_session failed",
    );
    return state;
  }

  const { utterances, flat } = extractTranscript(result.structuredContent ?? result);
  state.transcriptSnippet = flat.slice(0, 500);
  state.lastPolledAt = new Date().toISOString();

  const detected = detectCallConstraints(utterances);
  const before = state.constraints.length;
  state.constraints = mergeConstraints(state.constraints, detected);
  const newlyAdded = state.constraints.length > before;

  const push = options?.pushUpdates !== false;
  if (push && newlyAdded && state.constraints.length) {
    try {
      state.kbHintPushed = await pushKbSessionHint(state.constraints);
    } catch (err) {
      state.warnings.push(
        `KB hint: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      state.agentUpdated = await appendConstraintsToAgentInstructions(
        agentId,
        state.constraints,
      );
    } catch (err) {
      state.warnings.push(
        `Agent update: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  sessionStates.set(sessionId, state);
  return state;
}
