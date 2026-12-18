/**
 * Live research activity events — URLs fetched → signals → brief fields.
 * Used by SSE stream so the demo UI shows work in real time.
 */

import type { PersonSignal, ProspectBrief, ResearchFocusKey } from "../types.js";

export type ResearchProgressEvent =
  | {
      type: "status";
      step: string;
      message: string;
      at: string;
    }
  | {
      type: "url";
      step: "fetch_start" | "fetch_ok" | "fetch_skip" | "fetch_fail";
      url: string;
      reason?: string;
      provider?: string;
      at: string;
    }
  | {
      type: "extract";
      step: string;
      message: string;
      fields?: Record<string, string | number | boolean | null>;
      at: string;
    }
  | {
      type: "signal";
      signal: PersonSignal;
      at: string;
    }
  | {
      type: "brief_field";
      field: string;
      value: string;
      at: string;
    }
  | {
      type: "warning";
      message: string;
      at: string;
    }
  | {
      type: "policy";
      message: string;
      at: string;
    };

export type ResearchProgressSink = (event: ResearchProgressEvent) => void;

export function nowIso(): string {
  return new Date().toISOString();
}

/** Accept any progress variant; `at` is filled if omitted. */
export function emitProgress(
  sink: ResearchProgressSink | undefined,
  event: ResearchProgressEvent | Record<string, unknown>,
): void {
  if (!sink) return;
  const at =
    typeof (event as { at?: unknown }).at === "string"
      ? (event as { at: string }).at
      : nowIso();
  sink({ ...(event as object), at } as ResearchProgressEvent);
}

/** Emit brief highlights for the live feed after research completes. */
export function emitBriefFields(
  sink: ResearchProgressSink | undefined,
  brief: ProspectBrief,
): void {
  if (!sink) return;
  const at = nowIso();
  emitProgress(sink, {
    type: "brief_field",
    field: "summary",
    value: brief.summary.slice(0, 280),
    at,
  });
  if (brief.productSold) {
    emitProgress(sink, {
      type: "brief_field",
      field: "productSold",
      value: brief.productSold.slice(0, 200),
      at,
    });
  }
  emitProgress(sink, {
    type: "brief_field",
    field: "suggestedOffer",
    value: brief.suggestedOffer.slice(0, 200),
    at,
  });
  for (const [i, tp] of brief.talkingPoints.entries()) {
    emitProgress(sink, {
      type: "brief_field",
      field: `talkingPoints[${i}]`,
      value: tp.slice(0, 200),
      at,
    });
  }
  for (const s of brief.personSignals ?? []) {
    emitProgress(sink, { type: "signal", signal: s, at });
  }
}

export function focusLabel(key: ResearchFocusKey): string {
  const map: Record<ResearchFocusKey, string> = {
    income_level: "Income level",
    job_profession: "Job / profession",
    personal_attitudes: "Personal attitudes",
    vegan: "Vegan / diet",
    bio: "Bio / organic",
    sustainability: "Sustainability",
  };
  return map[key] ?? key;
}
