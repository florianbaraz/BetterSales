# BetterSales

**Grok Build Hackathon Vienna** — 18 Dec 2026.

**Production URL:** https://fleet-tungsten-49hrgox-better-sales2.vercel.app/

Vercel preview/production host for the hackathon demo. As long as the Vercel project stays claimed under Florian’s account, this URL remains available **past 20:00 Europe/Vienna today** — it does **not** auto-expire at 20:00.

Warm leads → public-web research (**Olostep** → **Apify**) → **Grok** enrich (`XAI_API_KEY`) → `ProspectBrief` → **Mazed Sales agent** (manual paste today).

---

## Note for the hackathon jury

BetterSales is an agent system for **warm leads** (e.g. Meta Ads lead forms). When a lead arrives, the pipeline researches the person on the **public web** and builds a brief for the **Mazed Sales agent** — the AI that runs the sales call.

Ideally that brief would flow into Mazed automatically (database or MCP ingest). **Mazed’s software cannot receive prospect context that way yet**, so this is not a fully automatic end-to-end system: research runs live in BetterSales, then the brief is handed to the Mazed Sales agent by **copy-paste** into the Mazed knowledge base before the video call.

---

## What is being sold

Intake field **“What is being sold”** (`productSold`) is seller-supplied (not scraped) and is written into the brief / Mazed markdown under **What is being sold**.

- Leave it empty → default offer: **BetterSales** self-sell (public research → better sales calls).
- Fill it → the Mazed Sales agent pitches **that** product/offer for this call (e.g. a washing machine, SaaS plan, service).

Optional **Offer** / **ICP** env or form fields still shape tone; `productSold` is the explicit pitch override for the agent.

---

## Product pipeline

```
Warm lead (name + email + consent)
        │
        ▼
Public research (Olostep preferred → Apify fallback)
  · email-domain pages, public search, GitHub API, optional URL
  · no LinkedIn / XING / social scrapers as primary
        │
        ▼
Grok enrich (XAI_API_KEY → Responses API; heuristic if missing/timeout)
  · sorted signals, income band (low confidence), summary, talking points
  · quote-grounded guardrails (unknown if unsourced)
        │
        ▼
ProspectBrief (+ QA gate)
        │
        ▼
Copy for Mazed KB  →  paste into Mazed Sales agent knowledge
        │
        ▼
Start Mazed video (MCP session URL) · poll mid-call budget constraints
```

Also supports classic **company URL** research (same Olostep → Apify → brief path).

**Person demo defaults (Intake):** Florian Baraz / `florian@tulimoa.com` — consent + public-only required before research.

---

## Quick start (local)

```bash
cp .env.example .env   # fill keys — never commit .env
npm install
npm run dev            # http://localhost:3000
```

Offline without keys:

```bash
USE_FIXTURE=true npm run dev
# or tick “Use offline fixture” in Intake
```

Quality check (no Olostep, Apify, xAI, or Mazed network calls):

```bash
npm run qa
```

---

## Demo flow (jury / person lead)

1. Open **Demo** or `npm run dev`. Mode defaults to **Person / lead**.
2. Tick **consent** and **public-only**.
3. Optionally set **What is being sold**, signal focus, and/or a public site URL (not LinkedIn).
4. **Research** — live SSE feed: URLs → extracts → Grok enrich → signals → brief (`POST /api/research/stream`).
5. When **QA gate** passes: **Copy for Mazed KB** → paste into Mazed Canvas knowledge (`person-brief-…`).
6. **Start Mazed video (MCP)** — join URL opens. Optionally **Poll session constraints** for mid-call budget language.
7. Agent discloses as AI (DE), does not invent income, respects hard budget/vacation constraints.

---

## Environment (local + Vercel)

| Variable | Purpose | Required for |
| --- | --- | --- |
| `OLOSTEP_API_KEY` | Preferred public-page scrape | Live research |
| `APIFY_TOKEN` | Fallback Website Content Crawler (not LinkedIn-primary) | Live research fallback |
| `XAI_API_KEY` | Grok enrichment after person scrape (signals, income band, summary). Without it a keyword heuristic runs | Strong person briefs |
| `XAI_MODEL` / `XAI_BASE_URL` / `XAI_TIMEOUT_MS` | Defaults `grok-4.7` / `https://api.grok.com/v1` / `45000` (capped by remaining route budget). `XAI_REASONING_EFFORT` default `low` | Optional |
| `GITHUB_TOKEN` | Higher rate limit for GitHub public-profile lookups | Optional |
| `PERSON_SCRAPE_BUDGET_MS` | Person fetch budget (default `26000`; with xAI timeout keeps SSE under Vercel’s 60s) | Optional |
| `MAZED_EMBED_URL` | Optional static share/embed URL | Static video link |
| `MAZED_MCP_TOKEN` | Bearer for Mazed MCP | MCP session / poll |
| `MAZED_MCP_URL` | MCP endpoint (default `https://mcp.mazed.ai/mcp`) | Optional |
| `MAZED_AGENT_ID` | Deployed agent id (`prj_…`) | MCP session mint |
| `MAZED_KB_ID` | Optional KB for mid-call constraint text | Session bind hints |
| `OFFER` / `ICP` | Defaults: BetterSales self-sell + sales-call businesses | Optional |
| `USE_FIXTURE` | Offline fixtures **only** when `true`/`1` (or Intake checkbox). Live scrape never falls back to fixture silently | Offline demos |

See `.env.example` for comments. **Never commit `.env` or real API keys.** Public GitHub repo.

---

## Research policy (person)

- Planned public sources (`src/research/lead-sources.ts`), fetched in parallel within `PERSON_SCRAPE_BUDGET_MS`:
  - company/personal email domain → `/`, `/about`, `/team`, `/impressum`;
  - university domains → site search for the exact name;
  - free-mail → no domain pages;
  - public Google search via Olostep `@olostep/google-search`;
  - GitHub public API (email or exact name);
  - optional seller-provided public URL.
- **Never fetch LinkedIn / XING / Facebook / Instagram / X** as primary (ToS / login wall).
- **Enrichment** (`src/research/enrich.ts`): Grok (`XAI_API_KEY`) or heuristic → quote-grounded guardrails; income band at most `low` confidence; Art. 9 special-category data dropped; mobiles redacted before xAI.
- Live feed: planned sources → search → fetch → enrichment → signals → brief fields.

---

## Mazed handoff (manual today)

- Primary path: **Copy for Mazed KB** → human paste into Mazed Sales agent knowledge → start video.
- MCP is used for **session mint** (`POST /api/mazed/session`) and **mid-call constraint poll** (`POST /api/mazed/session/poll`) — not for pushing the full ProspectBrief into Mazed as ingest.
- Agent instructions: DE AI disclosure first; adaptive sales; hard budget/vacation listening.

---

## API

- `GET /api/health`
- `POST /api/research` · `POST /api/research/stream` (SSE)
- `GET /api/brief/last` · `POST /api/brief/qa-gate` · `POST /api/brief/manual`
- `GET /api/mazed` · `GET /api/mazed/mcp`
- `POST /api/mazed/session` · `POST|GET /api/mazed/session/poll`

---

## Modules

| Path | Role |
| --- | --- |
| `app/` | Next.js Intake UI + API (incl. research SSE, jury note) |
| `src/research/person.ts` | Person/lead public-source fetch |
| `src/research/lead-sources.ts` | Public source planning |
| `src/research/enrich.ts` | Grok / heuristic enrichment + guardrails |
| `src/research/olostep.ts` / `apify.ts` | Scrapers |
| `src/session/constraints.ts` | Mid-call budget / vacation detection |
| `src/mazed/session-bind.ts` | Poll session → agent/KB hints |
| `fixtures/sample-person-brief.json` | Offline Florian person brief |

---

## Compliance (EU / AT demo)

Hackathon prototype under Austrian / EU expectations — **not legal advice**.

- **Consent** recorded before person research; public HTTP sources only.
- **No LinkedIn-primary** scrapers; no login / paywall bypass.
- **AI disclosure** first on the Mazed call (EU AI Act Art. 50 practice); identify controller/team; purpose limitation; voluntary continue; human handoff available.
- **No cold outbound** (§ 174 TKG 2021) — only consented judges / teammates / opted-in demo partners.
- **Minimization + provenance** — sources with URL/`fetchedAt`; mobiles redacted; never invent high-confidence income.
- **Retention** — briefs for demo day; wipe on objection; don’t ship CRM dumps to processors (Olostep, Apify, xAI, Mazed).
- UWG: no invented customers, fake urgency, or pretending to be a named human employee.

---

## License

MIT — see `LICENSE`.
