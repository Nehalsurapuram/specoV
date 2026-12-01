import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Db } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import { seed } from "@/server/db/seed-data";
import type { Actor } from "@/server/rbac";

/** Fixed "today" (a Tuesday) so date logic is deterministic. */
export const TODAY = "2026-12-01";

export interface TestEnv {
  db: Db;
  actor(email: string): Promise<Actor>;
  close(): Promise<void>;
}

export async function createTestDb(): Promise<TestEnv> {
  const client = new PGlite();
  const db = drizzle({ client, schema }) as unknown as Db;
  await migrate(drizzle({ client }), { migrationsFolder: "./drizzle" });
  await seed(db, TODAY);
  return {
    db,
    async actor(email: string) {
      const [u] = await db.select().from(schema.users).where(eq(schema.users.email, email));
      if (!u) throw new Error(`no user ${email}`);
      return { id: u.id, name: u.name, role: u.role };
    },
    close: () => client.close(),
  };
}

export const EMAILS = {
  admin: "admin@acme.test",
  maya: "maya@acme.test",
  omar: "omar@acme.test",
  ethan: "ethan@acme.test",
  priya: "priya@acme.test",
  liam: "liam@acme.test",
  sofia: "sofia@acme.test",
} as const;
