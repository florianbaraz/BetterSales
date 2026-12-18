import { handleMazedBrief } from "@/src/server/handlers";
import { toNextResponse } from "@/app/lib/api-response";

export const runtime = "nodejs";

export async function POST() {
  return toNextResponse(await handleMazedBrief());
}
