import { connection } from "next/server";
import { DEMO_PASSWORD, SEED_USERS } from "@/server/db/seed-data";

/** Demo-only: powers the role switcher on the login page. Disabled with DEMO_MODE=false. */
export async function GET() {
  await connection();
  if (process.env.DEMO_MODE === "false") return Response.json({ users: [] });
  return Response.json({ users: SEED_USERS.map(({ name, email, role }) => ({ name, email, role })), password: DEMO_PASSWORD });
}
