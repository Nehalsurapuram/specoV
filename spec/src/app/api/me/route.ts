import { route } from "@/server/http";
import { resolveLLMMode } from "@/server/ai/llm";
import { permissionsOf } from "@/server/rbac";

export const GET = route(async (_req, _ctx, { actor }) =>
  Response.json({
    ...actor,
    permissions: permissionsOf(actor.role),
    llm: resolveLLMMode(),
    demo: process.env.DEMO_MODE !== "false",
  }),
);
