import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ProspectBriefSchema, type ProspectBrief } from "../types.js";
import type { BriefStore, IntakeMeta, StoredBriefRecord } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolve writable data directory:
 * - Local / Express: repo `data/`
 * - Vercel serverless: `/tmp/bettersales` (ephemeral across cold starts)
 */
export function resolveDataDir(): string {
  if (process.env.BRIEF_STORE_DIR?.trim()) {
    return path.resolve(process.env.BRIEF_STORE_DIR.trim());
  }
  if (process.env.VERCEL === "1" || process.env.VERCEL === "true") {
    return "/tmp/bettersales";
  }
  return path.resolve(__dirname, "../../data");
}

function lastBriefPath(dataDir: string): string {
  return path.join(dataDir, "last-brief.json");
}

function isRecord(raw: unknown): raw is StoredBriefRecord {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Record<string, unknown>;
  return typeof o.id === "string" && o.brief !== undefined;
}

export class FileBriefStore implements BriefStore {
  constructor(private readonly dataDir: string = resolveDataDir()) {}

  async save(
    brief: ProspectBrief,
    intake?: IntakeMeta,
  ): Promise<StoredBriefRecord> {
    const parsed = ProspectBriefSchema.parse(brief);
    const now = new Date().toISOString();
    const existing = await this.loadLast();
    const record: StoredBriefRecord = {
      id: existing?.id ?? `brief_${Date.now().toString(36)}`,
      brief: parsed,
      intake: intake ?? existing?.intake,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await mkdir(this.dataDir, { recursive: true });
    await writeFile(
      lastBriefPath(this.dataDir),
      JSON.stringify(record, null, 2),
      "utf8",
    );
    return record;
  }

  async loadLast(): Promise<StoredBriefRecord | null> {
    try {
      const raw: unknown = JSON.parse(
        await readFile(lastBriefPath(this.dataDir), "utf8"),
      );
      // Back-compat: older demos wrote bare ProspectBrief JSON
      if (isRecord(raw)) {
        return {
          ...raw,
          brief: ProspectBriefSchema.parse(raw.brief),
        };
      }
      const brief = ProspectBriefSchema.parse(raw);
      const now = new Date().toISOString();
      return {
        id: "legacy_last",
        brief,
        createdAt: now,
        updatedAt: now,
      };
    } catch {
      return null;
    }
  }

  async loadById(id: string): Promise<StoredBriefRecord | null> {
    const last = await this.loadLast();
    if (!last) return null;
    return last.id === id ? last : null;
  }

  async clearLast(): Promise<void> {
    try {
      await unlink(lastBriefPath(this.dataDir));
    } catch {
      // already empty
    }
  }
}
