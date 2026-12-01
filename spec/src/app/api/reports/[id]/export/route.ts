import { route } from "@/server/http";
import { exportReport } from "@/server/services/reports";

export const POST = route<{ params: Promise<{ id: string }> }>(async (_req, { params }, { actor, db }) => {
  const { id } = await params;
  return Response.json(await exportReport({ db, actor }, id));
});
