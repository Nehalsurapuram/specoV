import { route } from "@/server/http";
import { cancelWorkflow } from "@/server/workflow/engine";

export const POST = route<{ params: Promise<{ id: string }> }>(async (_req, { params }, { actor, db }) => {
  const { id } = await params;
  return Response.json({ status: await cancelWorkflow(db, actor, id) });
});
