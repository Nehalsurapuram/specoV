import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { INITIAL_STATE, renderOf, type AppState, type Snapshot } from "@/lib/app-state";
import { applyAction } from "@/lib/actions/graph";
import { applyEvent, emptyState, type WorkflowState } from "@/lib/workflow-types";
import { MockLLM } from "@/server/ai/mock-llm";
import type { Db } from "@/server/db/client";
import * as schema from "@/server/db/schema";
import { seed } from "@/server/db/seed-data";
import type { Actor } from "@/server/rbac";
import {
  advance,
  getWorkflowEvents,
  reportUiStep,
  submitIntent,
  type EngineOptions,
  type Simulate,
} from "@/server/workflow/engine";
import { listEvents } from "@/server/workflow/events";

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

/** A browser that misbehaves on purpose for a given action (to test UI verification). */
export type BrowserFault = (actionId: string, attempt: number, state: AppState) => AppState | null;

/**
 * Simulated browser: performs each requested UI step with the SAME reducer the real store
 * uses, renders it, and reports the observed snapshot — exactly what the client does.
 */
export async function drive(
  db: Db,
  actor: Actor,
  workflowId: string,
  start: AppState,
  fault?: BrowserFault,
): Promise<{ state: AppState; wf: WorkflowState }> {
  let ui = start;
  let seen = 0;
  for (let guard = 0; guard < 60; guard++) {
    const status = await advance(db, workflowId, OPTS);
    const events = await listEvents(db, workflowId, seen);
    let reported = false;
    for (const e of events) {
      seen = e.seq;
      if (e.type === "step.result") {
        const params = (await getWorkflowEvents(db, actor, workflowId))
          .filter((x) => x.type === "plan.generated")
          .flatMap((x) => (x.type === "plan.generated" ? x.payload.steps : []))
          .find((s) => s.index === e.payload.index)?.params;
        ui = applyAction(ui, e.payload.actionId, params ?? {}, e.payload.output);
      }
      if (e.type === "ui.restore") ui = e.payload.state;
      if (e.type === "step.ui_request") {
        const broken = fault?.(e.payload.actionId, e.payload.attempt, ui);
        ui = broken ?? applyAction(ui, e.payload.actionId, e.payload.params);
        const snap: Snapshot = { ...ui, rendered: renderOf(ui) };
        await reportUiStep(db, actor, workflowId, e.payload.index, snap, OPTS);
        reported = true;
      }
    }
    if (!reported && status !== "running" && status !== "waiting_for_browser") break;
  }
  const all = await getWorkflowEvents(db, actor, workflowId);
  return { state: ui, wf: all.reduce(applyEvent, emptyState(workflowId)) };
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
