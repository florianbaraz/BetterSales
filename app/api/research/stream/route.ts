import { isApiError, runResearch } from "@/src/server/handlers";
import type { ResearchProgressEvent } from "@/src/research/progress";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * SSE research stream — emits live activity (URLs → signals → brief fields),
 * then a final `done` event with the same payload as POST /api/research.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: unknown) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
        );
      };

      const onProgress = (event: ResearchProgressEvent) => {
        send({ kind: "progress", ...event });
      };

      try {
        const result = await runResearch(body ?? {}, onProgress);
        if (isApiError(result)) {
          send({
            kind: "error",
            error: result.error,
            status: result.status,
          });
        } else {
          send({ kind: "done", ...result.data });
        }
      } catch (err) {
        send({
          kind: "error",
          error: err instanceof Error ? err.message : String(err),
          status: 500,
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
