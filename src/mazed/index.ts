import { AI_DISCLOSURE_DE, AI_DISCLOSURE_EN } from "../compliance/index.js";

/**
 * Mazed has no verified public REST API for KB push / agent control
 * (docs empty as of 18 Dec 2026). This module only provides:
 * - Canvas checklist for humans
 * - DE disclosure text
 * - Embed URL from env (copied from Mazed deploy UI)
 * Never invent Mazed HTTP endpoints.
 */

export type MazedDemoConfig = {
  embedUrl: string | null;
  preferredChannel: "voice+video" | "voice";
  disclosureDe: string;
  disclosureEn: string;
  canvasChecklist: string[];
  humanSteps: string[];
};

export const MAZED_CANVAS_CHECKLIST: string[] = [
  "Sign in to Mazed (hackathon credits) → create agent → open Agent Canvas",
  "Entry / greeting node: paste DE AI disclosure (see disclosureDe) — must be first utterance",
  "Linear flow: disclose → OK to continue? → 2–3 discovery Qs → map parameterized offer from KB → 1 objection → CTA → human handoff",
  "Knowledge: add/replace entry `prospect-brief-{company}` with copied markdown from demo UI",
  "Canvas instruction: only use brief facts; never invent registry numbers or personal emails",
  "Deploy web embed / share link (prefer Voice+Video; Voice if only one works)",
  "Set MAZED_EMBED_URL in .env to that link; or open Mazed call UI fullscreen as fallback",
  "Test mic once; confirm disclosure is first; dry-run with fixture company",
];

export const MAZED_HUMAN_STEPS: string[] = [
  "1. Run research in demo UI → Copy for Mazed KB",
  "2. In Mazed Canvas KB, replace active prospect brief with pasted markdown",
  "3. Start Call with Mazed (embed) or open MAZED_EMBED_URL",
  "4. After call / between companies: wipe or swap KB doc (demo retention)",
];

export function getMazedConfig(): MazedDemoConfig {
  const embedUrl = process.env.MAZED_EMBED_URL?.trim() || null;
  return {
    embedUrl,
    preferredChannel: "voice+video",
    disclosureDe: AI_DISCLOSURE_DE,
    disclosureEn: AI_DISCLOSURE_EN,
    canvasChecklist: MAZED_CANVAS_CHECKLIST,
    humanSteps: MAZED_HUMAN_STEPS,
  };
}
