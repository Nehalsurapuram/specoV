import { connection } from "next/server";
import { errorResponse, requireActor } from "@/server/http";
import { TERMINAL } from "@/lib/workflow-types";
import { getWorkflowEvents, getWorkflowStatus } from "@/server/workflow/engine";

// Runs on the Node.js runtime (the default; Next 16 + cacheComponents forbids an explicit `runtime` export).
/** Vercel caps function duration; we close a little before it and the client resumes. */
export const maxDuration = 60;
const CLOSE_AFTER_MS = (maxDuration - 8) * 1000;
const POLL_MS = 350;
const HEARTBEAT_MS = 15_000;

/**
 * Resumable SSE: events come from workflow_events ordered by seq. Each frame carries
 * `id: <seq>`, so EventSource reconnects with Last-Event-ID and continues exactly where it
 * left off. Sends heartbeats and closes cleanly near maxDuration.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  let session;
  try {
    session = await requireActor();
  } catch (err) {
    return errorResponse(err);
  }
  const { id } = await params;
  const { actor, db } = session;
  const url = new URL(req.url);
  const resumeFrom = Number(req.headers.get("last-event-id") ?? url.searchParams.get("lastEventId") ?? 0);
  let lastSeq = Number.isInteger(resumeFrom) && resumeFrom > 0 && resumeFrom < 2_147_483_647 ? resumeFrom : 0;

  try {
    await getWorkflowEvents(db, actor, id, 2_147_483_647); // ownership check up front (int4 max: returns no rows)
  } catch (err) {
    return errorResponse(err);
  }

  const enc = new TextEncoder();
  const started = Date.now();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => controller.enqueue(enc.encode(chunk));
      let lastBeat = Date.now();
      send("retry: 1000\n\n");
      try {
        while (!req.signal.aborted) {
          const events = await getWorkflowEvents(db, actor, id, lastSeq);
          for (const e of events) {
            send(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
            lastSeq = e.seq;
          }
          const status = await getWorkflowStatus(db, id);
          if (status && TERMINAL.has(status) && !events.length) {
            send(`event: end\ndata: ${JSON.stringify({ status })}\n\n`);
            break;
          }
          if (Date.now() - started > CLOSE_AFTER_MS) {
            send(`event: reconnect\ndata: {}\n\n`); // client reconnects with Last-Event-ID
            break;
          }
          if (Date.now() - lastBeat > HEARTBEAT_MS) {
            send(`: heartbeat ${Date.now()}\n\n`);
            lastBeat = Date.now();
          }
          await new Promise((r) => setTimeout(r, POLL_MS));
        }
      } catch {
        // client went away or DB hiccup; the client will reconnect with Last-Event-ID
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
