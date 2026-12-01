import { route } from "@/server/http";
import { getPayment } from "@/server/services/payments";

export const GET = route<{ params: Promise<{ id: string }> }>(async (_req, { params }, { actor, db }) => {
  const { id } = await params;
  return Response.json(await getPayment({ db, actor }, id.slice(0, 40)));
});
