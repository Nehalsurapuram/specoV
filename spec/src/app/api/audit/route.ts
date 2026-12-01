import { route } from "@/server/http";
import { listAuditLog } from "@/server/services/audit";

export const GET = route(async (_req, _ctx, { actor, db }) => Response.json(await listAuditLog({ db, actor }, { limit: 100 })));
