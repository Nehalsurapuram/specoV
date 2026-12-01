import { route } from "@/server/http";
import { listWorkflows } from "@/server/workflow/engine";

/** Action History: own workflows (admins see all). */
export const GET = route(async (_req, _ctx, { actor, db }) => Response.json(await listWorkflows(db, actor)));
