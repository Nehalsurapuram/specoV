import { readFile } from "node:fs/promises";
import path from "node:path";
import { route } from "@/server/http";

/** Latest eval results written by `npm run evals` (evals/results/latest.json). */
export const GET = route(async () => {
  try {
    const raw = await readFile(path.join(process.cwd(), "evals", "results", "latest.json"), "utf8");
    return new Response(raw, { headers: { "content-type": "application/json" } });
  } catch {
    return Response.json({ error: "No eval results yet. Run `npm run evals`." }, { status: 404 });
  }
});
