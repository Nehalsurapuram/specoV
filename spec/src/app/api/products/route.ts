import { route } from "@/server/http";
import { listProducts } from "@/server/services/products";

export const GET = route(async (req, _ctx, { actor, db }) => {
  const u = new URL(req.url);
  const category = u.searchParams.get("category")?.slice(0, 40) || null;
  const q = u.searchParams.get("q")?.slice(0, 80) || null;
  return Response.json(await listProducts({ db, actor }, { category, q }));
});
