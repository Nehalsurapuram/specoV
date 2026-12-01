import { after } from "next/server";
import { HttpError, parseBody, route } from "@/server/http";
import { logger } from "@/server/logger";
import { rateLimit } from "@/server/rate-limit";
import { intentBody } from "@/server/schemas";
import { advance, submitIntent } from "@/server/workflow/engine";

export const maxDuration = 60;

/** message + live UI snapshot → goal → shortest path → workflow. */
export const POST = route(async (req, _ctx, { actor, db }) => {
  const rl = rateLimit(`intent:${actor.id}`);
  if (!rl.ok) throw new HttpError(429, `Too many requests. Try again in ${rl.retryAfterSec}s.`);
  const body = await parseBody(req, intentBody, 16_000);
  const simulate = process.env.DEMO_MODE === "false" ? null : (body.simulate ?? null);
  const { rendered: _r, ...state } = body.state;
  const result = await submitIntent(db, actor, { message: body.message, state, simulate });
  if (result.shouldAdvance) {
    after(() => advance(db, result.workflowId).catch((e: unknown) => logger.error("advance.failed", { error: String(e) })));
  }
  return Response.json({ workflowId: result.workflowId, status: result.status }, { headers: { "x-ratelimit-remaining": String(rl.remaining) } });
});
