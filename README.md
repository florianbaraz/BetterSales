# BetterSales

**BetterSales** is a project for the **Grok Build Hackathon Vienna** (18 Dec 2026, Vienna).

Public company URL → research (**Olostep** first, **Apify** fallback) → `ProspectBrief` → **Mazed** voice/video sales call.

Offer and ICP are **parameterized** (env or per-request) — not a hardcoded product pitch. Demo prefers Voice+Video; Voice if only one works.

EU/AT defaults: public HTTP sources only, AI disclosure on call, no cold-dial from scraped numbers, source URLs always retained.

## Quick start

```bash
cp .env.example .env   # fill keys when available
npm install
npm run start          # http://0.0.0.0:3847
```

Offline without keys:

```bash
USE_FIXTURE=true npm run start
# or tick “Use offline fixture” in the UI
```

CLI:

```bash
npm run research -- https://example-company.at
npm run research -- https://example.at --fixture
```

## Environment

| Variable | Purpose |
| --- | --- |
| `OLOSTEP_API_KEY` | Preferred research (LLM extract scrape) |
| `APIFY_TOKEN` | Fallback Website Content Crawler (≤5 pages, depth 1) |
| `MAZED_EMBED_URL` | Optional static share/embed URL from Mazed UI |
| `MAZED_MCP_TOKEN` | Bearer token for Mazed MCP (local `.env` only) |
| `MAZED_MCP_URL` | MCP endpoint (default `https://mcp.mazed.ai/mcp`) |
| `MAZED_AGENT_ID` | Deployed agent id (`prj_…`) for MCP session join URLs |
| `OFFER` / `ICP` | Parameterized offer + ICP defaults |
| `USE_FIXTURE` | Force offline `fixtures/sample-brief.json` |
| `PORT` / `HOST` | Server bind (default `3847` / `0.0.0.0`) |

See `.env.example`. Never commit secrets.

## Mazed MCP

Mazed exposes a **streamable-HTTP** MCP server at `https://mcp.mazed.ai/mcp`. Put the Bearer token in `.env` as `MAZED_MCP_TOKEN` (and optionally `MAZED_MCP_URL`). Never commit the token.

With MCP you can list/create/update/deploy agents and start a web/video session that returns a **per-call join URL** (`POST /api/mazed/session` when `MAZED_AGENT_ID` is set). There is still **no MCP tool to write knowledge-base documents** — paste the prospect brief from the demo UI into the Mazed KB before the call.

In Cursor: add an MCP server pointing at that URL with Bearer auth from `MAZED_MCP_TOKEN`, then use Mazed tools from the agent chat (same tools BetterSales calls via `src/mazed/mcp.ts`).

## Demo flow

1. Open the UI → paste a public Austrian company URL (optional Offer/ICP).
2. **Research** → brief + **source URLs** + compliance card.
3. **Copy for Mazed KB** → paste into Mazed Canvas knowledge entry.
4. **Call with Mazed** (uses `MAZED_EMBED_URL`) or open Mazed’s own call UI.

## Modules

| Path | Role |
| --- | --- |
| `src/research/` | Olostep → Apify → fixture orchestrator |
| `src/brief/` | Normalize `ProspectBrief` + Mazed markdown |
| `src/compliance/` | Public-URL checks, strip personal contacts, DE disclosure |
| `src/mazed/` | Canvas checklist + Mazed MCP client (`mcp.ts`) |
| `src/demo/public/` | One-page demo UI |
| `fixtures/sample-brief.json` | Offline brief |

## Human Mazed steps

**Canvas deploy can be automated** via Mazed MCP (`mazed_update_agent` + `mazed_deploy_agent`). KB content and a static embed link still need a human when you want them:

1. Create/configure agent in Canvas **or** via MCP (needs a video/widget trigger + conversation + end).
2. Greeting / instructions: DE disclosure from UI / `GET /api/mazed` (`disclosureDe`) must be first utterance.
3. Upload/replace KB doc `prospect-brief-{company}` with copied markdown before each company (**MCP cannot write KB**).
4. Deploy (Canvas UI or MCP). Prefer Voice+Video.
5. Either set `MAZED_EMBED_URL` to a static share link, **or** set `MAZED_AGENT_ID` + `MAZED_MCP_TOKEN` and use **Start Mazed call (MCP)** / `POST /api/mazed/session`.
6. Instruction: only use brief facts; never invent registry numbers or personal emails.

## API

- `GET /api/health` — key presence + default offer/ICP  
- `POST /api/research` — `{ url, offer?, icp?, forceFixture? }`  
- `GET /api/brief/last` — last stored brief + markdown  
- `GET /api/mazed` — checklist, disclosure, embed URL, MCP flags  
- `GET /api/mazed/mcp` — MCP tool names + agents (needs `MAZED_MCP_TOKEN`)  
- `POST /api/mazed/session` — mint per-session join URL (needs MCP + `MAZED_AGENT_ID`)  
- `POST /api/brief/manual` — paste a full `ProspectBrief` if scrape fails  

## Compliance (demo)

- Public pages only; crawl capped (Olostep homepage / Apify depth 1 ≤5 pages).
- Show sources on UI; ephemeral brief in `data/last-brief.json`.
- AI disclosure first; no cold outbound to scraped phones (§ 174 TKG 2021).
- Judges/teammates only via embed.

## License

MIT — see `LICENSE`.
