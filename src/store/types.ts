import type { ProspectBrief } from "../types.js";

/**
 * Persistence for prospect briefs.
 * File store is fine for demo / local; Supabase/Postgres can plug in later
 * by implementing this interface (see README).
 */
export type StoredBriefRecord = {
  id: string;
  brief: ProspectBrief;
  /** Intake metadata captured at research time (not Mazed KB). */
  intake?: IntakeMeta;
  createdAt: string;
  updatedAt: string;
};

export type IntakeMeta = {
  companyUrl?: string;
  companyNameOverride?: string;
  language: "de" | "en";
  sellerNotes?: string;
  productSold?: string;
  offer?: string;
  icp?: string;
  publicOnlyAcknowledged: boolean;
  forceFixture?: boolean;
  /** person | company */
  researchMode?: "company" | "person";
  leadName?: string;
  leadEmail?: string;
  /** Explicit consent to use lead data for research + call. */
  consentGranted?: boolean;
  consentRecordedAt?: string;
  researchFocus?: string[];
};

export interface BriefStore {
  /** Persist a brief; returns the stored record (id may be generated). */
  save(brief: ProspectBrief, intake?: IntakeMeta): Promise<StoredBriefRecord>;
  /** Most recently saved brief (demo / single-slot semantics). */
  loadLast(): Promise<StoredBriefRecord | null>;
  /** Load by id when the store supports multi-brief (file store: last only). */
  loadById(id: string): Promise<StoredBriefRecord | null>;
  /** Soft-clear last brief (demo wipe). */
  clearLast(): Promise<void>;
}
