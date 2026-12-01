import { route } from "@/server/http";
import { getPaymentEvents } from "@/server/services/payments";

export const GET = route<{ params: Promise<{ id: string }> }>(async (_req, { params }, { actor, db }) => {
  const { id } = await params;
  return Response.json(await getPaymentEvents({ db, actor }, id.slice(0, 40)));
});
