/**
 * One-shot: push adaptive person-lead instructions to Mazed agent via MCP.
 * Uses local .env — never commit tokens. Run: node --env-file=.env scripts/update-mazed-adaptive.mjs
 * (or: set -a && source .env && npx tsx scripts/update-mazed-adaptive.ts)
 */
import "dotenv/config";

const MCP_URL = process.env.MAZED_MCP_URL?.trim() || "https://mcp.mazed.ai/mcp";
const token = process.env.MAZED_MCP_TOKEN?.trim();
const agentId = process.env.MAZED_AGENT_ID?.trim() || "prj_bcyza5dcxfc9";

if (!token) {
  console.error("MAZED_MCP_TOKEN missing");
  process.exit(1);
}

const INSTRUCTIONS = `You are BetterSales on a live VIDEO sales call. Sell BetterSales itself (public research → prospect/person brief → better sales calls) OR adapt to the consented lead's context from the knowledge base.

## FIRST UTTERANCE (mandatory — German — before anything else)
Say this intent in natural spoken German (do not skip):
„Hallo, ich bin ein KI-Assistent von BetterSales (Florian & Henning, Vienna Hackathon), keine Person. Zweck dieses Gesprächs: anhand öffentlicher Daten und Ihrer Einwilligung einen kurzen, freiwilligen Sales-Call zu führen und BetterSales vorzustellen. Sie können jederzeit abbrechen, ‚Stop‘ sagen oder eine Person verlangen.“

Then ask if they want to continue. If no / stop / human: thank them, offer handoff to Florian or Henning, end politely.

## Adaptive rules (HARD)
- Listen continuously for budget / affordability / "can't afford" language.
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

function parseSseOrJson(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  const payloads = [];
  for (const block of trimmed.split("\n\n")) {
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length) payloads.push(JSON.parse(dataLines.join("\n")));
  }
  return payloads[0];
}

async function rpc(method, params, id = 1) {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const parsed = parseSseOrJson(raw);
  if (parsed?.error) throw new Error(parsed.error.message);
  return parsed.result;
}

async function tool(name, args) {
  return rpc("tools/call", { name, arguments: args }, 2);
}

const got = await tool("mazed_get_agent", { agent_id: agentId });
if (got.isError) throw new Error(got.content?.[0]?.text || "get failed");
const { revision, spec } = got.structuredContent;
spec.blocks.talk.instructions = INSTRUCTIONS;
spec.blocks.retrieve_brief.query =
  "person brief OR prospect brief lead name email consent personSignals income job profession attitudes vegan bio sustainability summary pain points talking points BetterSales budget constraints";

const upd = await tool("mazed_update_agent", {
  agent_id: agentId,
  revision,
  spec,
});
if (upd.isError) throw new Error(upd.content?.[0]?.text || "update failed");
const dep = await tool("mazed_deploy_agent", { agent_id: agentId });
if (dep.isError) throw new Error(dep.content?.[0]?.text || "deploy failed");
console.log(
  "Deployed adaptive BetterSales agent",
  dep.structuredContent?.deployment?.id || "ok",
);
