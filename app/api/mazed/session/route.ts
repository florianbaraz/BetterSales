import { handleMazedSession } from "@/src/server/handlers";
import { toNextResponse } from "@/app/lib/api-response";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  return toNextResponse(await handleMazedSession(body ?? {}));
}
