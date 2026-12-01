import { z } from "zod";
import { ISO_DATE } from "@/lib/dates";
import { route } from "@/server/http";
import { listPayments } from "@/server/services/payments";

const filters = z.object({
  status: z.enum(["succeeded", "failed", "pending", "refunded"]).nullish(),
  method: z.enum(["card", "wallet", "bank_transfer"]).nullish(),
  start: z.string().regex(ISO_DATE).nullish(),
  end: z.string().regex(ISO_DATE).nullish(),
  q: z.string().max(80).nullish(),
});

export const GET = route(async (req, _ctx, { actor, db }) => {
  const p = new URL(req.url).searchParams;
  const f = filters.parse({
    status: p.get("status") || null,
    method: p.get("method") || null,
    start: p.get("from") || null,
    end: p.get("to") || null,
    q: p.get("q") || null,
  });
  return Response.json(await listPayments({ db, actor }, f));
});
