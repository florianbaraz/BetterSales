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
| `MAZED_EMBED_URL` | Share/embed URL from Mazed deploy UI (no invented API) |
| `OFFER` / `ICP` | Parameterized offer + ICP defaults |
| `USE_FIXTURE` | Force offline `fixtures/sample-brief.json` |
| `PORT` / `HOST` | Server bind (default `3847` / `0.0.0.0`) |

See `.env.example`. Never commit secrets.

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
| `src/mazed/` | Canvas checklist + human steps (no fake Mazed APIs) |
| `src/demo/public/` | One-page demo UI |
| `fixtures/sample-brief.json` | Offline brief |

## Human Mazed steps (required)

Mazed has **no verified public REST** for KB push (docs empty as of demo day). Build the agent in **Agent Canvas**:

1. Create agent → Canvas.
2. Greeting node: paste DE disclosure from UI / `GET /api/mazed` (`disclosureDe`).
3. Linear flow: disclose → continue? → discovery → map offer from KB → objection → CTA → human handoff.
4. Upload/replace KB doc `prospect-brief-{company}` with copied markdown before each company.
5. Deploy **web embed** (Voice+Video preferred; Voice fallback). Copy URL into `MAZED_EMBED_URL`.
6. Instruction: only use brief facts; never invent registry numbers or personal emails.

## API

- `GET /api/health` — key presence + default offer/ICP  
- `POST /api/research` — `{ url, offer?, icp?, forceFixture? }`  
- `GET /api/brief/last` — last stored brief + markdown  
- `GET /api/mazed` — checklist, disclosure, embed URL  
- `POST /api/brief/manual` — paste a full `ProspectBrief` if scrape fails  

## Compliance (demo)

- Public pages only; crawl capped (Olostep homepage / Apify depth 1 ≤5 pages).
- Show sources on UI; ephemeral brief in `data/last-brief.json`.
- AI disclosure first; no cold outbound to scraped phones (§ 174 TKG 2021).
- Judges/teammates only via embed.

## License

MIT — see `LICENSE`.
