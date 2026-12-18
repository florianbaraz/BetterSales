/**
 * Public source planning for a consented person/lead (EU/AT).
 *
 * Plans only public, login-free sources derived from what the seller typed:
 * email-domain pages (root, about, team, impressum), public web search for the
 * exact name, university site search for academic domains, GitHub's public API,
 * and an optional seller-supplied URL. LinkedIn / social pages are never fetched
 * (ToS bans scraping, login walls); public search snippets about them may still
 * appear as low-confidence hints. Nothing is guessed (no username or URL guessing).
 */
import { emitProgress, type ResearchProgressSink } from "./progress.js";

export type LeadSourceKind =
  | "seller_url"
  | "domain_page"
  | "web_search"
  | "github"
  | "search_result_page";

export type PlannedLeadSource = {
  kind: LeadSourceKind;
  url: string;
  label: string;
  /** Tied to the lead's identity (their email domain or a URL the seller gave). */
  firstParty: boolean;
  query?: string;
};

/** Public text gathered for one source, handed to the enrichment pass. */
export type ScrapedDoc = {
  id: string;
  kind: LeadSourceKind;
  url: string;
  label: string;
  firstParty: boolean;
  text: string;
  fetchedAt: string;
};

export type LeadPlanInput = {
  leadName: string;
  leadEmail: string;
  companyUrl?: string;
  onProgress?: ResearchProgressSink;
};

export type DomainKind = "freemail" | "university" | "personal" | "company";

const FREEMAIL =
  /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|web|aon|chello|a1|posteo|mailbox|tutanota|tuta|yandex|t-online|freenet|bluewin|libero)\.[a-z.]+$/i;

const UNIVERSITY_HOST =
  /(^|\.)(uni-[a-z-]+|tu-[a-z-]+|fh-[a-z-]+|univie|tuwien|tugraz|jku|uibk|unileoben|aau|boku|meduniwien|ethz|epfl|uzh|lmu|tum|rwth-aachen|hu-berlin|fu-berlin)\.[a-z]{2,}$/i;

/** Hosts we never fetch: login walls and platforms whose ToS forbid scraping. */
const BLOCKED_FETCH_HOST =
  /(^|\.)(linkedin\.com|xing\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|tiktok\.com|threads\.net)$/i;

export function emailDomain(email: string): string | null {
  const m = email.trim().toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/i);
  return m?.[1] ?? null;
}

export function isLinkedInUrl(raw: string): boolean {
  try {
    const u = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return /(^|\.)linkedin\.com$/i.test(u.hostname);
  } catch {
    return /linkedin\.com/i.test(raw);
  }
}

export function isBlockedFetchUrl(raw: string): boolean {
  try {
    const u = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return BLOCKED_FETCH_HOST.test(u.hostname);
  } catch {
    return true;
  }
}

/** Lowercase, strip diacritics and markdown noise, collapse whitespace. */
export function normalizeText(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .replace(/[*_`#>|[\]()"“”„'’]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function nameParts(leadName: string): {
  full: string;
  surname: string;
} {
  const parts = normalizeText(leadName).split(" ").filter(Boolean);
  return { full: parts.join(" "), surname: parts[parts.length - 1] ?? "" };
}

/** University base domain (e.g. student.tuwien.ac.at → tuwien.ac.at), else null. */
export function universityBaseDomain(domain: string): string | null {
  const d = domain.toLowerCase();
  const labels = d.split(".");
  if (/\.(ac|edu)\.[a-z]{2}$/.test(d) && labels.length >= 3) {
    return labels.slice(-3).join(".");
  }
  if (/\.edu$/.test(d) && labels.length >= 2) {
    return labels.slice(-2).join(".");
  }
  if (UNIVERSITY_HOST.test(d)) return labels.slice(-2).join(".");
  return null;
}

export function classifyEmailDomain(
  domain: string,
  leadName: string,
): DomainKind {
  if (FREEMAIL.test(domain)) return "freemail";
  if (universityBaseDomain(domain)) return "university";
  const { surname } = nameParts(leadName);
  const label = normalizeText(domain.split(".").slice(-2)[0] ?? "");
  if (surname.length >= 3 && label.replace(/[^a-z]/g, "").includes(surname)) {
    return "personal";
  }
  return "company";
}

export function googleSearchUrl(query: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}&gl=at&hl=de`;
}

export function githubUserSearchUrl(query: string): string {
  return `https://api.github.com/search/users?q=${encodeURIComponent(query)}&per_page=5`;
}

function sellerUrl(
  raw: string | undefined,
  onProgress?: ResearchProgressSink,
): PlannedLeadSource | null {
  const company = raw?.trim();
  if (!company) return null;
  if (isBlockedFetchUrl(company)) {
    emitProgress(onProgress, {
      type: "policy",
      message:
        "Skipped LinkedIn/social URL — those pages are not fetched (ToS/login wall). Public search snippets may still mention them as low-confidence hints.",
    });
    emitProgress(onProgress, {
      type: "url",
      step: "fetch_skip",
      url: company,
      reason: isLinkedInUrl(company) ? "linkedin_blocked" : "social_blocked",
    });
    return null;
  }
  try {
    const u = new URL(company.includes("://") ? company : `https://${company}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return {
      kind: "seller_url",
      url: u.toString(),
      label: "Seller-provided public URL",
      firstParty: true,
    };
  } catch {
    return null;
  }
}

/**
 * Plan public sources for a lead. Order = priority (first-party first).
 * Emits LinkedIn/social skip events for a blocked seller URL.
 */
export function planLeadSources(input: LeadPlanInput): PlannedLeadSource[] {
  const plan: PlannedLeadSource[] = [];
  const name = input.leadName.trim();
  const quotedName = `"${name}"`;

  const seller = sellerUrl(input.companyUrl, input.onProgress);
  if (seller) plan.push(seller);

  const domain = emailDomain(input.leadEmail);
  const kind = domain ? classifyEmailDomain(domain, name) : "freemail";

  if (domain && (kind === "company" || kind === "personal")) {
    const base = `https://${domain}`;
    const pages: Array<[string, string]> = [
      ["/", kind === "personal" ? "Personal site (domain matches surname)" : "Email-domain homepage"],
      ["/about", "Email-domain about page"],
      ["/team", "Email-domain team page"],
      ["/impressum", "Email-domain Impressum (AT/DE legal notice names owners/managers)"],
    ];
    for (const [path, label] of pages) {
      plan.push({ kind: "domain_page", url: `${base}${path}`, label, firstParty: true });
    }
    const brand = domain.split(".").slice(-2)[0] ?? domain;
    plan.push({
      kind: "web_search",
      url: googleSearchUrl(`${quotedName} ${brand}`),
      label: `Public web search: name + ${brand}`,
      firstParty: false,
      query: `${quotedName} ${brand}`,
    });
  }

  if (domain && kind === "university") {
    const uni = universityBaseDomain(domain)!;
    plan.push({
      kind: "web_search",
      url: googleSearchUrl(`${quotedName} site:${uni}`),
      label: `University site search (${uni})`,
      firstParty: false,
      query: `${quotedName} site:${uni}`,
    });
  }

  plan.push({
    kind: "web_search",
    url: googleSearchUrl(quotedName),
    label: "Public web search: exact name (namesake risk)",
    firstParty: false,
    query: quotedName,
  });

  plan.push({
    kind: "github",
    url: githubUserSearchUrl(`fullname:${quotedName}`),
    label: "GitHub public profile lookup (by email, then exact name)",
    firstParty: false,
    query: `fullname:${quotedName}`,
  });

  const seen = new Set<string>();
  return plan.filter((p) => {
    if (isBlockedFetchUrl(p.url)) return false;
    const key = p.url.replace(/\/$/, "").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** URLs only — kept for callers that just need the candidate list. */
export function buildPublicLeadUrls(input: LeadPlanInput): string[] {
  return planLeadSources(input).map((p) => p.url);
}
