import { handleMazedSessionPoll } from "@/src/server/handlers";
import { toNextResponse } from "@/app/lib/api-response";

export const runtime = "nodejs";

/** Mid-call bind: poll transcript → budget constraints → Mazed hint update. */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  return toNextResponse(await handleMazedSessionPoll(body ?? {}));
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  return toNextResponse(
    await handleMazedSessionPoll({
      sessionId: searchParams.get("sessionId") ?? undefined,
      agentId: searchParams.get("agentId") ?? undefined,
      pushUpdates: searchParams.get("pushUpdates") !== "0",
    }),
  );
}
