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
| `XAI_API_KEY` | Grok enrichment pass after person scrape (sorted signals, income band, summary). Without it a keyword heuristic runs | Good person briefs |
| `XAI_MODEL` / `XAI_BASE_URL` / `XAI_TIMEOUT_MS` | Defaults `grok-4.7` / `https://api.grok.com/v1` / `45000` (capped by remaining route budget). `XAI_REASONING_EFFORT` default `low` | Optional |
| `GITHUB_TOKEN` | Higher rate limit for GitHub public-profile lookups | Optional |
| `PERSON_SCRAPE_BUDGET_MS` | Person fetch budget (default `26000`; with the xAI timeout keeps SSE under Vercel's 60s) | Optional |
| `MAZED_EMBED_URL` | Optional static share/embed URL | Static video link |
| `MAZED_MCP_TOKEN` | Bearer token for Mazed MCP | MCP session / poll |
| `MAZED_MCP_URL` | MCP endpoint (default `https://mcp.mazed.ai/mcp`) | Optional |
| `MAZED_AGENT_ID` | Deployed agent id (`prj_…`) | MCP session mint |
| `MAZED_KB_ID` | Optional KB for mid-call constraint text | Session bind hints |
| `OFFER` / `ICP` | Defaults: BetterSales self-sell + sales-call businesses | Optional |
| `USE_FIXTURE` | Offline fixtures **only** when `true`/`1` (or Intake checkbox). Live scrape never falls back to fixture silently | Offline demos |

Never commit `.env` or real API keys. Public GitHub repo.

## Research policy (person)

- Plan public sources (`src/research/lead-sources.ts`), fetched in parallel within `PERSON_SCRAPE_BUDGET_MS`:
  - company/personal email domain → `/`, `/about`, `/team`, `/impressum` (AT/DE legal notice names owners/managers);
  - university domains (`*.ac.at`, `*.edu`, `tuwien`, `uni-*`…) → site search for the exact name instead of the generic homepage;
  - free-mail domains (gmail, gmx, …) → no domain pages;
  - public Google search for the exact name (+ company brand) via Olostep's `@olostep/google-search` parser; up to 3 results that mention the surname are opened;
  - GitHub public API: profile matched by public email, else exact full name (namesake-flagged unless it points at the email domain);
  - optional seller-provided public URL.
- **Never fetch LinkedIn/XING/Facebook/Instagram/X** (ToS / login wall). Search-result snippets about them are only low-confidence hints. No username or URL guessing.
- **Enrichment pass** (`src/research/enrich.ts`): Grok (`XAI_API_KEY`, Responses API, strict JSON schema) reads the scraped text and returns job, attitudes, vegan/bio/sustainability, a probable income band, summary and talking points. Without a key (or on error/timeout) a keyword heuristic runs. Both go through code-enforced guardrails:
  - every claim needs a quote that is found in a scraped source, otherwise it becomes `unknown`;
  - `medium` needs a first-party source (email domain, seller URL, email-matched GitHub); namesake-only evidence caps at `low`;
  - income is a band (`under €30k` … `over €120k`) at `low` confidence at most, and only when a role is evidenced;
  - special-category data (GDPR Art. 9) is dropped; emails and mobiles are stripped from the summary; mobiles are redacted before text goes to xAI.
- Signals are sorted by confidence (medium → low → unknown).
- Live feed: planned sources → search results → fetch start/ok/skip/fail → enrichment start/result → signals → brief fields.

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
| `src/research/person.ts` | Person/lead public-source fetch orchestration |
| `src/research/lead-sources.ts` | Public source planning for a lead |
| `src/research/enrich.ts` | Grok/heuristic enrichment + guardrails |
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
