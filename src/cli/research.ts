import "dotenv/config";
import { briefToMazedMarkdown } from "../brief/index.js";
import { researchCompany } from "../research/index.js";
import { saveBrief } from "../store/index.js";

const url = process.argv[2];
if (!url) {
  console.error("Usage: npm run research -- <https://company.example>");
  process.exit(1);
}

const forceFixture = process.argv.includes("--fixture");

const result = await researchCompany({ url, forceFixture });
await saveBrief(result.brief);

console.log(JSON.stringify({ provider: result.provider, warnings: result.warnings, brief: result.brief }, null, 2));
console.log("\n--- Mazed KB markdown ---\n");
console.log(briefToMazedMarkdown(result.brief));
