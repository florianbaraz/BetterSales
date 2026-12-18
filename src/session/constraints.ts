/**
 * Mid-call constraint detection from Mazed session transcripts.
 * Hard rule: budget / affordability signals must block expensive pitches
 * (e.g. luxury vacation) in agent instructions + local session hints.
 */

export type CallConstraint = {
  id: string;
  kind: "budget" | "topic_avoid" | "tone" | "other";
  summary: string;
  /** Instruction fragment to append / enforce in Mazed agent. */
  hardRule: string;
  evidence: string;
  detectedAt: string;
};

export type SessionTranscriptUtterance = {
  role?: string;
  speaker?: string;
  text?: string;
  content?: string;
  message?: string;
};

const BUDGET_PATTERNS: Array<{
  id: string;
  re: RegExp;
  summary: string;
  hardRule: string;
}> = [
  {
    id: "cant-afford-vacation",
    re: /\b(kann\s+(mir\s+)?(keinen|keine|kein)\s+.{0,40}urlaub|can'?t\s+afford\s+.{0,40}vacation|cannot\s+afford\s+.{0,40}vacation|zu\s+teuer\s+.{0,30}(urlaub|reise|vacation)|kein\s+geld\s+(für|fuer)\s+.{0,30}(urlaub|reise|vacation)|can'?t\s+afford\s+(a\s+)?(trip|holiday|reise))\b/i,
    summary: "Lead signaled they cannot afford a vacation / trip",
    hardRule:
      "HARD CONSTRAINT (live): The lead said they cannot afford a vacation/trip. Do NOT pitch expensive vacations, luxury travel, premium packages, or high-ticket leisure. Acknowledge budget limits; pivot to affordable / free / demo-only BetterSales value. Never pressure spend.",
  },
  {
    id: "budget-tight",
    re: /\b(kein\s+budget|kein\s+geld|budget\s+(ist\s+)?(knapp|eng|tight)|we\s+(have\s+)?no\s+budget|can'?t\s+afford\s+(it|that|this)|too\s+expensive|zu\s+teuer|nicht\s+leisten)\b/i,
    summary: "Lead signaled tight / no budget",
    hardRule:
      "HARD CONSTRAINT (live): The lead signaled a tight or no budget. Do NOT pitch expensive products, premium upgrades, or paid luxury experiences. Stay on free demo / low-commitment next steps for BetterSales only.",
  },
  {
    id: "no-vacation-pitch",
    re: /\b(kein\s+urlaub|no\s+vacation|don'?t\s+want\s+(a\s+)?vacation|keinen\s+urlaub)\b/i,
    summary: "Lead does not want vacation pitching",
    hardRule:
      "HARD CONSTRAINT (live): Do not pitch vacations or travel packages. Stay on BetterSales research → brief → call value.",
  },
];

function utteranceText(u: SessionTranscriptUtterance): string {
  return String(u.text ?? u.content ?? u.message ?? "").trim();
}

function isEndUser(u: SessionTranscriptUtterance): boolean {
  const role = String(u.role ?? u.speaker ?? "").toLowerCase();
  if (!role) return true;
  return /user|human|customer|prospect|lead|end_?user|caller/.test(role);
}

/** Extract hard constraints from a Mazed transcript (end-user utterances). */
export function detectCallConstraints(
  transcript: SessionTranscriptUtterance[] | string | undefined | null,
  now = new Date().toISOString(),
): CallConstraint[] {
  const texts: Array<{ text: string }> = [];
  if (typeof transcript === "string") {
    texts.push({ text: transcript });
  } else if (Array.isArray(transcript)) {
    for (const u of transcript) {
      const text = utteranceText(u);
      if (!text) continue;
      if (!isEndUser(u)) continue;
      texts.push({ text });
    }
  }

  const found = new Map<string, CallConstraint>();
  for (const { text } of texts) {
    for (const pat of BUDGET_PATTERNS) {
      if (pat.re.test(text) && !found.has(pat.id)) {
        found.set(pat.id, {
          id: pat.id,
          kind: "budget",
          summary: pat.summary,
          hardRule: pat.hardRule,
          evidence: text.slice(0, 240),
          detectedAt: now,
        });
      }
    }
  }
  return [...found.values()];
}

/** Merge newly detected constraints into an existing list (by id). */
export function mergeConstraints(
  existing: CallConstraint[],
  incoming: CallConstraint[],
): CallConstraint[] {
  const map = new Map(existing.map((c) => [c.id, c]));
  for (const c of incoming) {
    if (!map.has(c.id)) map.set(c.id, c);
  }
  return [...map.values()];
}

/** Instruction appendix for Mazed agent (or KB session hint). */
export function constraintsToInstructionBlock(
  constraints: CallConstraint[],
): string {
  if (!constraints.length) return "";
  return [
    "",
    "## LIVE SESSION CONSTRAINTS (must obey — higher priority than pitch)",
    ...constraints.map((c) => `- ${c.hardRule}`),
    "",
  ].join("\n");
}
