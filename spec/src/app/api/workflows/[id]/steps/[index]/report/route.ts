import { after } from "next/server";
import { z } from "zod";
import { parseBody, route } from "@/server/http";
import { logger } from "@/server/logger";
import { reportStepBody } from "@/server/schemas";
import { advance, reportUiStep } from "@/server/workflow/engine";

export const maxDuration = 60;

/**
 * The browser reports the state it OBSERVED after performing a UI step. The server verifies
 * it against the action's postcondition. UI actions are navigation only — data still flows
 * through permission-checked APIs, so a tampered client gains nothing.
 */
export const POST = route<{ params: Promise<{ id: string; index: string }> }>(async (req, { params }, { actor, db }) => {
  const { id, index } = await params;
  const i = z.coerce.number().int().min(0).max(100).parse(index);
  const { snapshot } = await parseBody(req, reportStepBody);
  const r = await reportUiStep(db, actor, id, i, snapshot);
  if (r.status === "running") {
    after(() => advance(db, id).catch((e: unknown) => logger.error("advance.failed", { error: String(e) })));
  }
  return Response.json(r);
});
