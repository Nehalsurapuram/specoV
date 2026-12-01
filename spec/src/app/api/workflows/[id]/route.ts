import { route } from "@/server/http";
import { getWorkflowEvents } from "@/server/workflow/engine";

/** All events of one workflow (Replay view). Owner or admin only. */
export const GET = route<{ params: Promise<{ id: string }> }>(async (_req, { params }, { actor, db }) => {
  const { id } = await params;
  return Response.json(await getWorkflowEvents(db, actor, id));
});
