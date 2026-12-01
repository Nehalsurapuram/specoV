

import { reportBody } from "@/server/schemas";
import { parseBody, route } from "@/server/http";
import { generateReport, listReports } from "@/server/services/reports";


export const GET = route(async (_req, _ctx, { actor, db }) => Response.json(await listReports({ db, actor })));

export const POST = route(async (req, _ctx, { actor, db }) => {
  const body = await parseBody(req, reportBody);
  return Response.json(await generateReport({ db, actor }, body));
});
