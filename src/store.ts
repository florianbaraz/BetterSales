import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ProspectBrief } from "./types.js";
import { ProspectBriefSchema } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "../data");
const LAST_BRIEF = path.join(DATA_DIR, "last-brief.json");

export async function saveBrief(brief: ProspectBrief): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(LAST_BRIEF, JSON.stringify(brief, null, 2), "utf8");
}

export async function loadLastBrief(): Promise<ProspectBrief | null> {
  try {
    const raw = JSON.parse(await readFile(LAST_BRIEF, "utf8"));
    return ProspectBriefSchema.parse(raw);
  } catch {
    return null;
  }
}
