/**
 * Post-scrape enrichment: turn per-source public text into sorted,
 * confidence-labeled person signals, a probable income band and a summary.
 *
 * Prefers Grok via the xAI Responses API (XAI_API_KEY) with a strict JSON
 * schema; falls back to a keyword heuristic. Either way the output passes
 * through `guardEnrichment`, which enforces in code what the prompt asks for:
 * every claim needs a verbatim quote found in a scraped source, `medium` needs
 * a first-party source, namesake risk caps at `low`, income is a band (low; medium
 * only for a first-party top role with strong identity) and only exists when a role is evidenced.
 */
import { z } from "zod";
import { sanitizeContactHints } from "../compliance/index.js";
import {
  INCOME_BANDS,
  type Enrichment,
  type IncomeBand,
  type PersonSignal,
  type ResearchFocusKey,
} from "../types.js";
import {
  classifyEmailDomain,
  emailDomain,
  nameParts,
  type ScrapedDoc,
} from "./lead-sources.js";
import {
  emitProgress,
  focusLabel,
  type ResearchProgressSink,
} from "./progress.js";

export const ALL_FOCUS: ResearchFocusKey[] = [
  "job_profession",
  "personal_attitudes",
  "vegan",
  "bio",
  "sustainability",
  "income_level",
];
const NON_INCOME = ALL_FOCUS.filter((k) => k !== "income_level");

type Identity = Enrichment["identityMatch"];
const IDENTITY_RANK: Record<Identity, number> = { none: 0, weak: 1, likely: 2, strong: 3 };
const CONFIDENCE_RANK: Record<PersonSignal["confidence"], number> = { unknown: 0, low: 1, medium: 2 };

const RawEvidenceSchema = z.object({ sourceId: z.string(), quote: z.string() });
const RawSignalSchema = z.object({
  key: z.string(),
  value: z.string(),
  confidence: z.string(),
  rationale: z.string().default(""),
  evidence: z.array(RawEvidenceSchema).default([]),
});
export const RawEnrichmentSchema = z.object({
  identity: z.object({ match: z.string(), note: z.string().default("") }),
  summary: z.string(),
  employerOrProject: z.string().default(""),
  companyOffering: z.string().default(""),
  signals: z.array(RawSignalSchema).default([]),
  incomeBand: z.object({
    band: z.string(),
    confidence: z.string(),
    basis: z.string().default(""),
  }),
  talkingPoints: z.array(z.string()).default([]),
  painPoints: z.array(z.string()).default([]),
});
export type RawEnrichment = z.infer<typeof RawEnrichmentSchema>;

export type PersonEnrichment = {
  summary: string;
  employerOrProject?: string;
  companyOffering?: string;
  /** Sorted: highest confidence first, unknowns last. */
  signals: PersonSignal[];
  incomeBand: IncomeBand;
  talkingPoints: string[];
  painPoints: string[];
  meta: Enrichment;
  warnings: string[];
};

// ---------------------------------------------------------------- guardrails

function matchNorm(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}€]+/gu, " ")
    .trim();
}

/** True when the quote appears in the source (verbatim or ≥80% of its words). */
export function quoteSupported(quote: string, sourceText: string): boolean {
  const q = matchNorm(quote);
  if (q.length < 8) return false;
  const d = matchNorm(sourceText);
  if (d.includes(q)) return true;
  const tokens = q.split(" ").filter((t) => t.length >= 3);
  if (tokens.length < 4) return false;
  const docTokens = new Set(d.split(" "));
  return tokens.filter((t) => docTokens.has(t)).length / tokens.length >= 0.8;
}

/** Identity evidence from the sources alone (independent of the model). */
export function sourceIdentity(docs: ScrapedDoc[], leadName: string): Identity {
  const { full, surname } = nameParts(leadName);
  const fullN = matchNorm(full);
  const surnameN = matchNorm(surname);
  const firstParty = docs.filter((d) => d.firstParty);
  if (fullN && firstParty.some((d) => matchNorm(d.text).includes(fullN))) return "strong";
  if (surnameN.length >= 3 && firstParty.some((d) => matchNorm(d.text).includes(surnameN))) {
    return "likely";
  }
  if (fullN && docs.some((d) => matchNorm(d.text).includes(fullN))) return "weak";
  return "none";
}

function asIdentity(v: string): Identity {
  return (["strong", "likely", "weak", "none"] as const).includes(v as Identity)
    ? (v as Identity)
    : "weak";
}

const SPECIAL_CATEGORY =
  /\b(relig\w*|church|kirche|muslim|islam\w*|jewish|jüdisch|christ\w*|catholic|katholisch|politi\w*|partei|gay|lesbian|queer|sexual\w*|disease|illness|krank\w*|pregnan\w*|schwanger\w*|ethnic\w*|race|gewerkschaft|union member\w*)\b/i;

const UNKNOWN_VALUE = /^\s*(unknown|n\/?a|none|unbekannt|not stated|no evidence)/i;

function unknownSignal(key: ResearchFocusKey, rationale: string): PersonSignal {
  return {
    key,
    label: focusLabel(key),
    value: "unknown — no explicit public statement found",
    confidence: "unknown",
    rationale,
  };
}

function guardSignal(
  key: ResearchFocusKey,
  raw: RawEnrichment["signals"][number] | undefined,
  byId: Map<string, ScrapedDoc>,
  identity: Identity,
): { signal: PersonSignal; dropped: boolean } {
  if (!raw || raw.confidence === "unknown" || UNKNOWN_VALUE.test(raw.value)) {
    return {
      signal: unknownSignal(key, raw?.rationale?.trim() || "No clear public evidence"),
      dropped: false,
    };
  }
  if (SPECIAL_CATEGORY.test(`${raw.value} ${raw.rationale}`)) {
    return {
      signal: unknownSignal(key, "Special-category data (GDPR Art. 9) is not processed"),
      dropped: true,
    };
  }
  const evidence = raw.evidence
    .map((e) => ({ doc: byId.get(e.sourceId.trim()), quote: e.quote.trim() }))
    .filter(
      (e): e is { doc: ScrapedDoc; quote: string } =>
        Boolean(e.doc) && quoteSupported(e.quote, e.doc!.text),
    );
  if (!evidence.length) {
    return {
      signal: unknownSignal(key, "Claim dropped — no verifiable quote in the scraped public sources"),
      dropped: true,
    };
  }
  let confidence: PersonSignal["confidence"] = raw.confidence === "medium" ? "medium" : "low";
  const notes: string[] = [];
  if (confidence === "medium" && !evidence.some((e) => e.doc.firstParty)) {
    confidence = "low";
    notes.push("capped at low: no first-party source");
  }
  if (confidence === "medium" && IDENTITY_RANK[identity] < IDENTITY_RANK.likely) {
    confidence = "low";
    notes.push("capped at low: namesake risk");
  }
  return {
    signal: {
      key,
      label: focusLabel(key),
      value: raw.value.trim().slice(0, 300),
      confidence,
      rationale: [raw.rationale.trim(), ...notes].filter(Boolean).join(" · ").slice(0, 400),
      evidence: evidence.slice(0, 3).map((e) => ({ url: e.doc.url, quote: e.quote.slice(0, 240) })),
    },
    dropped: false,
  };
}

function cleanText(s: string, max: number): string {
  const { text } = sanitizeContactHints({ text: s });
  return text.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]").trim().slice(0, max);
}

/** Sort: medium → low → unknown, ties in canonical focus order. */
export function sortSignals(signals: PersonSignal[]): PersonSignal[] {
  return [...signals].sort(
    (a, b) =>
      CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] ||
      ALL_FOCUS.indexOf(a.key) - ALL_FOCUS.indexOf(b.key),
  );
}

export function incomeSignal(band: IncomeBand, evidence?: PersonSignal["evidence"]): PersonSignal {
  if (band.band === "unknown") {
    return {
      key: "income_level",
      label: focusLabel("income_level"),
      value: "unknown — never invent income; no role/seniority evidence for a band",
      confidence: "unknown",
      rationale: `${band.basis} · EU/AT: income stays unknown without evidence`,
    };
  }
  return {
    key: "income_level",
    label: focusLabel("income_level"),
    value: `Probable band ${band.band} gross/yr (${band.confidence === "medium" ? "MEDIUM" : "LOW"} confidence — estimate from public role/seniority, not verified)`,
    confidence: band.confidence === "medium" ? "medium" : "low",
    rationale: `${band.basis} · EU/AT: band estimate only, never a verified figure`,
    evidence,
  };
}

export function guardEnrichment(
  raw: RawEnrichment,
  ctx: {
    docs: ScrapedDoc[];
    leadName: string;
    focus: ResearchFocusKey[];
    provider: Enrichment["provider"];
    model?: string;
  },
): PersonEnrichment {
  const warnings: string[] = [];
  const byId = new Map(ctx.docs.map((d) => [d.id, d]));
  const modelIdentity = asIdentity(raw.identity.match);
  const fromSources = sourceIdentity(ctx.docs, ctx.leadName);
  const identity =
    IDENTITY_RANK[modelIdentity] <= IDENTITY_RANK[fromSources] ? modelIdentity : fromSources;
  const wanted = new Set(ctx.focus.length ? ctx.focus : ALL_FOCUS);

  let dropped = 0;
  const guarded = new Map<ResearchFocusKey, PersonSignal>();
  for (const key of NON_INCOME) {
    const r = raw.signals.find((s) => s.key === key);
    const { signal, dropped: d } = guardSignal(key, r, byId, identity);
    if (d) dropped += 1;
    guarded.set(key, signal);
  }
  if (dropped) {
    warnings.push(`Dropped ${dropped} enrichment claim(s) without verifiable public evidence`);
  }

  const job = guarded.get("job_profession")!;
  const rawBand = (INCOME_BANDS as readonly string[]).includes(raw.incomeBand.band)
    ? (raw.incomeBand.band as IncomeBand["band"])
    : "unknown";
  let incomeBand: IncomeBand;
  if (rawBand === "unknown") {
    incomeBand = {
      band: "unknown",
      confidence: "unknown",
      basis: raw.incomeBand.basis.trim() || "No role/seniority evidence",
    };
  } else if (job.confidence === "unknown" || identity === "none") {
    incomeBand = {
      band: "unknown",
      confidence: "unknown",
      basis: "Band dropped — no verified public role to base it on",
    };
  } else {
    const medium =
      raw.incomeBand.confidence === "medium" &&
      job.confidence === "medium" &&
      identity === "strong" &&
      rawBand === "over €120k";
    incomeBand = {
      band: rawBand,
      confidence: medium ? "medium" : "low",
      basis: cleanText(raw.incomeBand.basis || `Estimated from role: ${job.value}`, 300),
    };
  }

  const signals: PersonSignal[] = [];
  for (const key of NON_INCOME) {
    if (wanted.has(key)) signals.push(guarded.get(key)!);
  }
  if (wanted.has("income_level")) signals.push(incomeSignal(incomeBand, job.evidence));

  let summary = cleanText(raw.summary, 1100);
  if (IDENTITY_RANK[identity] < IDENTITY_RANK.likely) {
    summary = `Identity uncertain (${identity}) — sources may describe a namesake. ${summary}`;
  }

  return {
    summary,
    employerOrProject: cleanText(raw.employerOrProject, 160) || undefined,
    companyOffering: cleanText(raw.companyOffering, 240) || undefined,
    signals: sortSignals(signals),
    incomeBand,
    talkingPoints: raw.talkingPoints.map((t) => cleanText(t, 240)).filter(Boolean).slice(0, 3),
    painPoints: raw.painPoints.map((t) => cleanText(t, 240)).filter(Boolean).slice(0, 3),
    meta: {
      provider: ctx.provider,
      model: ctx.model,
      identityMatch: identity,
      identityNote: cleanText(raw.identity.note, 300) || undefined,
      incomeBand,
      sourcesConsidered: ctx.docs.length,
      generatedAt: new Date().toISOString(),
    },
    warnings,
  };
}

// ----------------------------------------------------------------- heuristic

const JOB =
  /\b(ceo|cto|coo|cfo|co-?founder|founder|gründer(in)?|geschäftsführer(in)?|managing director|inhaber(in)?|owner|head of [a-z]+|director|vp|engineer|developer|entwickler(in)?|designer|consultant|berater(in)?|manager(in)?|professor(in)?|researcher|phd|student(in)?|lecturer|sales|vertrieb)\b/i;
const ATTITUDE =
  /\b(passionate|passion|believe|mission|love|care about|leidenschaft\w*|überzeugt|wichtig ist mir|values)\b/i;
const VEGAN = /\b(vegan\w*|plant[- ]based|vegetari\w*|pflanzlich\w*)\b/i;
const BIO = /\b(organic|ökologisch\w*|oekologisch\w*|demeter|bio-[a-zäöü]+|bioladen|biologisch\w*)\b/i;
const SUSTAIN =
  /\b(sustainab\w*|nachhaltig\w*|climate|klima\w*|esg|co2|circular|kreislauf\w*|carbon)\b/i;

function sentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.replace(/^[-*#>\s]+/, "").trim())
    .filter((s) => s.length >= 12 && s.length <= 320);
}

const TOP_ROLE = /\b(ceo|founder|co-?founder|gründer|geschäftsführer|inhaber|owner|chairman|president)\b/i;
const NEWS_OR_REFERENCE = /wikipedia\.org|news|forbes|bloomberg|reuters|handelsblatt|faz\.net|spiegel|derstandard|orf\.at|cnbc|ft\.com|wsj\.com|nytimes/i;

/** Public prominence from search docs: knowledge panel or several reference/news hits naming the lead. */
function publicProminence(docs: ScrapedDoc[], leadName: string): { prominent: boolean; note: string } {
  const full = matchNorm(nameParts(leadName).full);
  const search = docs.filter((d) => d.kind === "web_search");
  const panel = search.some((d) => /^Knowledge panel: /m.test(d.text) && matchNorm(d.text).includes(full));
  const refHits = search
    .flatMap((d) => d.text.split("\n").filter((l) => /^\d+\. /.test(l)))
    .filter((l) => matchNorm(l).includes(full) && NEWS_OR_REFERENCE.test(l)).length;
  const prominent = Boolean(full) && (panel || refHits >= 2);
  return {
    prominent,
    note: panel ? "knowledge panel in public search" : `${refHits} news/reference search hit(s) naming the lead`,
  };
}

function heuristicBand(
  job: string,
  prominence: { prominent: boolean; note: string },
): { band: IncomeBand["band"]; basis: string } {
  if (/\b(student(in)?|phd)\b/i.test(job)) {
    return { band: "under €30k", basis: "Student / PhD role on public page" };
  }
  if (TOP_ROLE.test(job)) {
    return prominence.prominent
      ? { band: "over €120k", basis: `Publicly evidenced founder/CEO of a widely covered company (${prominence.note})` }
      : { band: "unknown", basis: "Founder/owner of a small or unknown company — income varies too widely to band" };
  }
  if (/\b(head of|director|vp|cto|cfo|coo|senior|principal|lead|professor)\b/i.test(job)) {
    return { band: "€80–120k", basis: "Senior/leadership role (AT market heuristic)" };
  }
  if (JOB.test(job)) {
    return { band: "€50–80k", basis: "Professional role (AT market heuristic)" };
  }
  return { band: "unknown", basis: "No role evidence" };
}

/** Keyword pass over the same sources; output goes through the same guard. */
export function heuristicEnrichment(
  docs: ScrapedDoc[],
  leadName: string,
  leadEmail: string,
  fallbackReason = "XAI_API_KEY not set",
): RawEnrichment {
  const { surname } = nameParts(leadName);
  const aboutPerson = (d: ScrapedDoc, s: string) =>
    d.kind === "github" ||
    d.label.startsWith("Personal site") ||
    (surname.length >= 3 && matchNorm(s).includes(matchNorm(surname)));

  const find = (re: RegExp, personOnly: boolean) => {
    for (const d of docs) {
      if (d.kind === "web_search") continue;
      for (const s of sentences(d.text)) {
        if (!re.test(s)) continue;
        if (personOnly && !aboutPerson(d, s)) continue;
        if (!personOnly && !d.firstParty && !aboutPerson(d, s)) continue;
        return { doc: d, sentence: s };
      }
    }
    return null;
  };

  const signals: RawEnrichment["signals"] = [];
  const push = (
    key: ResearchFocusKey,
    hit: ReturnType<typeof find>,
    rationale: string,
    medium = false,
  ) => {
    if (!hit) return;
    signals.push({
      key,
      value: hit.sentence.slice(0, 200),
      confidence: medium && hit.doc.firstParty ? "medium" : "low",
      rationale,
      evidence: [{ sourceId: hit.doc.id, quote: hit.sentence.slice(0, 240) }],
    });
  };

  const job = find(JOB, true);
  push("job_profession", job, "Keyword match for a role next to the lead's name", true);
  push("personal_attitudes", find(ATTITUDE, true), "Keyword match in the lead's own words — tone only");
  push("vegan", find(VEGAN, false), "Diet keyword on a lead-related public page");
  push("bio", find(BIO, false), "Organic keyword on a lead-related public page");
  push("sustainability", find(SUSTAIN, false), "Sustainability keyword on a lead-related public page");

  const prominence = publicProminence(docs, leadName);
  const band = job
    ? heuristicBand(job.sentence, prominence)
    : { band: "unknown" as const, basis: "No role evidence" };
  const role = job?.sentence.match(JOB)?.[0];
  const github = docs.find((d) => d.kind === "github");
  const company = github?.text.match(/^Company: (.+)$/m)?.[1]?.trim();
  const domain = emailDomain(leadEmail);
  const brand =
    domain && classifyEmailDomain(domain, leadName) === "company"
      ? domain.split(".").slice(-2)[0]
      : undefined;
  const firstParty = docs.filter((d) => d.firstParty).length;

  return {
    identity: { match: sourceIdentity(docs, leadName), note: "Computed from sources (heuristic mode)" },
    summary: [
      role
        ? `${leadName} — ${role.toUpperCase().length <= 4 ? role.toUpperCase() : role}${company || brand ? ` (${company || brand})` : ""}, per ${job!.doc.firstParty ? "a first-party" : "a third-party"} public source.`
        : `${leadName}: no explicit public role found.`,
      prominence.prominent ? `Widely covered in public search (${prominence.note}).` : "",
      `${docs.length} public source(s) reviewed (${firstParty} first-party).`,
      `Keyword heuristic brief — Grok pass unavailable (${fallbackReason}). Treat every signal as a hypothesis.`,
    ].filter(Boolean).join(" "),
    employerOrProject: company || brand || "",
    companyOffering: "",
    signals,
    incomeBand: {
      band: band.band,
      confidence:
        band.band === "unknown"
          ? "unknown"
          : band.band === "over €120k" && job?.doc.firstParty
            ? "medium"
            : "low",
      basis: band.basis,
    },
    talkingPoints: job ? [`Open with their public role: ${job.sentence.slice(0, 140)}`] : [],
    painPoints: [],
  };
}

// ---------------------------------------------------------------------- xAI

export function xaiConfig() {
  const timeout = Number(process.env.XAI_TIMEOUT_MS);
  return {
    apiKey: (process.env.XAI_API_KEY || process.env.GROK_API_KEY || "").trim(),
    baseUrl: (process.env.XAI_BASE_URL || "https://api.grok.com/v1").replace(/\/$/, ""),
    model: (process.env.XAI_MODEL || "grok-4.7").trim(),
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 45_000,
    /** Reasoning models (grok-4.x) are slow on default effort; "none" omits the parameter. */
    reasoningEffort: (process.env.XAI_REASONING_EFFORT || "low").trim().toLowerCase(),
  };
}

export function hasXaiKey(): boolean {
  return Boolean(xaiConfig().apiKey);
}

function llmJsonSchema() {
  const evidence = {
    type: "array",
    maxItems: 3,
    items: {
      type: "object",
      additionalProperties: false,
      required: ["sourceId", "quote"],
      properties: {
        sourceId: { type: "string", description: "Source id like S1" },
        quote: { type: "string", maxLength: 240, description: "Verbatim text copied from that source" },
      },
    },
  };
  return {
    type: "object",
    additionalProperties: false,
    required: [
      "identity",
      "summary",
      "employerOrProject",
      "companyOffering",
      "signals",
      "incomeBand",
      "talkingPoints",
      "painPoints",
    ],
    properties: {
      identity: {
        type: "object",
        additionalProperties: false,
        required: ["match", "note"],
        properties: {
          match: { type: "string", enum: ["strong", "likely", "weak", "none"] },
          note: { type: "string" },
        },
      },
      summary: { type: "string" },
      employerOrProject: { type: "string" },
      companyOffering: { type: "string" },
      signals: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["key", "value", "confidence", "rationale", "evidence"],
          properties: {
            key: { type: "string", enum: NON_INCOME },
            value: { type: "string" },
            confidence: { type: "string", enum: ["unknown", "low", "medium"] },
            rationale: { type: "string" },
            evidence,
          },
        },
      },
      incomeBand: {
        type: "object",
        additionalProperties: false,
        required: ["band", "confidence", "basis"],
        properties: {
          band: { type: "string", enum: [...INCOME_BANDS] },
          confidence: { type: "string", enum: ["unknown", "low", "medium"] },
          basis: { type: "string" },
        },
      },
      talkingPoints: { type: "array", maxItems: 3, items: { type: "string" } },
      painPoints: { type: "array", maxItems: 3, items: { type: "string" } },
    },
  };
}

const SYSTEM_PROMPT = `You prepare a respectful B2B sales-call brief about ONE consented lead (EU/Austria).
You receive public web text in SOURCES. Extract only what those sources support.

Rules:
- Use ONLY the SOURCES. No outside knowledge about the person. Never guess.
- Every signal that is not "unknown" must cite evidence: sourceId (e.g. "S2") and a short quote copied VERBATIM from that source.
- Search results and exact-name profiles may describe a DIFFERENT person with the same name. identity.match: strong = a first-party source (firstParty=yes) names the lead; likely = consistent employer/domain across sources; weak = only the name matches; none = no source mentions the lead.
- Confidence: "medium" only when a first-party source states it explicitly about the lead; "low" for inferences or namesake risk; "unknown" when there is no evidence. Never higher than medium.
- vegan / bio (organic) / sustainability: only when the lead, or their own company/project, explicitly expresses it. A company selling organic products is low-confidence evidence of interest. Generic marketing copy of a large employer is not evidence.
- personal_attitudes: values or working style the lead expresses in their own words (bio, about text, talks). Tone only, no psychology.
- incomeBand: probable annual gross income band in EUR, based ONLY on evidenced role, seniority and company type. Never an exact figure. "unknown" (band and confidence) only when the role is not evidenced.
  Founders/CEOs: do NOT default to unknown. If the sources show the lead founded/leads a large or widely covered company (knowledge panel, Wikipedia/news coverage, investor-relations page), use "over €120k" — confidence "medium" when a first-party source confirms the role, else "low". Small/unknown startups: "low" with your best band, or "unknown" if nothing indicates company size.
- Do not infer or mention health, religion, political opinions, sexual orientation, ethnicity, trade-union membership or family details. Do not output private emails, phone numbers or home addresses.
- summary: 2–4 sentences YOU write (synthesize — never paste raw bios, headings or search snippets) on who the lead is professionally, their company and what matters for the sales conversation; state uncertainty plainly.
- talkingPoints (max 3): concrete, grounded in the evidenced signals, for selling the SELLER OFFER without overpromising. painPoints (max 3): plausible needs given their role.
- English output.`;

function buildUserPrompt(input: {
  leadName: string;
  leadEmail: string;
  focus: ResearchFocusKey[];
  offer: string;
  docs: ScrapedDoc[];
}): string {
  const domain = emailDomain(input.leadEmail) ?? "unknown";
  const kind = domain === "unknown" ? "unknown" : classifyEmailDomain(domain, input.leadName);
  const per = Math.min(5000, Math.floor(32_000 / Math.max(1, input.docs.length)));
  const blocks = input.docs.map((d) => {
    const text = sanitizeContactHints({ text: d.text }).text.slice(0, per);
    return `[${d.id}] kind=${d.kind} firstParty=${d.firstParty ? "yes" : "no"} url=${d.url}\nlabel: ${d.label}\n---\n${text}`;
  });
  return [
    `LEAD: ${input.leadName}`,
    `EMAIL DOMAIN: ${domain} (${kind})`,
    `SELLER OFFER: ${input.offer}`,
    `FOCUS: ${(input.focus.length ? input.focus : ALL_FOCUS).join(", ")}`,
    "",
    `SOURCES (${input.docs.length}):`,
    blocks.join("\n\n"),
  ].join("\n");
}

/** Pull JSON/text from a Responses (or chat-completions) payload. */
export function responseText(data: unknown): string {
  const d = data as {
    output_text?: string;
    output?: Array<{
      type?: string;
      content?: string | Array<{ type?: string; text?: string }>;
    }>;
    choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
  };
  if (typeof d.output_text === "string" && d.output_text.trim()) return d.output_text;
  for (const item of d.output ?? []) {
    if (item.type && item.type !== "message") continue;
    const content = item.content;
    if (typeof content === "string" && content.trim()) return content;
    if (Array.isArray(content)) {
      const part = content.find(
        (c) =>
          (c.type === "output_text" || c.type === "text" || !c.type) &&
          typeof c.text === "string" &&
          c.text,
      );
      if (part?.text) return part.text;
    }
  }
  const chat = d.choices?.[0]?.message?.content;
  if (typeof chat === "string" && chat.trim()) return chat;
  if (Array.isArray(chat)) {
    const part = chat.find((c) => typeof c.text === "string" && c.text);
    if (part?.text) return part.text;
  }
  throw new Error("xAI response had no output text");
}

async function callXai(
  userPrompt: string,
  timeoutMs: number,
  withReasoning = true,
): Promise<RawEnrichment> {
  const cfg = xaiConfig();
  const effort = withReasoning && cfg.reasoningEffort !== "none" ? cfg.reasoningEffort : null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.baseUrl}/responses`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model: cfg.model,
        store: false,
        // Responses API: system prompt via instructions (not a system input item).
        instructions: SYSTEM_PROMPT,
        ...(effort ? { reasoning: { effort } } : {}),
        input: [{ role: "user", content: userPrompt }],
        text: {
          format: {
            type: "json_schema",
            name: "person_enrichment",
            schema: llmJsonSchema(),
            strict: true,
          },
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      if (effort && res.status === 400 && /reasoning|effort/i.test(body)) {
        clearTimeout(timer);
        return callXai(userPrompt, timeoutMs, false);
      }
      throw new Error(`xAI HTTP ${res.status}: ${body.slice(0, 300)}`);
    }
    const text = responseText(await res.json());
    return RawEnrichmentSchema.parse(JSON.parse(text));
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`xAI timed out after ${Math.round(timeoutMs / 1000)}s (model ${cfg.model})`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// --------------------------------------------------------------------- entry

export async function enrichPerson(input: {
  leadName: string;
  leadEmail: string;
  focus: ResearchFocusKey[];
  offer: string;
  docs: ScrapedDoc[];
  onProgress?: ResearchProgressSink;
  /** Absolute epoch ms the whole request must finish by (serverless maxDuration). */
  deadlineAt?: number;
}): Promise<PersonEnrichment> {
  const { onProgress, docs } = input;
  const cfg = xaiConfig();
  const useLlm = Boolean(cfg.apiKey);
  const chars = docs.reduce((n, d) => n + d.text.length, 0);
  const ctx = { docs, leadName: input.leadName, focus: input.focus };

  emitProgress(onProgress, {
    type: "status",
    step: "enrich_start",
    message: useLlm
      ? `LLM enrichment · Grok (${cfg.model}) reading ${docs.length} public source(s)`
      : `Enrichment · keyword heuristic over ${docs.length} public source(s) (XAI_API_KEY not set)`,
  });
  emitProgress(onProgress, {
    type: "extract",
    step: "enrich_input",
    message: "Extracting job, attitudes, vegan/bio/sustainability and a probable income band",
    fields: {
      provider: useLlm ? "xai" : "heuristic",
      model: useLlm ? cfg.model : null,
      sources: docs.length,
      firstParty: docs.filter((d) => d.firstParty).length,
      chars,
    },
  });

  let result: PersonEnrichment;
  const fallbackWarnings: string[] = [];
  if (useLlm) {
    const startedAt = Date.now();
    const heartbeat = setInterval(() => {
      emitProgress(onProgress, {
        type: "status",
        step: "enrich_wait",
        message: `Grok still reading sources (${Math.round((Date.now() - startedAt) / 1000)}s)`,
      });
    }, 5000);
    const timeoutMs = input.deadlineAt
      ? Math.max(5_000, Math.min(cfg.timeoutMs, input.deadlineAt - Date.now() - 2_500))
      : cfg.timeoutMs;
    try {
      const raw = await callXai(buildUserPrompt(input), timeoutMs);
      result = guardEnrichment(raw, { ...ctx, provider: "xai", model: cfg.model });
      emitProgress(onProgress, {
        type: "status",
        step: "enrich_llm_ok",
        message: `Grok (${cfg.model}) answered in ${Math.round((Date.now() - startedAt) / 1000)}s`,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const msg = `xAI enrichment failed (${reason}) — using keyword heuristic`;
      console.warn("[enrich] xAI fallback", {
        reason,
        model: cfg.model,
        baseUrl: cfg.baseUrl,
        timeoutMs,
        elapsedMs: Date.now() - startedAt,
      });
      fallbackWarnings.push(msg);
      emitProgress(onProgress, { type: "warning", message: msg });
      result = guardEnrichment(heuristicEnrichment(docs, input.leadName, input.leadEmail, reason), {
        ...ctx,
        provider: "heuristic",
      });
      result.meta.fallbackReason = reason.slice(0, 300);
    } finally {
      clearInterval(heartbeat);
    }
  } else {
    const msg = "XAI_API_KEY not set — person signals come from a keyword heuristic, not the Grok pass";
    fallbackWarnings.push(msg);
    emitProgress(onProgress, { type: "warning", message: msg });
    result = guardEnrichment(heuristicEnrichment(docs, input.leadName, input.leadEmail), {
      ...ctx,
      provider: "heuristic",
    });
    result.meta.fallbackReason = "XAI_API_KEY not set";
  }
  result.warnings.unshift(...fallbackWarnings);
  for (const w of result.warnings.slice(fallbackWarnings.length)) {
    emitProgress(onProgress, { type: "warning", message: w });
  }

  emitProgress(onProgress, {
    type: "extract",
    step: "enrich_result",
    message: `Enrichment done via ${result.meta.provider}${result.meta.model ? ` (${result.meta.model})` : ""}`,
    fields: {
      identityMatch: result.meta.identityMatch,
      incomeBand: `${result.incomeBand.band} (${result.incomeBand.confidence})`,
      knownSignals: result.signals.filter((s) => s.confidence !== "unknown").length,
      employer: result.employerOrProject ?? null,
    },
  });
  for (const s of result.signals) {
    emitProgress(onProgress, { type: "signal", signal: s });
  }
  return result;
}
