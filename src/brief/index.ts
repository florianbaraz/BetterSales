import type {
  ConsentRecord,
  OfferParams,
  PersonSignal,
  ProspectBrief,
  Source,
} from "../types.js";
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
    researchMode: "company",
  };

  return ProspectBriefSchema.parse(brief);
}

export function buildPersonBrief(input: {
  leadName: string;
  leadEmail: string;
  sources: Source[];
  facts: RawCompanyFacts & { companyOrProject?: string };
  personSignals: PersonSignal[];
  consent: ConsentRecord;
  offerParams: OfferParams;
  researchProvider: ProspectBrief["researchProvider"];
  extraComplianceNotes?: string[];
}): ProspectBrief {
  const { facts, offerParams, sources, leadName, leadEmail } = input;
  const contact = sanitizeContactHints({
    emails: facts.publicContacts?.genericEmails,
    phones: facts.publicContacts?.phones,
    text: facts.markdownSnippet ?? "",
  });

  const domain =
    sources[0]?.url
      ? domainFromUrl(sources[0].url)
      : leadEmail.split("@")[1] || "person-lead";

  const displayName =
    facts.companyName?.trim() ||
    facts.companyOrProject?.trim() ||
    leadName;

  const products = (facts.productsOrServices ?? []).filter(Boolean);
  const pains =
    (facts.likelyPainPoints ?? []).filter(Boolean).length > 0
      ? (facts.likelyPainPoints ?? []).filter(Boolean)
      : [
          "Manuelle Vorbereitung vor personalisierten Sales-Calls",
          "Wenig öffentliche Signale strukturiert nutzbar",
        ];

  const summarySource =
    facts.summary?.trim() ||
    `Person brief for ${leadName} (${leadEmail}). Public-source signals only; income never invented.`;
  const summaryClean = sanitizeContactHints({ text: summarySource });

  const suggestedOffer = `${offerParams.offer} — person/lead demo for ${leadName} (${offerParams.icp})`;

  const talkingFromSignals = input.personSignals
    .filter((s) => s.confidence !== "unknown")
    .slice(0, 2)
    .map(
      (s) =>
        `${s.label}: ${s.value} [${s.confidence} confidence — treat as hypothesis]`,
    );

  const talkingPoints = takeTalkingPoints(
    {
      ...facts,
      talkingPoints: [
        ...(facts.talkingPoints ?? []),
        ...talkingFromSignals,
        `Consent on file for ${leadName}; adapt pitch if budget constraints appear mid-call`,
      ].slice(0, 3),
    },
    offerParams.offer,
  );

  const brief: ProspectBrief = {
    companyName: displayName,
    domain,
    sources:
      sources.length > 0
        ? sources
        : [
            {
              // Stable public placeholder provenance when only name+email (fixture)
              url: `https://${domain}/`,
              fetchedAt: new Date().toISOString(),
            },
          ],
    summary: summaryClean.text.slice(0, 1200),
    productsOrServices: products.length
      ? products
      : ["Person/lead public web signals (see personSignals)"],
    likelyPainPoints: pains.slice(0, 5),
    talkingPoints,
    suggestedOffer,
    complianceNotes: [
      ...defaultComplianceNotes(),
      "Explicit lead consent recorded before research",
      "Person signals are labeled low/unknown confidence — never invent income",
      "AI disclosure required; no cold-dial; mobiles redacted",
      ...summaryClean.notes,
      ...contact.notes,
      ...(input.extraComplianceNotes ?? []),
    ],
    icp: offerParams.icp,
    researchProvider: input.researchProvider,
    researchMode: "person",
    leadName,
    leadEmail,
    consent: input.consent,
    personSignals: input.personSignals,
  };

  return ProspectBriefSchema.parse(brief);
}

function formatSignal(s: PersonSignal): string {
  return `- **${s.label}** (${s.confidence}): ${s.value}${
    s.rationale ? ` — _${s.rationale}_` : ""
  }`;
}

/** Markdown suitable for paste into Mazed Knowledge Base. */
export function briefToMazedMarkdown(brief: ProspectBrief): string {
  const isPerson = brief.researchMode === "person" || Boolean(brief.leadName);
  const title = isPerson
    ? `# Person brief — ${brief.leadName || brief.companyName}`
    : `# Prospect brief — ${brief.companyName}`;

  const lines = [
    title,
    "",
    isPerson && brief.leadEmail ? `**Lead email (consented):** ${brief.leadEmail}` : null,
    `**Domain / anchor:** ${brief.domain}`,
    brief.icp ? `**ICP (parameterized):** ${brief.icp}` : null,
    brief.researchProvider
      ? `**Research:** ${brief.researchProvider}`
      : null,
    brief.researchMode ? `**Mode:** ${brief.researchMode}` : null,
    "",
    brief.productSold ? "## What is being sold (intake — not scraped)" : null,
    brief.productSold ? brief.productSold : null,
    brief.productSold ? "" : null,
    brief.consent
      ? "## Consent (EU/AT)"
      : null,
    brief.consent
      ? `- Granted: ${brief.consent.granted ? "yes" : "no"}`
      : null,
    brief.consent ? `- Recorded at: ${brief.consent.recordedAt}` : null,
    brief.consent ? `- Purpose: ${brief.consent.purpose}` : null,
    brief.consent ? "" : null,
    "## Summary",
    brief.summary,
    "",
    brief.personSignals?.length
      ? "## Inferred person signals (confidence-labeled — hypotheses only)"
      : null,
    ...(brief.personSignals?.map(formatSignal) ?? []),
    brief.personSignals?.length ? "" : null,
    brief.personSignals?.length
      ? "_Rule: Never treat income as verified. Unknown/low only. If the lead says they cannot afford something (e.g. vacation), do NOT pitch expensive alternatives._"
      : null,
    brief.personSignals?.length ? "" : null,
    "## Products / services",
    ...brief.productsOrServices.map((p) => `- ${p}`),
    "",
    "## Likely pain points",
    ...brief.likelyPainPoints.map((p) => `- ${p}`),
    "",
    "## Talking points (max 3)",
    ...brief.talkingPoints.map((p, i) => `${i + 1}. ${p}`),
    "",
    brief.productSold
      ? "## Suggested offer (personalized)"
      : "## Suggested offer (BetterSales self-sell, personalized)",
    brief.suggestedOffer,
    "",
    brief.sellerNotes
      ? "## Seller notes (seller_supplied — not scraped)"
      : null,
    brief.sellerNotes ? brief.sellerNotes : null,
    brief.sellerNotes ? "" : null,
    brief.language ? `**Call language:** ${brief.language}` : null,
    brief.language ? "" : null,
    "## Sources (provenance — cite only these; public HTTP only)",
    ...brief.sources.map((s) => `- ${s.url} (fetched ${s.fetchedAt})`),
    "",
    "## Compliance",
    ...brief.complianceNotes.map((n) => `- ${n}`),
    "",
    "---",
    brief.productSold
      ? `Instructions for Mazed agent: Sell "${brief.productSold}" to this ${isPerson ? "consented lead" : "prospect"} — that is the product for this call. Personalize with facts from this brief only; treat any personSignals as low-confidence hypotheses. Listen mid-call for budget/constraint language and never pitch something they said they cannot afford. Never invent income, registry numbers, pricing, or personal data beyond this brief. Start with AI disclosure (${brief.language === "en" ? "EN" : "DE"}). Video session. No cold-dial of scraped numbers; mobiles redacted.`
      : isPerson
      ? `Instructions for Mazed agent: Adaptive sales with BetterSales self-sell OR offer fit for this consented lead. Use personSignals only as low-confidence hypotheses. Listen mid-call for budget/constraint language — if they cannot afford a vacation (or similar), do NOT pitch expensive vacations. Never invent income, registry numbers, or personal data beyond this brief. Start with AI disclosure (${brief.language === "en" ? "EN" : "DE"}). Video session. No cold-dial of scraped numbers; mobiles redacted.`
      : `Instructions for Mazed agent: Sell BetterSales itself to this prospect (sales-call businesses). Personalize with facts from this brief only. If unknown, say you don't know. Never invent registry numbers, pricing, or personal emails. Start with AI disclosure (${brief.language === "en" ? "EN" : "DE"}). Video session. No cold-dial of scraped numbers.`,
  ];
  return lines.filter((l) => l !== null).join("\n");
}
