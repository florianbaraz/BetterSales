import { z } from "zod";

export const SourceSchema = z.object({
  url: z.string().url(),
  fetchedAt: z.string(),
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
  researchProvider: z.enum(["olostep", "apify", "fixture", "manual"]).optional(),
  /** Call language for disclosure / agent greeting preference. */
  language: z.enum(["de", "en"]).optional(),
  /** Seller-supplied notes (not scraped) — marked in Mazed markdown. */
  sellerNotes: z.string().optional(),
});

export type Source = z.infer<typeof SourceSchema>;
export type ProspectBrief = z.infer<typeof ProspectBriefSchema>;

export type OfferParams = {
  offer: string;
  icp: string;
};

export type ResearchResult = {
  brief: ProspectBrief;
  provider: "olostep" | "apify" | "fixture";
  warnings: string[];
  rawPreview?: string;
};
