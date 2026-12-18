/**
 * EU/AT demo compliance helpers — public sources only, minimize personal data,
 * AI disclosure for Mazed call. Operational checklist, not legal advice.
 */

import { BlockList, isIP } from "node:net";

const PERSONAL_EMAIL_HINT =
  /^(?!info|office|kontakt|contact|hello|sales|support|team|service|office|buchhaltung|rechnung|jobs|hr|presse|media|admin)[a-z0-9._%+-]+@/i;

const MOBILE_AT = /(\+43|0043|0)\s*6\d[\d\s/-]{6,}/g;

export const AI_DISCLOSURE_DE = [
  "Hallo, ich bin ein KI-Assistent von BetterSales (Florian & Henning, Vienna Hackathon), keine Person.",
  "Zweck dieses Gesprächs: anhand öffentlicher Firmendaten einen kurzen, freiwilligen Sales-Call zu führen und BetterSales als Tool für bessere Sales-Calls vorzustellen.",
  "Sie können jederzeit abbrechen, „Stop“ sagen oder eine Person verlangen.",
].join(" ");

export const AI_DISCLOSURE_EN =
  "Hello — I am an AI assistant from BetterSales (Florian & Henning, Vienna Hackathon), not a human. Purpose: a short voluntary video sales conversation using public company-website facts to introduce BetterSales as a tool for better sales calls. You may stop anytime or ask for a human.";

export const COMPLIANCE_CARD = [
  "Public pages only — no login / no paywall scrape",
  "AI disclosure on call (EU AI Act Art. 50 practice)",
  "Data kept for demo only — ephemeral brief",
  "No cold-dial from scraped numbers (§ 174 TKG 2021)",
] as const;

export function defaultComplianceNotes(): string[] {
  return [
    "AI disclosure required at call start",
    "Public HTTP pages only",
    "Judge/teammate call via embed — not cold outbound",
    "Demo retention only; wipe brief on request",
  ];
}

/** Drop likely personal emails; keep generic company inboxes. */
export function stripPersonalEmails(emails: string[]): string[] {
  return emails.filter((e) => {
    const local = e.split("@")[0] ?? "";
    if (PERSONAL_EMAIL_HINT.test(e)) return false;
    // First.last@ pattern often personal
    if (local.includes(".") && !/^(info|office|sales|support)\./i.test(local)) {
      return false;
    }
    return true;
  });
}

/** Remove Austrian mobile patterns from free text when possible. */
export function stripPersonalPhones(text: string): string {
  return text.replace(MOBILE_AT, "[redacted-mobile]");
}

const EMAIL_IN_TEXT = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/** Replace personal inboxes inside free text. Generic inboxes stay. */
export function redactPersonalEmailsInText(text: string): {
  text: string;
  redacted: boolean;
} {
  let redacted = false;
  const next = text.replace(EMAIL_IN_TEXT, (email) => {
    if (stripPersonalEmails([email]).length === 0) {
      redacted = true;
      return "[redacted-email]";
    }
    return email;
  });
  return { text: next, redacted };
}

export function sanitizeContactHints(input: {
  emails?: string[];
  phones?: string[];
  text?: string;
}): { emails: string[]; phones: string[]; text: string; notes: string[] } {
  const notes: string[] = [];
  const emails = stripPersonalEmails(input.emails ?? []);
  if ((input.emails?.length ?? 0) > emails.length) {
    notes.push("Stripped likely personal emails from scrape");
  }
  const phones = (input.phones ?? []).filter((p) => {
    MOBILE_AT.lastIndex = 0;
    return !MOBILE_AT.test(p);
  });
  MOBILE_AT.lastIndex = 0;
  let text = input.text ?? "";
  const beforePhones = text;
  text = stripPersonalPhones(text);
  if (text !== beforePhones) notes.push("Redacted mobile-looking numbers in text");
  const emailClean = redactPersonalEmailsInText(text);
  text = emailClean.text;
  if (emailClean.redacted) notes.push("Redacted personal emails in text");
  return { emails, phones, text, notes };
}

const BLOCKED_HOSTS = new BlockList();
BLOCKED_HOSTS.addSubnet("0.0.0.0", 8, "ipv4");
BLOCKED_HOSTS.addSubnet("10.0.0.0", 8, "ipv4");
BLOCKED_HOSTS.addSubnet("127.0.0.0", 8, "ipv4");
BLOCKED_HOSTS.addSubnet("169.254.0.0", 16, "ipv4");
BLOCKED_HOSTS.addSubnet("172.16.0.0", 12, "ipv4");
BLOCKED_HOSTS.addSubnet("192.168.0.0", 16, "ipv4");
BLOCKED_HOSTS.addAddress("::", "ipv6");
BLOCKED_HOSTS.addAddress("::1", "ipv6");
BLOCKED_HOSTS.addSubnet("fc00::", 7, "ipv6");
BLOCKED_HOSTS.addSubnet("fe80::", 10, "ipv6");

function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) {
    return true;
  }
  const version = isIP(host);
  if (version === 4) return BLOCKED_HOSTS.check(host, "ipv4");
  if (version === 6) {
    const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped && isIP(mapped[1]) === 4) return BLOCKED_HOSTS.check(mapped[1], "ipv4");
    return BLOCKED_HOSTS.check(host, "ipv6");
  }
  return false;
}

export function assertPublicHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    throw new Error("Invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only public http(s) URLs are allowed");
  }
  if (isLocalOrPrivateHost(url.hostname)) {
    throw new Error("Private or local URLs are not allowed");
  }
  return url;
}
