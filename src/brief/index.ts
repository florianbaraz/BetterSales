import type { OfferParams, ProspectBrief, Source } from "../types.js";
import { ProspectBriefSchema } from "../types.js";
import {
  defaultComplianceNotes,
  sanitizeContactHints,
} from "../compliance/index.js";

export type RawCompanyFacts = {
  companyName?: string;
  tagline?: string;
  productsOrServices?: string[];
  likelyPainPoints?: string[];
  talkingPoints?: string[];
  ctaOrOffers?: string[];
  impressumHints?: string;
  publicContacts?: {
    genericEmails?: string[];
    phones?: string[];
    address?: string;
  };
  summary?: string;
  markdownSnippet?: string;
};

function domainFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function takeTalkingPoints(
  facts: RawCompanyFacts,
  offer: string,
): string[] {
  const fromFacts = (facts.talkingPoints ?? []).filter(Boolean).slice(0, 3);
  if (fromFacts.length >= 3) return fromFacts;
  const products = facts.productsOrServices ?? [];
  const pains = facts.likelyPainPoints ?? [];
  const filled = [...fromFacts];
  if (filled.length < 3 && products[0]) {
    filled.push(`Bezug zu Angebot/Produkt: ${products[0]}`);
  }
  if (filled.length < 3 && pains[0]) {
    filled.push(`Mögliches Schmerzbild: ${pains[0]}`);
  }
  if (filled.length < 3) {
    filled.push(`Passung zu unserem Angebot: ${offer}`);
  }
  return filled.slice(0, 3);
}

export function buildProspectBrief(input: {
  startUrl: string;
  sources: Source[];
  facts: RawCompanyFacts;
  offerParams: OfferParams;
  researchProvider: ProspectBrief["researchProvider"];
  extraComplianceNotes?: string[];
}): ProspectBrief {
  const { facts, offerParams, sources, startUrl, researchProvider } = input;
  const contact = sanitizeContactHints({
    emails: facts.publicContacts?.genericEmails,
    phones: facts.publicContacts?.phones,
    text: [facts.impressumHints, facts.markdownSnippet].filter(Boolean).join("\n"),
  });

  const companyName =
    facts.companyName?.trim() ||
    domainFromUrl(startUrl).split(".")[0] ||
    "Unknown company";

  const products = (facts.productsOrServices ?? []).filter(Boolean);
  const pains =
    (facts.likelyPainPoints ?? []).filter(Boolean).length > 0
      ? (facts.likelyPainPoints ?? []).filter(Boolean)
      : [
          "Unklare digitale Lead-Qualifizierung",
          "Zeitaufwand für manuelle Prospect-Recherche",
        ];

  const summarySource =
    facts.summary?.trim() ||
    facts.tagline?.trim() ||
    `${companyName}: öffentliche Website-Fakten für Sales-Brief. ICP: ${offerParams.icp}`;
  const summaryClean = sanitizeContactHints({ text: summarySource });

  // Demo sells BetterSales itself; personalize with prospect company + ICP.
  const suggestedOffer = `${offerParams.offer} — angepasst an ${companyName} (${offerParams.icp})`;

  const brief: ProspectBrief = {
    companyName,
    domain: domainFromUrl(startUrl),
    sources,
    summary: summaryClean.text.slice(0, 1200),
    productsOrServices: products.length
      ? products
      : ["Siehe öffentliche Website (Details unklar)"],
    likelyPainPoints: pains.slice(0, 5),
    talkingPoints: takeTalkingPoints(facts, offerParams.offer),
    suggestedOffer,
    complianceNotes: [
      ...defaultComplianceNotes(),
      ...summaryClean.notes,
      ...contact.notes,
      ...(input.extraComplianceNotes ?? []),
    ],
    icp: offerParams.icp,
    researchProvider,
  };

  return ProspectBriefSchema.parse(brief);
}

/** Markdown suitable for paste into Mazed Knowledge Base. */
export function briefToMazedMarkdown(brief: ProspectBrief): string {
  const lines = [
    `# Prospect brief — ${brief.companyName}`,
    "",
    `**Domain:** ${brief.domain}`,
    brief.icp ? `**ICP (parameterized):** ${brief.icp}` : null,
    brief.researchProvider
      ? `**Research:** ${brief.researchProvider}`
      : null,
    "",
    "## Summary",
    brief.summary,
    "",
    "## Products / services",
    ...brief.productsOrServices.map((p) => `- ${p}`),
    "",
    "## Likely pain points",
    ...brief.likelyPainPoints.map((p) => `- ${p}`),
    "",
    "## Talking points (max 3)",
    ...brief.talkingPoints.map((p, i) => `${i + 1}. ${p}`),
    "",
    "## Suggested offer (BetterSales self-sell, personalized)",
    brief.suggestedOffer,
    "",
    brief.sellerNotes
      ? "## Seller notes (seller_supplied — not scraped)"
      : null,
    brief.sellerNotes ? brief.sellerNotes : null,
    brief.sellerNotes ? "" : null,
    brief.language ? `**Call language:** ${brief.language}` : null,
    brief.language ? "" : null,
    "## Sources (provenance — cite only these)",
    ...brief.sources.map((s) => `- ${s.url} (fetched ${s.fetchedAt})`),
    "",
    "## Compliance",
    ...brief.complianceNotes.map((n) => `- ${n}`),
    "",
    "---",
    `Instructions for Mazed agent: Sell BetterSales itself to this prospect (sales-call businesses). Personalize with facts from this brief only. If unknown, say you don't know. Never invent registry numbers, pricing, or personal emails. Start with AI disclosure (${brief.language === "en" ? "EN" : "DE"}). Video session. No cold-dial of scraped numbers.`,
  ];
  return lines.filter((l) => l !== null).join("\n");
}
