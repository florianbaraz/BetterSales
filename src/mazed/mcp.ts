/**
 * Minimal Mazed MCP client (streamable HTTP / SSE).
 * Auth: Bearer MAZED_MCP_TOKEN against MAZED_MCP_URL.
 * Never log tokens or Authorization headers.
 */

export const DEFAULT_MAZED_MCP_URL = "https://mcp.mazed.ai/mcp";

export type McpTool = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
};

export type McpCallResult = {
  content?: Array<{ type: string; text?: string; [k: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
};

type JsonRpcSuccess = {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

function mcpUrl(): string {
  return process.env.MAZED_MCP_URL?.trim() || DEFAULT_MAZED_MCP_URL;
}

function mcpToken(): string | null {
  const t = process.env.MAZED_MCP_TOKEN?.trim();
  return t || null;
}

export function isMazedMcpConfigured(): boolean {
  return Boolean(mcpToken());
}

function parseSseOrJson(raw: string): JsonRpcSuccess | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as JsonRpcSuccess;
  }
  const payloads: JsonRpcSuccess[] = [];
  for (const block of trimmed.split("\n\n")) {
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length) {
      payloads.push(JSON.parse(dataLines.join("\n")) as JsonRpcSuccess);
    }
  }
  return payloads[0] ?? null;
}

async function mcpRpc(
  method: string,
  params?: Record<string, unknown>,
  id = 1,
): Promise<unknown> {
  const token = mcpToken();
  if (!token) {
    throw new Error("MAZED_MCP_TOKEN is not set");
  }

  const body: Record<string, unknown> = {
    jsonrpc: "2.0",
    id,
    method,
  };
  if (params !== undefined) body.params = params;

  const res = await fetch(mcpUrl(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`Mazed MCP HTTP ${res.status}`);
  }

  const parsed = parseSseOrJson(raw);
  if (!parsed) {
    throw new Error("Mazed MCP returned empty response");
  }
  if (parsed.error) {
    throw new Error(parsed.error.message || "Mazed MCP JSON-RPC error");
  }
  return parsed.result;
}

/** tools/list — names + short descriptions (no secrets). */
export async function listMazedMcpTools(): Promise<McpTool[]> {
  const result = (await mcpRpc("tools/list", {}, 1)) as {
    tools?: McpTool[];
  };
  return result.tools ?? [];
}

/** tools/call — invoke a named Mazed MCP tool. */
export async function callMazedMcpTool(
  name: string,
  args: Record<string, unknown> = {},
): Promise<McpCallResult> {
  const result = (await mcpRpc(
    "tools/call",
    { name, arguments: args },
    2,
  )) as McpCallResult;
  return result;
}

export type MazedAgentSummary = {
  id: string;
  name: string;
  status?: string;
  active_deployment?: unknown;
};

export async function listMazedAgents(limit = 20): Promise<MazedAgentSummary[]> {
  const result = await callMazedMcpTool("mazed_list_agents", { limit });
  if (result.isError) {
    throw new Error(result.content?.[0]?.text || "mazed_list_agents failed");
  }
  const sc = result.structuredContent as
    | { agents?: MazedAgentSummary[] }
    | undefined;
  return sc?.agents ?? [];
}

export type MazedSessionStart = {
  sessionId: string;
  joinUrl: string;
  channel?: string;
  agentId?: string;
};

/** Start a web/video session; returns a per-session join URL (not a static embed). */
export async function startMazedWebSession(
  agentId: string,
): Promise<MazedSessionStart> {
  const result = await callMazedMcpTool("mazed_start_session", {
    agent_id: agentId,
  });
  if (result.isError) {
    throw new Error(result.content?.[0]?.text || "mazed_start_session failed");
  }
  const session = (
    result.structuredContent as
      | { session?: { id?: string; join_url?: string; channel?: string; agent_id?: string } }
      | undefined
  )?.session;
  const joinUrl = session?.join_url;
  const sessionId = session?.id;
  if (!joinUrl || !sessionId) {
    throw new Error("mazed_start_session did not return join_url");
  }
  return {
    sessionId,
    joinUrl,
    channel: session.channel,
    agentId: session.agent_id,
  };
}

export function getConfiguredMazedAgentId(): string | null {
  return process.env.MAZED_AGENT_ID?.trim() || null;
}
