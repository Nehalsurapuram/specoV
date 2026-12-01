import { route } from "@/server/http";
import { undoWorkflow } from "@/server/workflow/engine";

export const POST = route<{ params: Promise<{ id: string }> }>(async (_req, { params }, { actor, db }) => {
  const { id } = await params;
  return Response.json({ status: await undoWorkflow(db, actor, id) });
});
