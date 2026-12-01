import { route } from "@/server/http";
import { diagnosePaymentFailure } from "@/server/services/diagnosis";

/** Manual "Run diagnosis" button — same service the intent engine uses. */
export const POST = route<{ params: Promise<{ id: string }> }>(async (_req, { params }, { actor, db }) => {
  const { id } = await params;
  return Response.json(await diagnosePaymentFailure({ db, actor }, id.slice(0, 40)));
});
