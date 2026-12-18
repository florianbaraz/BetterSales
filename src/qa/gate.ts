import { ProspectBriefSchema, type ProspectBrief } from "../types.js";
import { assertPublicHttpUrl } from "../compliance/index.js";

export type QaGateResult = {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** True when Mazed CTAs may be enabled (ok && no blocking errors). */
  canStartMazed: boolean;
};

/**
 * Client/server QA gate before Copy for Mazed / Start Mazed session.
 * Does not call network — schema + provenance + talking-point contract only.
 */
export function evaluateBriefQaGate(
  brief: ProspectBrief,
  options?: { publicOnlyAcknowledged?: boolean },
): QaGateResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const parsed = ProspectBriefSchema.safeParse(brief);
  if (!parsed.success) {
    errors.push(
      `ProspectBrief schema: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
    return { ok: false, errors, warnings, canStartMazed: false };
  }

  const b = parsed.data;

  if (!b.companyName?.trim()) errors.push("companyName is required");
  if (!b.domain?.trim()) errors.push("domain is required");
  if (!b.summary?.trim()) errors.push("summary is required");
  if (!b.suggestedOffer?.trim()) errors.push("suggestedOffer is required");

  if (!b.sources?.length) {
    errors.push("At least one source URL is required (provenance)");
  } else {
    for (const source of b.sources) {
      try {
        assertPublicHttpUrl(source.url);
      } catch (err) {
        errors.push(
          `Invalid source URL ${source.url}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  if (b.talkingPoints.length === 0) {
    warnings.push(
      "No talking points — speak summary, products, and sources only",
    );
  }
  if (b.talkingPoints.length > 3) {
    errors.push("At most 3 talking points allowed");
  }

  if (!b.complianceNotes?.some((n) => /disclosure/i.test(n))) {
    warnings.push("Compliance notes should mention AI disclosure");
  }
  if (!b.complianceNotes?.some((n) => /public http/i.test(n))) {
    warnings.push("Compliance notes should mention public HTTP pages");
  }

  if (options?.publicOnlyAcknowledged === false) {
    errors.push("Public-only data acknowledgment is required before Mazed");
  }

  if (b.researchMode === "person" || b.leadName) {
    if (!b.consent?.granted) {
      errors.push("Person/lead brief requires recorded consent before Mazed");
    }
    for (const signal of b.personSignals ?? []) {
      if (signal.key === "income_level" && signal.confidence === "medium") {
        // Schema forbids high; medium income is also disallowed by product rule
        errors.push(
          "income_level must not be medium/high confidence — use low or unknown",
        );
      }
      if (
        signal.key === "income_level" &&
        !/unknown|low confidence|never invent/i.test(signal.value) &&
        signal.confidence !== "unknown" &&
        signal.confidence !== "low"
      ) {
        errors.push("income_level confidence must be unknown or low");
      }
    }
  }

  if (b.researchProvider === "fixture") {
    warnings.push(
      "Brief is from offline fixture — confirm before a live judge call",
    );
  }

  const ok = errors.length === 0;
  return {
    ok,
    errors,
    warnings,
    canStartMazed: ok,
  };
}
