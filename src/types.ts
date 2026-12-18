import { z } from "zod";

export const SourceSchema = z.object({
  url: z.string().url(),
  fetchedAt: z.string(),
});

/** Inferred person/lead signals — never invent high-confidence income. */
export const SignalConfidenceSchema = z.enum([
  "unknown",
  "low",
  "medium",
]);

export const PersonSignalSchema = z.object({
  key: z.enum([
    "income_level",
    "job_profession",
    "personal_attitudes",
    "vegan",
    "bio",
    "sustainability",
  ]),
  label: z.string(),
  value: z.string(),
  confidence: SignalConfidenceSchema,
  rationale: z.string().optional(),
  /** Verbatim public quotes backing the signal (checked against scraped text). */
  evidence: z
    .array(z.object({ url: z.string(), quote: z.string() }))
    .optional(),
});

/** Annual gross income bands (EUR). Estimates only — never a verified figure. */
export const INCOME_BANDS = [
  "unknown",
  "under €30k",
  "€30–50k",
  "€50–80k",
  "€80–120k",
  "over €120k",
] as const;

export const IncomeBandSchema = z.object({
  band: z.enum(INCOME_BANDS),
  /** Inference from role/seniority; medium only for a first-party-evidenced top role + strong identity. */
  confidence: z.enum(["unknown", "low", "medium"]),
  basis: z.string(),
});

export const EnrichmentSchema = z.object({
  provider: z.enum(["xai", "heuristic", "fixture"]),
  model: z.string().optional(),
  /** How sure we are that the scraped sources describe this lead (not a namesake). */
  identityMatch: z.enum(["strong", "likely", "weak", "none"]),
  identityNote: z.string().optional(),
  incomeBand: IncomeBandSchema,
  /** Why the Grok pass was not used (timeout, HTTP error, no key) — heuristic runs only. */
  fallbackReason: z.string().optional(),
  sourcesConsidered: z.number().int().nonnegative(),
  generatedAt: z.string(),
});

export const ConsentRecordSchema = z.object({
  granted: z.boolean(),
  recordedAt: z.string(),
  purpose:
    z.string().default(
      "Demo research + Mazed video call; public sources only (EU/AT)",
    ),
  leadName: z.string().optional(),
  leadEmail: z.string().optional(),
});

export const ProspectBriefSchema = z.object({
  companyName: z.string(),
  domain: z.string(),
  sources: z.array(SourceSchema),
  summary: z.string(),
  productsOrServices: z.array(z.string()),
  likelyPainPoints: z.array(z.string()),
  talkingPoints: z.array(z.string()).max(3),
  suggestedOffer: z.string(),
  complianceNotes: z.array(z.string()),
  /** ICP used when generating the brief (demo default: sales-call businesses). */
  icp: z.string().optional(),
  researchProvider: z
    .enum(["olostep", "apify", "github", "fixture", "manual"])
    .optional(),
  /** Call language for disclosure / agent greeting preference. */
  language: z.enum(["de", "en"]).optional(),
  /** What the Mazed Sales agent sells in this call (intake-supplied, not scraped). */
  productSold: z.string().optional(),
  /** Seller-supplied notes (not scraped) — marked in Mazed markdown. */
  sellerNotes: z.string().optional(),
  /** company = URL research; person = lead name/email research. */
  researchMode: z.enum(["company", "person"]).optional(),
  leadName: z.string().optional(),
  leadEmail: z.string().optional(),
  /** Explicit consent for using lead data in research + call. */
  consent: ConsentRecordSchema.optional(),
  /** Inferred person signals (always confidence-labeled). */
  personSignals: z.array(PersonSignalSchema).optional(),
  /** Post-scrape enrichment metadata (LLM or heuristic) incl. income band. */
  enrichment: EnrichmentSchema.optional(),
});

export type Source = z.infer<typeof SourceSchema>;
export type IncomeBand = z.infer<typeof IncomeBandSchema>;
export type Enrichment = z.infer<typeof EnrichmentSchema>;
export type ProspectBrief = z.infer<typeof ProspectBriefSchema>;
export type PersonSignal = z.infer<typeof PersonSignalSchema>;
export type SignalConfidence = z.infer<typeof SignalConfidenceSchema>;
export type ConsentRecord = z.infer<typeof ConsentRecordSchema>;

export type OfferParams = {
  offer: string;
  icp: string;
};

export type ResearchFocusKey = PersonSignal["key"];

export type ResearchResult = {
  brief: ProspectBrief;
  provider: "olostep" | "apify" | "github" | "fixture";
  warnings: string[];
  rawPreview?: string;
};

export const RESEARCH_FOCUS_OPTIONS: Array<{
  key: ResearchFocusKey;
  label: string;
}> = [
  { key: "income_level", label: "Income level (low-confidence only)" },
  { key: "job_profession", label: "Job / profession" },
  { key: "personal_attitudes", label: "Personal attitudes" },
  { key: "vegan", label: "Vegan / diet signals" },
  { key: "bio", label: "Bio / organic interest" },
  { key: "sustainability", label: "Sustainability" },
];
