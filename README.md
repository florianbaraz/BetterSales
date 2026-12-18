# BetterSales

**BetterSales** is a project for the **Grok Build Hackathon Vienna** (18 Dec 2026, Vienna).

Public company URL → **Intake** → research (**Olostep** first, **Apify** fallback) → `ProspectBrief` → QA gate → **Mazed video** sales call that **sells BetterSales itself** to B2B sellers who run sales calls.

Default offer/ICP are parameterized (env or per-request) so the same pipeline can pitch other offers later — the hackathon demo defaults to self-sell + sales-call ICP. Mazed path is **video** (not voice-primary); MCP `start_session` mints a per-call join URL.

EU/AT defaults: public HTTP sources only, AI disclosure first on call, no cold-dial from scraped numbers, source URLs always retained.

## Quick start (local)

```bash
cp .env.example .env   # fill keys when available — never commit .env
npm install
npm run dev            # Next.js Intake UI → http://localhost:3000
```

Offline without keys:

```bash
USE_FIXTURE=true npm run dev
# or tick “Use offline fixture” in the Intake UI
```

Express one-page demo (same APIs, legacy static UI):

```bash
npm run start:express  # http://127.0.0.1:3847
```

CLI:

```bash
npm run research -- https://example-company.at
npm run research -- https://example.at --fixture
```

Quality check (no Olostep, Apify, or Mazed calls):

```bash
npm run qa
```

## Deploy on Vercel

1. Import `florianbaraz/BetterSales` in Vercel (framework: **Next.js**).
2. Set environment variables (same names as `.env.example` — see table below). **Do not** commit secrets.
3. Deploy. Region hint in `vercel.json`: `fra1` (EU).
4. Open the deployment URL → Intake UI → research (fixture works without keys).

**Notes**

- `FileBriefStore` writes to `/tmp/bettersales` on Vercel (ephemeral across cold starts). For durable multi-user storage, implement `BriefStore` against Postgres/Supabase (interface in `src/store/types.ts`).
- Research / Mazed session routes use the Node.js runtime (`maxDuration` 60s on research).
- Offline fixture mode works on Vercel when `USE_FIXTURE=true` or the Intake checkbox is ticked.

## Environment (local + Vercel)

| Variable | Purpose | Required for |
| --- | --- | --- |
| `OLOSTEP_API_KEY` | Preferred research (LLM extract scrape) | Live research |
| `APIFY_TOKEN` | Fallback Website Content Crawler (≤5 pages, depth 1) | Live research fallback |
| `MAZED_EMBED_URL` | Optional static share/embed URL from Mazed UI | Static video link |
| `MAZED_MCP_TOKEN` | Bearer token for Mazed MCP | MCP session mint |
| `MAZED_MCP_URL` | MCP endpoint (default `https://mcp.mazed.ai/mcp`) | Optional |
| `MAZED_AGENT_ID` | Deployed agent id (`prj_…`) for MCP video join URLs | MCP session mint |
| `OFFER` / `ICP` | Defaults: BetterSales self-sell + sales-call businesses | Optional |
| `USE_FIXTURE` | Force offline `fixtures/sample-brief.json` | Offline demos |
| `BRIEF_STORE_DIR` | Override file-store directory | Optional |
| `PORT` / `HOST` | Express bind only (default `3847` / `127.0.0.1`) | Express fallback |

See `.env.example`. Never commit secrets. On Vercel, set these under Project → Settings → Environment Variables.

## Intake → Mazed flow

1. Open Intake (`npm run dev` or Vercel URL).
2. Fill **Company URL** (required), optional name override, language (DE/EN), seller notes, offer/ICP.
3. Tick **public-only acknowledgment** (required).
4. **Research** → ProspectBrief + sources + compliance card + **QA gate**.
5. When QA gate passes: **Copy for Mazed KB** → paste into Mazed Canvas knowledge entry.
6. **Start Mazed video (MCP)** (`POST /api/mazed/session`) or open a static embed if `MAZED_EMBED_URL` is set.

## BriefStore

Persistence is abstracted behind `BriefStore` (`src/store/types.ts`):

- **Now:** `FileBriefStore` — `data/last-brief.json` locally, `/tmp/bettersales` on Vercel.
- **Later:** plug Supabase/Postgres by implementing `save` / `loadLast` / `loadById` / `clearLast` and swapping `getBriefStore()` (or env-selected factory).

Records keep `ProspectBrief` plus intake metadata (`language`, `sellerNotes`, `publicOnlyAcknowledged`, …).

## Mazed MCP (video)

Mazed exposes a **streamable-HTTP** MCP server at `https://mcp.mazed.ai/mcp`. Put the Bearer token in `.env` / Vercel as `MAZED_MCP_TOKEN`. Never commit the token.

With MCP you can list/create/update/deploy agents and start a **web/video** session that returns a **per-call join URL**. There is still **no MCP tool to write knowledge-base documents**. `POST /api/mazed/brief` checks the live tool list and writes the stored brief only when a knowledge-write tool is actually present. Otherwise paste the markdown into Canvas, or paste it into the agent instructions and deploy.

## Modules

| Path | Role |
| --- | --- |
| `app/` | Next.js App Router — Intake UI + API routes (Vercel) |
| `src/server/handlers.ts` | Shared API handlers (Next + Express) |
| `src/research/` | Olostep → Apify → fixture orchestrator |
| `src/brief/` | Normalize `ProspectBrief` + Mazed markdown |
| `src/compliance/` | Public-URL checks, strip personal contacts, DE/EN disclosure |
| `src/mazed/` | Video checklist + Mazed MCP client |
| `src/store/` | `BriefStore` interface + `FileBriefStore` |
| `src/qa/` | Offline contract suite + pre-Mazed QA gate |
| `src/demo/public/` | Express static Intake (fallback) |
| `fixtures/sample-brief.json` | Offline brief (self-sell talking points) |

## Still manual (Mazed KB)

Until Mazed exposes a knowledge-write MCP tool:

1. Create/configure agent in Canvas **or** via MCP (**video** trigger).
2. Greeting: disclosure from Intake / `GET /api/mazed` must be first utterance; agent sells **BetterSales**.
3. **Upload/replace** KB doc `prospect-brief-{company}` with copied markdown before each company.
4. Deploy; keep the **video** channel.
5. Set `MAZED_EMBED_URL` **or** `MAZED_AGENT_ID` + `MAZED_MCP_TOKEN` for MCP join URLs.
6. Between prospects: wipe/swap KB to avoid cross-contamination.

## API

- `GET /api/health` — key presence + default offer/ICP + store mode  
- `POST /api/research` — `{ url, offer?, icp?, forceFixture?, companyNameOverride?, language?, sellerNotes?, publicOnlyAcknowledged: true }`  
- `GET /api/brief/last` — last stored brief + markdown + QA gate  
- `POST /api/brief/qa-gate` — evaluate a brief against the pre-Mazed gate  
- `GET /api/mazed` — checklist, disclosure, embed URL, MCP flags (`preferredChannel: "video"`)  
- `GET /api/mazed/mcp` — MCP tool names + agents (needs `MAZED_MCP_TOKEN`)  
- `POST /api/mazed/session` — mint per-session **video** join URL (needs MCP + `MAZED_AGENT_ID`)  
- `POST /api/mazed/brief` — write the stored brief only if Mazed lists a knowledge-write tool  
- `POST /api/brief/manual` — paste a full `ProspectBrief` if scrape fails  

## Compliance (demo)

- Public pages only; crawl capped (Olostep homepage / Apify depth 1 ≤5 pages).
- Show sources on UI; ephemeral brief via `BriefStore` (file today).
- AI disclosure first; no cold outbound to scraped phones (§ 174 TKG 2021).
- Judges/teammates only via Mazed video session.

## License

MIT — see `LICENSE`.
