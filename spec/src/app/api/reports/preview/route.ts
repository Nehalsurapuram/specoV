import { parseBody, route } from "@/server/http";
import { previewReport } from "@/server/services/reports";
import { reportBody } from "@/server/schemas";

export const POST = route(async (req, _ctx, { actor, db }) => {
  const body = await parseBody(req, reportBody);
  return Response.json(await previewReport({ db, actor }, body));
});
