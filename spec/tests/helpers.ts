import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { INITIAL_STATE, type AppState } from "@/lib/app-state";
import { MockLLM } from "@/server/ai/mock-llm";
import type { Db } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import { seed } from "@/server/db/seed-data";
import type { Actor } from "@/server/rbac";
import { driveWorkflow, type BrowserFault } from "@/server/sim/browser";
import { submitIntent, type EngineOptions, type Simulate } from "@/server/workflow/engine";

/** Fixed "today" so "last month" is deterministic: 2026-11-01..2026-11-30. */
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

export const EMAILS = { support: "sam@ops.test", finance: "fiona@ops.test", admin: "ada@ops.test" } as const;

export const OPTS: EngineOptions = { llm: new MockLLM(), today: TODAY, backoffMs: 0, stepDelayMs: 0 };

export type { BrowserFault };

export function drive(db: Db, actor: Actor, workflowId: string, start: AppState, fault?: BrowserFault) {
  return driveWorkflow(db, actor, workflowId, start, OPTS, fault);
}

export async function run(
  env: TestEnv,
  email: string,
  message: string,
  start: Partial<AppState> = {},
  simulate?: Simulate,
  fault?: BrowserFault,
) {
  const actor = await env.actor(email);
  const state = { ...INITIAL_STATE, ...start };
  const r = await submitIntent(env.db, actor, { message, state, simulate }, OPTS);
  const out = await drive(env.db, actor, r.workflowId, state, fault);
  return { ...out, actor, submitted: r };
}
