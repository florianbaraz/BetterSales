/**
 * Offline quality gate for BetterSales.
 *
 * Checks the contracts that can be proven without live research or Mazed:
 * fixture ↔ ProspectBrief schema ↔ Mazed markdown, offer/ICP overrides,
 * public http(s) URLs, personal-email and AT-mobile redaction, and that
 * live scrape misses error out (fixture only when forceFixture / USE_FIXTURE).
 *
 * Any fetch during this process fails the run.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { briefToMazedMarkdown, buildProspectBrief } from "../brief/index.js";
import {
  AI_DISCLOSURE_DE,
  COMPLIANCE_CARD,
  assertPublicHttpUrl,
  defaultComplianceNotes,
  sanitizeContactHints,
  stripPersonalEmails,
  stripPersonalPhones,
} from "../compliance/index.js";
import { isMazedMcpConfigured } from "../mazed/mcp.js";
import {
  isExplicitUseFixture,
  loadFixtureBrief,
  loadPersonFixtureBrief,
  researchCompany,
  researchLead,
} from "../research/index.js";
import { guardEnrichment } from "../research/enrich.js";
import {
  classifyEmailDomain,
  universityBaseDomain,
} from "../research/lead-sources.js";
import {
  buildPublicLeadUrls,
  isLinkedInUrl,
  pickFollowUpLinks,
  planLeadSources,
} from "../research/person.js";
import { detectCallConstraints } from "../session/constraints.js";
import { FileBriefStore } from "../store/file-store.js";
import { ProspectBriefSchema, type ProspectBrief } from "../types.js";
import { evaluateBriefQaGate } from "./gate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.resolve(__dirname, "../../fixtures/sample-brief.json");

const KEYS = [
  "OLOSTEP_API_KEY",
  "APIFY_TOKEN",
  "MAZED_MCP_TOKEN",
  "MAZED_API_KEY",
  "USE_FIXTURE",
  "OFFER",
  "ICP",
  "XAI_API_KEY",
  "GROK_API_KEY",
  "XAI_BASE_URL",
  "XAI_MODEL",
  "XAI_TIMEOUT_MS",
  "GITHUB_TOKEN",
  "PERSON_SCRAPE_BUDGET_MS",
] as const;

let networkCalls = 0;

type MockRoute = (
  url: string,
  init?: RequestInit,
) => Response | null | Promise<Response | null>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Swap the network fence for a scripted router; unknown URLs throw. */
async function withMockFetch<T>(
  route: MockRoute,
  fn: (calls: string[]) => Promise<T>,
): Promise<T> {
  const fenced = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const res = await route(url, init);
    if (!res) throw new Error(`QA mock: unexpected fetch ${url}`);
    return res;
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = fenced;
  }
}

async function withEnv<T>(
  vars: Record<string, string>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    saved.set(k, process.env[k]);
    process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const LEAD_PAGES: Record<string, string> = {
  "https://tulimoa.com/":
    "# Tulimoa\nTulimoa builds AI tools for sales teams in Vienna.\nWe care about sustainable software and climate-friendly hosting.",
  "https://tulimoa.com/about":
    "## About\nFlorian Baraz is the founder of Tulimoa and builds sales tooling.\nFlorian is passionate about practical AI that respects people's time.\nMobil: +43 660 1234567",
  "https://tulimoa.com/team": "404 Not Found",
  "https://tulimoa.com/impressum":
    "Impressum\nTulimoa e.U., Inhaber: Florian Baraz, Wien. Unternehmensgegenstand: Softwareentwicklung.",
  "https://viennaconf.example/speakers/florian-baraz":
    "Vienna Conf 2026 speakers\nSpeaker: Florian Baraz. Builder of BetterSales and other hackathon projects.",
};

const SEARCH_HITS = [
  {
    title: "Florian Baraz – Founder – Tulimoa | LinkedIn",
    link: "https://at.linkedin.com/in/florianbaraz",
    snippet: "Founder at Tulimoa · Vienna",
    position: 1,
  },
  {
    title: "Florian Baraz (fbaraz) · GitHub",
    link: "https://github.com/fbaraz",
    snippet: "Florian Baraz builds things.",
    position: 2,
  },
  {
    title: "Florian Baraz — Speaker",
    link: "https://viennaconf.example/speakers/florian-baraz",
    snippet: "Talk on pragmatic AI sales tooling.",
    position: 3,
  },
  {
    title: "Some unrelated page",
    link: "https://example.org/other",
    snippet: "Nothing about this lead.",
    position: 4,
  },
];

type XaiMode = "ok" | "error";

/** Scripted Olostep + GitHub + xAI for the Florian / tulimoa.com lead. */
function leadRouter(opts: { xai: XaiMode; xaiBodies: string[] }): MockRoute {
  return async (url, init) => {
    if (url === "https://api.olostep.com/v1/scrapes") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        url_to_scrape: string;
        parser?: { id: string };
      };
      if (body.parser?.id === "@olostep/google-search") {
        return jsonResponse({
          result: { json_content: JSON.stringify({ organic: SEARCH_HITS }) },
        });
      }
      const page = LEAD_PAGES[body.url_to_scrape];
      if (page === undefined) return jsonResponse({ error: "not mocked" }, 404);
      return jsonResponse({ result: { markdown_content: page } });
    }
    if (url.startsWith("https://api.github.com/search/users")) {
      const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
      return jsonResponse({ items: q.includes("in:email") ? [] : [{ login: "fbaraz" }] });
    }
    if (url === "https://api.github.com/users/fbaraz") {
      return jsonResponse({
        login: "fbaraz",
        html_url: "https://github.com/fbaraz",
        name: "Florian Baraz",
        blog: "https://tulimoa.com",
        bio: "Founder @ Tulimoa. Building AI sales tools.",
        public_repos: 12,
        followers: 30,
      });
    }
    if (url.startsWith("https://api.github.com/users/fbaraz/repos")) {
      return jsonResponse([
        { name: "BetterSales", description: "research → brief → video call", language: "TypeScript" },
      ]);
    }
    if (url === "https://api.grok.com/v1/responses") {
      const raw = String(init?.body ?? "");
      opts.xaiBodies.push(raw);
      if (opts.xai === "error") return jsonResponse({ error: "overloaded" }, 503);
      const prompt = (JSON.parse(raw) as { input: Array<{ content: string }> }).input[1]!.content;
      const ids = new Map<string, string>();
      for (const m of prompt.matchAll(/\[(S\d+)\] kind=\S+ firstParty=\S+ url=(\S+)/g)) {
        ids.set(m[2]!, m[1]!);
      }
      const id = (u: string) => ids.get(u) ?? "S99";
      const out = {
        identity: { match: "strong", note: "About page names the lead" },
        summary:
          "Florian Baraz founded Tulimoa, a Vienna studio building AI sales tools. Reach him at florian@tulimoa.com.",
        employerOrProject: "Tulimoa",
        companyOffering: "AI tools for sales teams",
        signals: [
          {
            key: "job_profession",
            value: "Founder / owner of Tulimoa (e.U.)",
            confidence: "medium",
            rationale: "About page and Impressum",
            evidence: [{ sourceId: id("https://tulimoa.com/about"), quote: "Florian Baraz is the founder of Tulimoa" }],
          },
          {
            key: "personal_attitudes",
            value: "Values pragmatic building",
            confidence: "medium",
            rationale: "Own profile wording",
            evidence: [{ sourceId: id("https://viennaconf.example/speakers/florian-baraz"), quote: "Builder of BetterSales and other hackathon projects" }],
          },
          {
            key: "vegan",
            value: "Vegan lifestyle",
            confidence: "low",
            rationale: "Invented by the model",
            evidence: [{ sourceId: id("https://tulimoa.com/about"), quote: "Florian eats only plants every single day" }],
          },
          {
            key: "sustainability",
            value: "Company stresses sustainable software and climate-friendly hosting",
            confidence: "medium",
            rationale: "Homepage statement",
            evidence: [{ sourceId: id("https://tulimoa.com/"), quote: "We care about sustainable software and climate-friendly hosting." }],
          },
        ],
        incomeBand: { band: "€50–80k", confidence: "low", basis: "Founder of a small e.U. studio" },
        talkingPoints: [
          "He builds sales tooling himself — show how BetterSales saves prep time",
          "Sustainability matters to Tulimoa — mention lean hosting",
          "Keep it practical: one concrete workflow demo",
        ],
        painPoints: ["Time spent on manual prospect research"],
      };
      return jsonResponse({
        output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(out) }] }],
      });
    }
    return null;
  };
}

type FeedEvent = { type: string; step?: string; url?: string; message?: string };

function collect(events: FeedEvent[]) {
  return (e: Record<string, unknown>) =>
    events.push({
      type: String(e.type),
      step: e.step ? String(e.step) : undefined,
      url: e.url ? String(e.url) : undefined,
      message: e.message ? String(e.message) : undefined,
    });
}

function installNetworkFence(): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    networkCalls += 1;
    throw new Error("QA refused a network call");
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function withoutLiveEnv(): () => void {
  const saved = new Map<string, string | undefined>();
  for (const key of KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

type Check = {
  name: string;
  run: () => Promise<void>;
};

function requireMarkdownContract(brief: ProspectBrief, markdown: string): void {
  const isPerson = brief.researchMode === "person" || Boolean(brief.leadName);
  if (isPerson) {
    assert.ok(
      markdown.includes(`# Person brief — ${brief.leadName || brief.companyName}`),
    );
    assert.match(markdown, /Consent \(EU\/AT\)/);
    assert.match(markdown, /Never invent income/);
  } else {
    assert.ok(markdown.includes(`# Prospect brief — ${brief.companyName}`));
    assert.match(
      markdown,
      /Never invent registry numbers, pricing, or personal emails/,
    );
  }
  assert.ok(
    markdown.includes(`**Domain:** ${brief.domain}`) ||
      markdown.includes(`**Domain / anchor:** ${brief.domain}`),
  );
  if (brief.icp) assert.ok(markdown.includes(brief.icp));
  assert.equal(brief.talkingPoints.length <= 3, true);
  if (brief.talkingPoints.length === 0) {
    assert.match(markdown, /\(none — do not invent\)/);
  }
  for (const source of brief.sources) {
    assert.equal(assertPublicHttpUrl(source.url).protocol.startsWith("http"), true);
    assert.ok(markdown.includes(source.url), `markdown missing source ${source.url}`);
  }
  for (const note of brief.complianceNotes) {
    assert.ok(markdown.includes(note));
  }
  assert.match(markdown, /Start with AI disclosure \(DE\)/);
  assert.match(markdown, /No cold-dial of scraped numbers/);
  assert.match(markdown, /## Sources/);
  assert.match(markdown, /## Compliance/);
}

const checks: Check[] = [
  {
    name: "fixture matches ProspectBrief schema",
    async run() {
      const raw: unknown = JSON.parse(await readFile(FIXTURE_PATH, "utf8"));
      const brief = ProspectBriefSchema.parse(raw);
      assert.equal(brief.researchProvider, "fixture");
      assert.ok(brief.companyName.length > 0);
      assert.ok(brief.sources.length >= 1);
      assert.ok(brief.complianceNotes.some((n) => /disclosure/i.test(n)));
      assert.ok(brief.complianceNotes.some((n) => /public http/i.test(n)));
      assert.deepEqual(brief.likelyPainPoints, []);
      assert.deepEqual(brief.talkingPoints, []);
    },
  },
  {
    name: "fixture markdown keeps sources, ICP, and call rules",
    async run() {
      const brief = ProspectBriefSchema.parse(
        JSON.parse(await readFile(FIXTURE_PATH, "utf8")),
      );
      requireMarkdownContract(brief, briefToMazedMarkdown(brief));
    },
  },
  {
    name: "schema rejects more than three talking points",
    async run() {
      const brief = ProspectBriefSchema.parse(
        JSON.parse(await readFile(FIXTURE_PATH, "utf8")),
      );
      const tooMany = {
        ...brief,
        talkingPoints: ["Eins", "Zwei", "Drei", "Vier"],
      };
      assert.equal(tooMany.talkingPoints.length, 4);
      assert.throws(() => ProspectBriefSchema.parse(tooMany));
    },
  },
  {
    name: "offer and ICP overrides land on the fixture brief",
    async run() {
      const brief = await loadFixtureBrief({
        offer: "QA offer alpha",
        icp: "QA icp beta",
      });
      assert.equal(brief.icp, "QA icp beta");
      assert.match(brief.suggestedOffer, /QA offer alpha/);
      assert.match(brief.suggestedOffer, new RegExp(brief.companyName));
      assert.equal(brief.researchProvider, "fixture");
      requireMarkdownContract(brief, briefToMazedMarkdown(brief));
    },
  },
  {
    name: "built brief caps talking points and keeps every source",
    async run() {
      const startUrl = "https://qa.example.at/about";
      const sources = [
        { url: startUrl, fetchedAt: "2026-12-18T12:00:00.000Z" },
        { url: "https://qa.example.at/impressum", fetchedAt: "2026-12-18T12:00:01.000Z" },
      ];
      const brief = buildProspectBrief({
        startUrl,
        sources,
        facts: {
          companyName: "QA GmbH",
          summary:
            "Öffentliche Produktseite für Sensorik. Kontakt anna@firma.at oder info@firma.at.",
          markdownSnippet: "ROHTEXT-MARKER langer Seitenausschnitt der nicht in die Summary darf.",
          impressumHints: "Impressum-Rohtext",
          productsOrServices: ["Sensorik"],
          talkingPoints: ["Eins", "Zwei", "Drei", "Vier", "Fünf"],
          likelyPainPoints: [],
        },
        offerParams: { offer: "QA offer", icp: "QA icp" },
        researchProvider: "manual",
      });
      assert.deepEqual(brief.talkingPoints, ["Eins", "Zwei", "Drei"]);
      assert.equal(
        brief.summary,
        "Öffentliche Produktseite für Sensorik. Kontakt [redacted-email] oder info@firma.at.",
      );
      assert.equal(brief.summary.includes("anna@firma.at"), false);
      assert.equal(brief.summary.includes("ROHTEXT-MARKER"), false);
      assert.equal(brief.summary.includes("Impressum-Rohtext"), false);
      assert.equal(brief.sources.length, 2);
      assert.equal(brief.domain, "qa.example.at");
      assert.deepEqual(brief.likelyPainPoints, []);
      assert.match(
        briefToMazedMarkdown(brief),
        /hypotheses — ask, do not state as fact/,
      );
      for (const note of defaultComplianceNotes()) {
        assert.ok(brief.complianceNotes.includes(note));
      }
      requireMarkdownContract(brief, briefToMazedMarkdown(brief));
    },
  },
  {
    name: "public URL guard allows only http(s)",
    async run() {
      assert.equal(assertPublicHttpUrl("example.at").href, "https://example.at/");
      assert.equal(assertPublicHttpUrl("http://example.at/a").protocol, "http:");
      assert.throws(() => assertPublicHttpUrl("file:///C:/Windows"), /http\(s\)/);
      assert.throws(() => assertPublicHttpUrl("http://"), /Invalid URL/);
      for (const blocked of [
        "http://127.0.0.1",
        "http://10.1.2.3",
        "http://192.168.1.10/admin",
        "http://172.16.0.1",
        "http://169.254.169.254",
        "http://localhost:3847",
        "http://printer.local",
        "http://[::1]/",
      ]) {
        assert.throws(() => assertPublicHttpUrl(blocked), /Private or local/);
      }
    },
  },
  {
    name: "personal inboxes drop, generic inboxes stay",
    async run() {
      const kept = stripPersonalEmails([
        "info@firma.at",
        "sales@firma.at",
        "kontakt@firma.at",
        "anna@firma.at",
        "max.mustermann@firma.at",
      ]);
      assert.deepEqual(kept, ["info@firma.at", "sales@firma.at", "kontakt@firma.at"]);
    },
  },
  {
    name: "Austrian mobiles are redacted in text and in the phone list",
    async run() {
      const text = "Festnetz 01 58000 und Mobil +43 660 1111111 sowie 0664 2222222.";
      const cleaned = stripPersonalPhones(text);
      assert.equal(cleaned.includes("+43 660"), false);
      assert.equal(cleaned.includes("0664 2222222"), false);
      assert.equal(cleaned.includes("01 58000"), true);
      assert.equal(cleaned.split("[redacted-mobile]").length, 3);

      const sanitized = sanitizeContactHints({
        emails: ["info@firma.at", "anna@firma.at"],
        phones: ["+43 660 1111111", "0664 2222222", "01 58000"],
        text,
      });
      assert.deepEqual(sanitized.emails, ["info@firma.at"]);
      assert.deepEqual(sanitized.phones, ["01 58000"]);
      assert.equal(sanitized.text.includes("+43 660"), false);
      assert.equal(sanitized.text.includes("0664 2222222"), false);
      assert.ok(
        sanitized.notes.some((n) => /personal emails/i.test(n)),
      );
      assert.ok(sanitized.notes.some((n) => /mobile/i.test(n)));
    },
  },
  {
    name: "disclosure and compliance card are present",
    async run() {
      assert.match(AI_DISCLOSURE_DE, /KI-Assistent/);
      assert.match(AI_DISCLOSURE_DE, /Stop/);
      assert.equal(COMPLIANCE_CARD.length, 4);
      assert.ok(COMPLIANCE_CARD.some((line) => /cold-dial/i.test(line)));
      assert.ok(COMPLIANCE_CARD.some((line) => /Public pages only/i.test(line)));
    },
  },
  {
    name: "forced fixture research stays offline and valid",
    async run() {
      const result = await researchCompany({
        url: "https://ignored.example.at",
        forceFixture: true,
        offer: "Forced offer",
        icp: "Forced icp",
      });
      assert.equal(result.provider, "fixture");
      assert.ok(result.warnings.some((w) => w.includes("USE_FIXTURE")));
      assert.equal(result.brief.icp, "Forced icp");
      assert.match(result.brief.suggestedOffer, /Forced offer/);
      ProspectBriefSchema.parse(result.brief);
      requireMarkdownContract(result.brief, briefToMazedMarkdown(result.brief));
    },
  },
  {
    name: "missing keys fail live without silent fixture fallback",
    async run() {
      const requested = "https://requested.example.at/team";
      await assert.rejects(
        () =>
          researchCompany({
            url: requested,
            offer: "Fallback offer",
            icp: "Fallback icp",
          }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.match(msg, /Live company research failed/);
          assert.match(msg, /explicitly opted in/i);
          assert.ok(msg.includes(requested));
          assert.equal(msg.includes("Beispiel"), false);
          return true;
        },
      );
    },
  },
  {
    name: "provider error bodies stay out of warnings and the live feed",
    async run() {
      process.env.OLOSTEP_API_KEY = "qa-not-a-real-key";
      process.env.APIFY_TOKEN = "qa-not-a-real-token";
      const fenced = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response("SECRET_PROVIDER_BODY", { status: 500 })) as typeof fetch;
      const leaked: string[] = [];
      try {
        await assert.rejects(
          () =>
            researchCompany({
              url: "https://requested.example.at/team",
              onProgress: (event) => {
                const text = JSON.stringify(event);
                if (text.includes("SECRET_PROVIDER_BODY")) leaked.push(text);
              },
            }),
          (err: unknown) => {
            const message = err instanceof Error ? err.message : String(err);
            assert.equal(message.includes("SECRET_PROVIDER_BODY"), false);
            assert.match(message, /Live company research failed/);
            return true;
          },
        );
      } finally {
        globalThis.fetch = fenced;
        delete process.env.OLOSTEP_API_KEY;
        delete process.env.APIFY_TOKEN;
      }
      assert.deepEqual(leaked, []);
    },
  },
  {
    name: "invalid URL is rejected before any scrape",
    async run() {
      await assert.rejects(
        () => researchCompany({ url: "http://" }),
        /Invalid URL/,
      );
      await assert.rejects(
        () => researchCompany({ url: "http://127.0.0.1" }),
        /Private or local/,
      );
      await assert.rejects(
        () => researchCompany({ url: "file:///C:/Windows" }),
        /http\(s\)/,
      );
    },
  },
  {
    name: "Mazed MCP stays unconfigured when no token is set",
    async run() {
      assert.equal(isMazedMcpConfigured(), false);
    },
  },
  {
    name: "QA gate passes fixture and allows empty talking points",
    async run() {
      const brief = ProspectBriefSchema.parse(
        JSON.parse(await readFile(FIXTURE_PATH, "utf8")),
      );
      const pass = evaluateBriefQaGate(brief, {
        publicOnlyAcknowledged: true,
      });
      assert.equal(pass.ok, true);
      assert.equal(pass.canStartMazed, true);

      const emptyTalking = evaluateBriefQaGate(
        { ...brief, talkingPoints: [] },
        { publicOnlyAcknowledged: true },
      );
      assert.equal(emptyTalking.ok, true);
      assert.equal(emptyTalking.canStartMazed, true);
      assert.ok(
        emptyTalking.warnings.some((w) => /talking point/i.test(w)),
      );

      const noAck = evaluateBriefQaGate(brief, {
        publicOnlyAcknowledged: false,
      });
      assert.equal(noAck.canStartMazed, false);
    },
  },
  {
    name: "FileBriefStore round-trips brief + intake meta",
    async run() {
      const dir = await mkdtemp(path.join(tmpdir(), "bettersales-qa-"));
      try {
        const store = new FileBriefStore(dir);
        const brief = ProspectBriefSchema.parse(
          JSON.parse(await readFile(FIXTURE_PATH, "utf8")),
        );
        const saved = await store.save(brief, {
          companyUrl: "https://beispiel-technik.example.at/",
          language: "de",
          publicOnlyAcknowledged: true,
          sellerNotes: "Judge demo — seller_supplied",
        });
        assert.ok(saved.id);
        const loaded = await store.loadLast();
        assert.ok(loaded);
        assert.equal(loaded.brief.companyName, brief.companyName);
        assert.equal(loaded.intake?.sellerNotes, "Judge demo — seller_supplied");
        assert.equal(loaded.intake?.publicOnlyAcknowledged, true);
        await store.clearLast();
        assert.equal(await store.loadLast(), null);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  },
  {
    name: "intake overrides company name, language, and seller notes",
    async run() {
      const result = await researchCompany({
        url: "https://override.example.at",
        forceFixture: true,
        companyNameOverride: "Override GmbH",
        language: "en",
        sellerNotes: "Role: Head of Sales",
        offer: "Override offer",
        icp: "Override icp",
      });
      assert.equal(result.brief.companyName, "Override GmbH");
      assert.equal(result.brief.language, "en");
      assert.equal(result.brief.sellerNotes, "Role: Head of Sales");
      assert.match(result.brief.suggestedOffer, /Override offer/);
      assert.match(result.brief.suggestedOffer, /Override GmbH/);
      const md = briefToMazedMarkdown(result.brief);
      assert.match(md, /seller_supplied/);
      assert.match(md, /Head of Sales/);
      assert.match(md, /AI disclosure \(EN\)/);
    },
  },
  {
    name: "what is being sold reaches the brief, offer, and Mazed markdown",
    async run() {
      const result = await researchCompany({
        url: "https://product.example.at",
        forceFixture: true,
        productSold: "Washing machine",
        language: "en",
      });
      assert.equal(result.brief.productSold, "Washing machine");
      assert.match(result.brief.suggestedOffer, /Washing machine/);
      const md = briefToMazedMarkdown(result.brief);
      assert.match(md, /## What is being sold/);
      assert.match(md, /Sell "Washing machine"/);
      assert.doesNotMatch(md, /BetterSales self-sell/);

      const withOffer = await researchCompany({
        url: "https://product.example.at",
        forceFixture: true,
        productSold: "Washing machine",
        offer: "Explicit offer wins",
      });
      assert.equal(withOffer.brief.productSold, "Washing machine");
      assert.match(withOffer.brief.suggestedOffer, /Explicit offer wins/);
    },
  },
  {
    name: "person fixture has consent, unknown income, and Mazed markdown",
    async run() {
      const brief = await loadPersonFixtureBrief({
        leadName: "Florian Baraz",
        leadEmail: "florian@tulimoa.com",
        consent: {
          granted: true,
          recordedAt: "2026-12-18T15:00:00.000Z",
          purpose: "Demo research + Mazed video call; public sources only (EU/AT)",
          leadName: "Florian Baraz",
          leadEmail: "florian@tulimoa.com",
        },
      });
      assert.equal(brief.researchMode, "person");
      assert.equal(brief.consent?.granted, true);
      const income = brief.personSignals?.find((s) => s.key === "income_level");
      assert.ok(income);
      assert.equal(income!.confidence === "unknown" || income!.confidence === "low", true);
      assert.match(income!.value, /unknown|never invent|LOW confidence/i);
      requireMarkdownContract(brief, briefToMazedMarkdown(brief));
      const gate = evaluateBriefQaGate(brief, { publicOnlyAcknowledged: true });
      assert.equal(gate.canStartMazed, true);
    },
  },
  {
    name: "person research requires consent and prefers public domain URLs",
    async run() {
      await assert.rejects(
        () =>
          researchLead({
            leadName: "Florian Baraz",
            leadEmail: "florian@tulimoa.com",
            consentGranted: false,
            forceFixture: true,
          }),
        /consent/i,
      );
      const urls = buildPublicLeadUrls({
        leadName: "Florian Baraz",
        leadEmail: "florian@tulimoa.com",
        companyUrl: "https://www.linkedin.com/in/someone",
      });
      assert.equal(urls.some((u) => isLinkedInUrl(u)), false);
      assert.ok(urls.some((u) => /tulimoa\.com/i.test(u)));
      assert.equal(isLinkedInUrl("https://www.linkedin.com/in/x"), true);

      const events: string[] = [];
      const result = await researchLead({
        leadName: "Florian Baraz",
        leadEmail: "florian@tulimoa.com",
        consentGranted: true,
        forceFixture: true,
        onProgress: (e) => events.push(e.type),
      });
      assert.equal(result.provider, "fixture");
      assert.equal(result.brief.leadName, "Florian Baraz");
      assert.ok(events.includes("status"));
      assert.ok(events.includes("signal") || events.includes("brief_field"));
      requireMarkdownContract(result.brief, briefToMazedMarkdown(result.brief));
    },
  },
  {
    name: "USE_FIXTURE only when explicitly true|1",
    async run() {
      assert.equal(isExplicitUseFixture(false, undefined), false);
      assert.equal(isExplicitUseFixture(false, ""), false);
      assert.equal(isExplicitUseFixture(false, "false"), false);
      assert.equal(isExplicitUseFixture(false, "0"), false);
      assert.equal(isExplicitUseFixture(false, "no"), false);
      assert.equal(isExplicitUseFixture(undefined, "true"), true);
      assert.equal(isExplicitUseFixture(undefined, "1"), true);
      assert.equal(isExplicitUseFixture(undefined, "TRUE"), true);
      assert.equal(isExplicitUseFixture(true, "false"), true);
    },
  },
  {
    name: "typed lead fixture never returns tulimoa/Florian sample",
    async run() {
      const brief = await loadPersonFixtureBrief({
        leadName: "Ada Lovelace",
        leadEmail: "ada@example.com",
        consent: {
          granted: true,
          recordedAt: "2026-12-18T15:00:00.000Z",
          purpose: "Demo research + Mazed video call; public sources only (EU/AT)",
          leadName: "Ada Lovelace",
          leadEmail: "ada@example.com",
        },
      });
      assert.equal(brief.leadName, "Ada Lovelace");
      assert.equal(brief.leadEmail, "ada@example.com");
      assert.equal(brief.companyName, "Ada Lovelace");
      assert.equal(brief.domain, "example.com");
      assert.equal(brief.sources.some((s) => /tulimoa/i.test(s.url)), false);
      assert.ok(brief.sources.some((s) => /example\.com/i.test(s.url)));
      assert.equal(/florian|tulimoa/i.test(brief.summary), false);
      assert.match(brief.summary, /Ada Lovelace/);

      const events: Array<{
        type: string;
        step?: string;
        url?: string;
        message?: string;
        fieldsUrls?: string;
      }> = [];
      const result = await researchLead({
        leadName: "Ada Lovelace",
        leadEmail: "ada@example.com",
        consentGranted: true,
        forceFixture: true,
        onProgress: (e) =>
          events.push({
            type: e.type,
            step: "step" in e ? String(e.step ?? "") : undefined,
            url: "url" in e ? String(e.url ?? "") : undefined,
            message: "message" in e ? String(e.message ?? "") : undefined,
            fieldsUrls:
              e.type === "extract" && e.fields && "urls" in e.fields
                ? String(e.fields.urls ?? "")
                : undefined,
          }),
      });
      assert.equal(result.provider, "fixture");
      assert.equal(result.brief.domain, "example.com");
      assert.equal(result.brief.companyName, "Ada Lovelace");
      assert.equal(
        result.brief.sources.some((s) => /tulimoa/i.test(s.url)),
        false,
      );
      assert.ok(
        events.some(
          (e) =>
            e.type === "url" &&
            e.step === "fetch_ok" &&
            /example\.com/i.test(e.url || ""),
        ),
      );
      assert.ok(
        events.some(
          (e) =>
            e.type === "status" &&
            /Ada Lovelace/i.test(e.message || "") &&
            /ada@example\.com/i.test(e.message || ""),
        ),
      );
      assert.ok(
        events.some(
          (e) =>
            e.type === "extract" &&
            e.step === "url_plan" &&
            /example\.com/i.test(e.fieldsUrls || ""),
        ),
        "fixture SSE must show planned URLs for the typed lead",
      );
      requireMarkdownContract(result.brief, briefToMazedMarkdown(result.brief));
    },
  },
  {
    name: "live-path scrape miss fails without silent fixture",
    async run() {
      // Scraper keys cleared; the keyless GitHub lookup is the only call and it fails offline.
      await withMockFetch(
        (url) => {
          if (url.startsWith("https://api.github.com/")) {
            throw new Error("offline");
          }
          return null;
        },
        async (calls) => {
          await assert.rejects(
            () =>
              researchLead({
                leadName: "Grace Hopper",
                leadEmail: "grace@navy.example",
                consentGranted: true,
                forceFixture: false,
              }),
            (err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              assert.match(msg, /Live person research failed/);
              assert.match(msg, /Grace Hopper/);
              assert.match(msg, /grace@navy\.example/);
              assert.match(msg, /explicitly opted in/i);
              assert.equal(/tulimoa/i.test(msg), false);
              return true;
            },
          );
          assert.ok(calls.every((u) => u.startsWith("https://api.github.com/")));
        },
      );
    },
  },
  {
    name: "lead source plan goes beyond the domain root without guessing",
    async run() {
      const company = planLeadSources({
        leadName: "Florian Baraz",
        leadEmail: "florian@tulimoa.com",
        companyUrl: "https://www.linkedin.com/in/florianbaraz",
      });
      const urls = company.map((p) => p.url);
      for (const path of ["/", "/about", "/team", "/impressum"]) {
        assert.ok(urls.includes(`https://tulimoa.com${path}`), `missing ${path}`);
      }
      assert.ok(company.some((p) => p.kind === "web_search" && /tulimoa/.test(p.query ?? "")));
      assert.ok(company.some((p) => p.kind === "web_search" && p.query === '"Florian Baraz"'));
      assert.ok(company.some((p) => p.kind === "github"));
      assert.equal(urls.some((u) => isLinkedInUrl(u)), false);
      assert.equal(urls.some((u) => /^https:\/\/github\.com\//.test(u)), false, "no guessed GitHub usernames");

      const freemail = planLeadSources({ leadName: "Ada Lovelace", leadEmail: "ada.l@gmail.com" });
      assert.equal(freemail.some((p) => /gmail\.com/.test(p.url) && p.kind === "domain_page"), false);
      assert.ok(freemail.some((p) => p.kind === "web_search"));

      const uni = planLeadSources({ leadName: "Max Muster", leadEmail: "e1234567@student.tuwien.ac.at" });
      assert.equal(universityBaseDomain("student.tuwien.ac.at"), "tuwien.ac.at");
      assert.ok(uni.some((p) => p.query === '"Max Muster" site:tuwien.ac.at'));
      assert.equal(uni.some((p) => p.kind === "domain_page"), false);

      assert.equal(classifyEmailDomain("florianbaraz.com", "Florian Baraz"), "personal");
      assert.equal(classifyEmailDomain("mail.tulimoa.com", "Florian Baraz"), "company");

      const follow = pickFollowUpLinks(SEARCH_HITS, "Florian Baraz", new Set());
      assert.deepEqual(follow, [
        "https://github.com/fbaraz",
        "https://viennaconf.example/speakers/florian-baraz",
      ]);
      assert.deepEqual(
        pickFollowUpLinks(SEARCH_HITS, "Florian Baraz", new Set(["https://github.com/fbaraz"])),
        ["https://viennaconf.example/speakers/florian-baraz"],
      );
    },
  },
  {
    name: "enrichment guard drops unquoted claims and caps income + namesakes",
    async run() {
      const docs = [
        {
          id: "S1",
          kind: "web_search" as const,
          url: "https://www.google.com/search?q=x",
          label: "search",
          firstParty: false,
          text: "Ada Lovelace — senior engineer at Example Corp. She is passionate about vegan cooking.",
          fetchedAt: "2026-12-18T12:00:00.000Z",
        },
      ];
      const out = guardEnrichment(
        {
          identity: { match: "strong", note: "" },
          summary: "Ada is a senior engineer. Mail ada@example.com, mobile +43 664 1234567.",
          employerOrProject: "Example Corp",
          companyOffering: "",
          signals: [
            { key: "job_profession", value: "Senior engineer", confidence: "medium", rationale: "", evidence: [{ sourceId: "S1", quote: "senior engineer at Example Corp" }] },
            { key: "vegan", value: "Vegan", confidence: "medium", rationale: "", evidence: [{ sourceId: "S1", quote: "passionate about vegan cooking" }] },
            { key: "bio", value: "Buys organic", confidence: "low", rationale: "", evidence: [{ sourceId: "S1", quote: "shops at the organic market weekly" }] },
            { key: "personal_attitudes", value: "Religious", confidence: "low", rationale: "church volunteer", evidence: [{ sourceId: "S1", quote: "senior engineer at Example Corp" }] },
          ],
          incomeBand: { band: "€80–120k", confidence: "low", basis: "Senior engineer" },
          talkingPoints: ["a", "b", "c", "d"],
          painPoints: [],
        },
        { docs, leadName: "Ada Lovelace", focus: [], provider: "xai", model: "qa" },
      );
      const by = new Map(out.signals.map((s) => [s.key, s]));
      assert.equal(out.meta.identityMatch, "weak", "no first-party source → identity capped");
      assert.equal(by.get("job_profession")!.confidence, "low", "namesake risk caps medium");
      assert.equal(by.get("vegan")!.confidence, "low");
      assert.equal(by.get("bio")!.confidence, "unknown", "unquoted claim dropped");
      assert.equal(by.get("personal_attitudes")!.confidence, "unknown", "special category dropped");
      assert.equal(out.incomeBand.band, "€80–120k");
      assert.equal(out.incomeBand.confidence, "low");
      assert.match(by.get("income_level")!.value, /LOW confidence/);
      assert.ok(out.signals.every((s) => s.confidence !== "unknown" || s.evidence === undefined));
      const ranks = out.signals.map((s) => ({ unknown: 0, low: 1, medium: 2 })[s.confidence]);
      assert.deepEqual(ranks, [...ranks].sort((a, b) => b - a), "signals sorted by confidence");
      assert.equal(out.summary.includes("ada@example.com"), false);
      assert.equal(out.summary.includes("664 1234567"), false);
      assert.match(out.summary, /Identity uncertain/);
      assert.equal(out.talkingPoints.length, 3);
      assert.ok(out.warnings.some((w) => /Dropped 2/.test(w)));

      const noJob = guardEnrichment(
        {
          identity: { match: "strong", note: "" },
          summary: "x",
          employerOrProject: "",
          companyOffering: "",
          signals: [],
          incomeBand: { band: "over €120k", confidence: "low", basis: "vibes" },
          talkingPoints: [],
          painPoints: [],
        },
        { docs, leadName: "Ada Lovelace", focus: ["income_level"], provider: "xai" },
      );
      assert.equal(noJob.incomeBand.band, "unknown", "no role evidence → no band");
      assert.equal(noJob.signals.length, 1);
      assert.equal(noJob.signals[0]!.confidence, "unknown");
    },
  },
  {
    name: "live person path: public sources → Grok enrichment → sorted brief + SSE",
    async run() {
      const xaiBodies: string[] = [];
      const events: FeedEvent[] = [];
      const result = await withEnv(
        { OLOSTEP_API_KEY: "qa-fake-olostep", XAI_API_KEY: "qa-fake-xai" },
        () =>
          withMockFetch(leadRouter({ xai: "ok", xaiBodies }), () =>
            researchLead({
              leadName: "Florian Baraz",
              leadEmail: "florian@tulimoa.com",
              consentGranted: true,
              url: "https://www.linkedin.com/in/florianbaraz",
              onProgress: collect(events),
            }),
          ),
      );
      const brief = result.brief;
      assert.equal(result.provider, "olostep");
      assert.equal(brief.enrichment?.provider, "xai");
      assert.equal(brief.enrichment?.model, "grok-4.7");
      assert.equal(brief.enrichment?.identityMatch, "strong");
      assert.deepEqual(brief.enrichment?.incomeBand, {
        band: "€50–80k",
        confidence: "low",
        basis: "Founder of a small e.U. studio",
      });
      const order = (brief.personSignals ?? []).map((s) => `${s.key}:${s.confidence}`);
      assert.deepEqual(order, [
        "job_profession:medium",
        "sustainability:medium",
        "personal_attitudes:low",
        "income_level:low",
        "vegan:unknown",
        "bio:unknown",
      ]);
      const job = brief.personSignals!.find((s) => s.key === "job_profession")!;
      assert.equal(job.evidence?.[0]?.url, "https://tulimoa.com/about");
      assert.match(brief.summary, /founded Tulimoa/);
      assert.equal(brief.summary.includes("florian@tulimoa.com"), false);
      assert.equal(brief.companyName, "Tulimoa");
      assert.equal(brief.domain, "tulimoa.com");
      assert.deepEqual(brief.productsOrServices, ["AI tools for sales teams"]);
      assert.match(brief.talkingPoints[0]!, /sales tooling/);

      const sourceUrls = brief.sources.map((s) => s.url);
      for (const u of [
        "https://tulimoa.com/",
        "https://tulimoa.com/about",
        "https://tulimoa.com/impressum",
        "https://github.com/fbaraz",
        "https://viennaconf.example/speakers/florian-baraz",
      ]) {
        assert.ok(sourceUrls.includes(u), `missing source ${u}`);
      }
      assert.equal(sourceUrls.includes("https://tulimoa.com/team"), false, "404 page dropped");
      assert.equal(sourceUrls.some((u) => /linkedin/i.test(u)), false);

      assert.equal(xaiBodies.length, 1);
      const sent = JSON.parse(xaiBodies[0]!) as { model: string; text: { format: { type: string; strict: boolean } } };
      assert.equal(sent.model, "grok-4.7");
      assert.equal(sent.text.format.type, "json_schema");
      assert.equal(sent.text.format.strict, true);
      assert.equal(xaiBodies[0]!.includes("660 1234567"), false, "mobiles redacted before the LLM");
      assert.equal(xaiBodies[0]!.includes("qa-fake"), false);

      const steps = events.map((e) => e.step);
      for (const step of ["url_plan", "search_results", "follow_up", "scrape_summary", "enrich_start", "enrich_input", "enrich_result"]) {
        assert.ok(steps.includes(step), `SSE missing step ${step}`);
      }
      assert.ok(steps.indexOf("enrich_start") > steps.indexOf("scrape_summary"));
      assert.ok(events.some((e) => e.type === "url" && e.step === "fetch_skip" && /linkedin/.test(e.url ?? "")));
      assert.ok(events.some((e) => e.type === "signal"));

      const md = briefToMazedMarkdown(brief);
      requireMarkdownContract(brief, md);
      assert.match(md, /Probable income band:\*\* €50–80k \(low confidence/);
      assert.match(md, /identity match: strong/);
      assert.equal(evaluateBriefQaGate(brief, { publicOnlyAcknowledged: true }).canStartMazed, true);
    },
  },
  {
    name: "no XAI key or xAI error → heuristic enrichment, still in the feed",
    async run() {
      for (const mode of ["no-key", "error"] as const) {
        const events: FeedEvent[] = [];
        const env: Record<string, string> = { OLOSTEP_API_KEY: "qa-fake-olostep" };
        if (mode === "error") env.XAI_API_KEY = "qa-fake-xai";
        const result = await withEnv(env, () =>
          withMockFetch(leadRouter({ xai: "error", xaiBodies: [] }), () =>
            researchLead({
              leadName: "Florian Baraz",
              leadEmail: "florian@tulimoa.com",
              consentGranted: true,
              onProgress: collect(events),
            }),
          ),
        );
        const brief = result.brief;
        assert.equal(brief.enrichment?.provider, "heuristic", mode);
        const job = brief.personSignals!.find((s) => s.key === "job_profession")!;
        assert.equal(job.confidence, "medium", mode);
        assert.match(job.value, /founder of Tulimoa/i);
        assert.equal(brief.enrichment?.incomeBand.band, "unknown", "founder income not banded");
        assert.ok(events.some((e) => e.step === "enrich_start"), mode);
        assert.ok(events.some((e) => e.step === "enrich_result"), mode);
        const warn = mode === "error" ? /xAI enrichment failed/ : /XAI_API_KEY not set/;
        assert.ok(result.warnings.some((w) => warn.test(w)), mode);
        requireMarkdownContract(brief, briefToMazedMarkdown(brief));
      }
    },
  },
  {
    name: "mid-call constraint detection blocks vacation pitch language",
    async run() {
      const hits = detectCallConstraints([
        {
          role: "user",
          text: "I can't afford a vacation right now, please don't pitch expensive trips.",
        },
      ]);
      assert.ok(hits.length >= 1);
      assert.ok(hits.some((h) => /vacation|budget|NOT pitch/i.test(h.hardRule)));
      const de = detectCallConstraints([
        { role: "end_user", text: "Ich kann mir keinen Urlaub leisten." },
      ]);
      assert.ok(de.length >= 1);
    },
  },
];

async function main(): Promise<void> {
  const restoreEnv = withoutLiveEnv();
  const restoreFetch = installNetworkFence();
  let failed = 0;

  console.log("BetterSales QA — offline contract only");
  console.log(
    "Skips live Olostep, Apify, and Mazed. Local and private URLs are rejected.",
  );

  try {
    for (const check of checks) {
      try {
        await check.run();
        console.log(`ok   ${check.name}`);
      } catch (err) {
        failed += 1;
        const message = err instanceof Error ? err.message : String(err);
        console.log(`fail ${check.name}`);
        console.log(`     ${process.env.QA_VERBOSE ? message : message.split("\n")[0]}`);
      }
    }
    if (networkCalls !== 0) {
      failed += 1;
      console.log(`fail network fence (${networkCalls} fetch call(s))`);
    } else {
      console.log("ok   no network calls");
    }
  } finally {
    restoreFetch();
    restoreEnv();
  }

  console.log(failed === 0 ? `\n${checks.length} checks passed` : `\n${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
