# BetterSales

**BetterSales** is a project for the **Grok Build Hackathon Vienna** (18 Dec 2026, Vienna).

**Person/lead demo (default Intake):** consented lead (**Florian Baraz** / **florian@tulimoa.com**) → live public-web research feed → person `ProspectBrief` → copy into Mazed KB → **Mazed video** call (self-sell / adaptive sales with budget listening).

Also supports classic **company URL** research (Olostep → Apify → fixture).

EU/AT defaults: explicit consent before person research, public HTTP sources only (LinkedIn scrapers **not** primary), AI disclosure first, no cold-dial, mobiles redacted, income never invented (unknown/low confidence only).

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

Quality check (no Olostep, Apify, or Mazed calls):

```bash
npm run qa
```

## Demo flow (Florian — person lead)

1. Open Intake (`npm run dev`). Mode defaults to **Person / lead** with name **Florian Baraz** and email **florian@tulimoa.com**.
2. Tick **consent** (data may be used for demo research + Mazed call) and **public-only** acknowledgment.
3. Optionally choose signal focus (income, job, attitudes, vegan, bio, sustainability) and/or an optional public site URL (not LinkedIn).
4. Click **Research** — watch the **Live research feed**: URLs fetched → extracts → inferred signals → brief fields (SSE via `POST /api/research/stream`).
5. When **QA gate** passes: **Copy for Mazed KB** → paste into Mazed Canvas knowledge entry (`person-brief-florian` or similar).
6. **Start Mazed video (MCP)** — join URL opens. Mid-call: **Poll session constraints** so budget language (e.g. “can't afford a vacation”) updates hard rules (agent instructions + KB hint when MCP allows).
7. Agent must disclose as AI (DE), must not invent income, must not pitch expensive vacation if the lead cannot afford it.

Company mode: switch to **Company URL**, same copy → Mazed path.

## Environment (local + Vercel)

| Variable | Purpose | Required for |
| --- | --- | --- |
| `OLOSTEP_API_KEY` | Preferred research (public page scrape) | Live research |
| `APIFY_TOKEN` | Fallback Website Content Crawler (public sites; **not** LinkedIn-primary) | Live research fallback |
| `MAZED_EMBED_URL` | Optional static share/embed URL | Static video link |
| `MAZED_MCP_TOKEN` | Bearer token for Mazed MCP | MCP session / poll |
| `MAZED_MCP_URL` | MCP endpoint (default `https://mcp.mazed.ai/mcp`) | Optional |
| `MAZED_AGENT_ID` | Deployed agent id (`prj_…`) | MCP session mint |
| `MAZED_KB_ID` | Optional KB for mid-call constraint text | Session bind hints |
| `OFFER` / `ICP` | Defaults: BetterSales self-sell + sales-call businesses | Optional |
| `USE_FIXTURE` | Offline fixtures **only** when `true`/`1` (or Intake checkbox). Live scrape never falls back to fixture silently | Offline demos |

Never commit `.env` or real API keys. Public GitHub repo.

## Research policy (person)

- Derive candidate URLs from **email domain** (`tulimoa.com`) + optional public URL.
- **Skip LinkedIn** URLs (ToS / login / EU risk). LinkedIn Apify is not primary; optional later only with a clear disclaimer.
- Emit live progress: fetch start/ok/skip/fail → signal insights → brief fields.
- Label all person signals with confidence (`unknown` / `low` / `medium`). Income is **never** medium/high; prefer `unknown`.

## Mazed MCP (video + mid-call)

- `POST /api/mazed/session` — per-call video join URL; initializes session bind state.
- `POST /api/mazed/session/poll` — `mazed_get_session` transcript → detect budget constraints → push hard rules into agent draft (redeploy) + KB text hint when possible.
- Copy-paste brief into KB remains the primary handoff before the call.
- Agent instructions: DE AI disclosure first; adaptive sales; hard budget/vacation constraint listening.

## API

- `GET /api/health`
- `POST /api/research` — company and/or person (`mode`, `leadName`, `leadEmail`, `consentGranted`, `researchFocus`, `publicOnlyAcknowledged`)
- `POST /api/research/stream` — SSE: `progress` events then `done` payload
- `GET /api/brief/last` · `POST /api/brief/qa-gate` · `POST /api/brief/manual`
- `GET /api/mazed` · `GET /api/mazed/mcp`
- `POST /api/mazed/session` · `POST|GET /api/mazed/session/poll`

## Modules

| Path | Role |
| --- | --- |
| `app/` | Next.js Intake UI + API (incl. research SSE) |
| `src/research/person.ts` | Person/lead public-web research |
| `src/research/progress.ts` | Live activity event types |
| `src/session/constraints.ts` | Mid-call budget / vacation constraint detection |
| `src/mazed/session-bind.ts` | Poll session → update agent/KB hints |
| `fixtures/sample-person-brief.json` | Offline Florian person brief |

## Compliance (demo)

- Consent recorded before person research.
- Public pages only; LinkedIn not primary.
- AI disclosure first; no cold outbound (§ 174 TKG 2021); mobiles redacted.
- Never invent high-confidence income.

## License

MIT — see `LICENSE`.
