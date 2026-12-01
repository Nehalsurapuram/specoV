import { z } from "zod";
import { route } from "@/server/http";
import { compareProducts } from "@/server/services/products";

const ids = z.array(z.string().regex(/^prd_\d+$/)).min(2).max(4);

export const GET = route(async (req, _ctx, { actor, db }) => {
  const raw = new URL(req.url).searchParams.get("ids") ?? "";
  return Response.json(await compareProducts({ db, actor }, ids.parse(raw.split(",").filter(Boolean))));
});
