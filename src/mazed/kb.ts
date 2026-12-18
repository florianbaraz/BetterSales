/**
 * Publish a prospect brief to Mazed only when the live MCP tool list
 * exposes a knowledge-write tool. This module never invents endpoints.
 */
import {
  callMazedMcpTool,
  getConfiguredMazedAgentId,
  listMazedMcpTools,
  type McpTool,
} from "./mcp.js";

const WRITE_VERB = /create|update|upsert|write|add|replace|upload|set|put/i;
const READ_VERB = /^(mazed_)?(list|search|get|query|read|find)_/i;
const KB_NAME = /knowledge|document|kb|corpus/i;
const CONTENT_KEYS = ["markdown", "content", "text", "body", "document"] as const;
const AGENT_KEYS = ["agent_id", "agentId", "project_id"] as const;

export const KB_ALTERNATIVES = [
  "Copy the brief and paste it into the Mazed Canvas knowledge entry prospect-brief-{company}.",
  "Or paste the same markdown into the agent instruction field in Canvas, then deploy. The video call uses it without a KB document.",
  "Or add one HTTP tool in Canvas that GETs this demo's /api/brief/last so the agent reads the current brief during the call.",
] as const;

export type BriefWriteTarget = {
  name: string;
  contentKey: string;
  agentKey: string | null;
};

export type BriefPublishResult = {
  inserted: boolean;
  tool?: string;
  reason?: string;
  toolNames: string[];
  alternatives: readonly string[];
};

function propertiesOf(tool: McpTool): Record<string, unknown> {
  const schema = tool.inputSchema;
  if (!schema || typeof schema !== "object") return {};
  const properties = schema.properties;
  if (!properties || typeof properties !== "object") return {};
  return properties as Record<string, unknown>;
}

/** Pick a write tool from a tools/list payload. Returns null when Mazed has none. */
export function pickBriefWriteTool(tools: McpTool[]): BriefWriteTarget | null {
  for (const tool of tools) {
    if (!KB_NAME.test(tool.name)) continue;
    if (READ_VERB.test(tool.name) && !WRITE_VERB.test(tool.name)) continue;
    if (!WRITE_VERB.test(tool.name) && !WRITE_VERB.test(tool.description ?? "")) continue;
    const props = propertiesOf(tool);
    const contentKey = CONTENT_KEYS.find((key) => key in props);
    if (!contentKey) continue;
    const agentKey = AGENT_KEYS.find((key) => key in props) ?? null;
    return { name: tool.name, contentKey, agentKey };
  }
  return null;
}

export async function publishProspectBrief(
  markdown: string,
  agentId: string | null = getConfiguredMazedAgentId(),
): Promise<BriefPublishResult> {
  const tools = await listMazedMcpTools();
  const toolNames = tools.map((tool) => tool.name);
  const target = pickBriefWriteTool(tools);
  if (!target) {
    return {
      inserted: false,
      reason: "Mazed MCP has no knowledge-write tool.",
      toolNames,
      alternatives: KB_ALTERNATIVES,
    };
  }
  const args: Record<string, unknown> = { [target.contentKey]: markdown };
  if (target.agentKey) {
    if (!agentId) {
      throw new Error("MAZED_AGENT_ID is required to write the Mazed knowledge tool");
    }
    args[target.agentKey] = agentId;
  }
  const result = await callMazedMcpTool(target.name, args);
  if (result.isError) {
    throw new Error(result.content?.[0]?.text || `${target.name} failed`);
  }
  return {
    inserted: true,
    tool: target.name,
    toolNames,
    alternatives: KB_ALTERNATIVES,
  };
}
