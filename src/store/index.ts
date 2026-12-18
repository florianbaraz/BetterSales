import { FileBriefStore } from "./file-store.js";
import type { BriefStore, IntakeMeta, StoredBriefRecord } from "./types.js";

export type { BriefStore, IntakeMeta, StoredBriefRecord };
export { FileBriefStore, resolveDataDir } from "./file-store.js";

let singleton: BriefStore | null = null;

/** Process-wide store (file by default; swap for Postgres later). */
export function getBriefStore(): BriefStore {
  if (!singleton) {
    singleton = new FileBriefStore();
  }
  return singleton;
}

/** Test / DI hook — replace the singleton. */
export function setBriefStore(store: BriefStore | null): void {
  singleton = store;
}

/** Convenience wrappers used by Express, Next, and CLI. */
export async function saveBrief(
  brief: Parameters<BriefStore["save"]>[0],
  intake?: IntakeMeta,
): Promise<StoredBriefRecord> {
  return getBriefStore().save(brief, intake);
}

export async function loadLastBrief(): Promise<
  Awaited<ReturnType<BriefStore["loadLast"]>>
> {
  return getBriefStore().loadLast();
}

export async function loadLastBriefPayload(): Promise<{
  brief: NonNullable<Awaited<ReturnType<BriefStore["loadLast"]>>>["brief"];
  record: StoredBriefRecord;
} | null> {
  const record = await getBriefStore().loadLast();
  if (!record) return null;
  return { brief: record.brief, record };
}
