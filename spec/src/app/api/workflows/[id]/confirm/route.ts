import { after } from "next/server";
import { parseBody, route } from "@/server/http";
import { logger } from "@/server/logger";
import { confirmBody } from "@/server/schemas";
import { advance, confirmWorkflow } from "@/server/workflow/engine";

export const maxDuration = 60;

export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }, { actor, db }) => {
  const { id } = await params;
  const { planHash } = await parseBody(req, confirmBody);
  const status = await confirmWorkflow(db, actor, id, planHash);
  after(() => advance(db, id).catch((e: unknown) => logger.error("advance.failed", { error: String(e) })));
  return Response.json({ status });
});
