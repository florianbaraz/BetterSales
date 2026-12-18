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
 * KB document upload is still human (MCP has no knowledge-write tool as of
 * 18 Dec 2026). Never invent undocumented Mazed REST endpoints.
 */

export type MazedDemoConfig = {
  embedUrl: string | null;
  preferredChannel: "voice+video" | "voice";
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
  "Entry / greeting node: paste DE AI disclosure (see disclosureDe) — must be first utterance",
  "Linear flow: disclose → OK to continue? → 2–3 discovery Qs → map parameterized offer from KB → 1 objection → CTA → human handoff",
  "Knowledge: add/replace entry `prospect-brief-{company}` with copied markdown from demo UI (MCP cannot write KB yet)",
  "Canvas instruction: only use brief facts; never invent registry numbers or personal emails",
  "Deploy via Canvas UI or `mazed_deploy_agent` (MCP); prefer Voice+Video channel",
  "Set MAZED_EMBED_URL for a static share link, or MAZED_AGENT_ID + MAZED_MCP_TOKEN for live join URLs",
  "Test mic once; confirm disclosure is first; dry-run with fixture company",
];

export const MAZED_HUMAN_STEPS: string[] = [
  "1. Run research in demo UI → Copy for Mazed KB",
  "2. In Mazed Canvas KB, replace active prospect brief with pasted markdown",
  "3. Start Call with Mazed (static embed or MCP session join URL)",
  "4. After call / between companies: wipe or swap KB doc (demo retention)",
];

export function getMazedConfig(): MazedDemoConfig {
  const embedUrl = process.env.MAZED_EMBED_URL?.trim() || null;
  const agentId = getConfiguredMazedAgentId();
  const mcpConfigured = isMazedMcpConfigured();
  return {
    embedUrl,
    preferredChannel: "voice+video",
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
