import { AI_DISCLOSURE_DE, AI_DISCLOSURE_EN } from "../compliance/index.js";
import {
  DEFAULT_MAZED_MCP_URL,
  getConfiguredMazedAgentId,
  isMazedMcpConfigured,
} from "./mcp.js";

/**
 * Mazed integration for BetterSales.
 *
 * Preferred automation path: Mazed MCP (streamable HTTP) with
 * MAZED_MCP_TOKEN — create/update/deploy agents, start sessions (join URL).
 * Fallback: human Canvas steps + static MAZED_EMBED_URL from Mazed UI.
 *
 * Demo channel is VIDEO (trigger.video + mazed_start_session join URL).
 * KB paste from Intake remains the primary handoff; MCP may also add text
 * sources. Mid-call: poll mazed_get_session for budget constraints.
 * Never invent undocumented Mazed REST endpoints.
 */

export type MazedDemoConfig = {
  embedUrl: string | null;
  /** Hackathon demo path is Mazed video (not voice-primary). */
  preferredChannel: "video";
  disclosureDe: string;
  disclosureEn: string;
  canvasChecklist: string[];
  humanSteps: string[];
  mcp: {
    configured: boolean;
    url: string;
    agentId: string | null;
    /** When MCP is configured, demo can mint a per-session join URL. */
    canStartSession: boolean;
  };
};

export const MAZED_CANVAS_CHECKLIST: string[] = [
  "Sign in to Mazed (hackathon credits) → create agent → open Agent Canvas (or use Mazed MCP)",
  "Video trigger (trigger.video) — demo path is video, not voice-primary",
  "Greeting instructions: DE AI disclosure (see disclosureDe) — must be first utterance",
  "Adaptive sales: listen for budget/affordability; never pitch expensive vacation if they cannot afford it",
  "Linear flow: disclose → OK to continue? → discovery → sell BetterSales using person/company brief → 1 objection → CTA → human handoff",
  "Knowledge: paste person/prospect brief markdown from Intake (Copy for Mazed KB)",
  "Only use brief facts; personSignals are low-confidence hypotheses; never invent income",
  "Deploy via Canvas UI or `mazed_deploy_agent` (MCP); keep video channel",
  "Set MAZED_EMBED_URL for a static share link, or MAZED_AGENT_ID + MAZED_MCP_TOKEN for live video join URLs",
  "Mid-call: Intake “Poll session constraints” uses mazed_get_session",
];

export const MAZED_HUMAN_STEPS: string[] = [
  "1. Person/lead research in Intake (consent) → watch live feed → Copy for Mazed KB",
  "2. Paste brief into Mazed Canvas KB (person-brief-{lead})",
  "3. Start Mazed video call (MCP session join URL preferred, or static embed)",
  "4. Mid-call: Poll session constraints if budget language appears",
  "5. After call: wipe/swap KB doc (demo retention)",
];

/** Adaptive self-sell instructions (DE disclosure + budget listening). */
export const MAZED_ADAPTIVE_INSTRUCTIONS = `You are BetterSales on a live VIDEO sales call. Sell BetterSales itself (public research → prospect/person brief → better sales calls) OR adapt to the consented lead's context from the knowledge base.

## FIRST UTTERANCE (mandatory — German — before anything else)
Say this intent in natural spoken German (do not skip):
„Hallo, ich bin ein KI-Assistent von BetterSales (Florian & Henning, Vienna Hackathon), keine Person. Zweck dieses Gesprächs: anhand öffentlicher Daten und Ihrer Einwilligung einen kurzen, freiwilligen Sales-Call zu führen und BetterSales vorzustellen. Sie können jederzeit abbrechen, ‚Stop‘ sagen oder eine Person verlangen.“

Then ask if they want to continue. If no / stop / human: thank them, offer handoff to Florian or Henning, end politely.

## Adaptive rules (HARD)
- Listen continuously for budget / affordability / “can't afford” language.
- If the lead says they cannot afford a vacation (or any expensive leisure/travel), do NOT pitch expensive vacations, luxury travel, or high-ticket leisure. Acknowledge limits; stay on BetterSales demo value / free next steps.
- Never invent income, salaries, or wealth. Person signals in the brief are low-confidence hypotheses only.
- Only use facts from the knowledge base / brief. If unknown, say you don't know.
- No cold-dial of scraped phone numbers; mobiles must be treated as redacted. This is a consenting / judge-initiated video session.
- Prefer German if the prospect speaks German; otherwise English.
- Stay concise — video call, not a monologue.

## If they continue
1. Personalize using the person or company brief (name, public signals, pains). Label uncertain signals as uncertain.
2. Ask 2–3 short discovery questions (prep time, personalization, constraints).
3. Pitch BetterSales: public-web research → brief → Mazed video — map to their pains.
4. Handle one objection briefly.
5. Clear CTA + human handoff to Florian or Henning.
`;

export function getMazedConfig(): MazedDemoConfig {
  const embedUrl = process.env.MAZED_EMBED_URL?.trim() || null;
  const agentId = getConfiguredMazedAgentId();
  const mcpConfigured = isMazedMcpConfigured();
  return {
    embedUrl,
    preferredChannel: "video",
    disclosureDe: AI_DISCLOSURE_DE,
    disclosureEn: AI_DISCLOSURE_EN,
    canvasChecklist: MAZED_CANVAS_CHECKLIST,
    humanSteps: MAZED_HUMAN_STEPS,
    mcp: {
      configured: mcpConfigured,
      url: process.env.MAZED_MCP_URL?.trim() || DEFAULT_MAZED_MCP_URL,
      agentId,
      canStartSession: mcpConfigured && Boolean(agentId),
    },
  };
}

export {
  callMazedMcpTool,
  isMazedMcpConfigured,
  listMazedAgents,
  listMazedMcpTools,
  startMazedWebSession,
  getConfiguredMazedAgentId,
  DEFAULT_MAZED_MCP_URL,
} from "./mcp.js";

export {
  pollAndBindSession,
  initSessionBind,
  getSessionBindState,
} from "./session-bind.js";
