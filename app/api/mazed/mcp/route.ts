import { handleMazedMcpProbe } from "@/src/server/handlers";
import { toNextResponse } from "@/app/lib/api-response";

export const runtime = "nodejs";

export async function GET() {
  return toNextResponse(await handleMazedMcpProbe());
}
