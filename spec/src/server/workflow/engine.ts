import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { appStateSchema, INITIAL_STATE, type AppState, type Snapshot } from "@/lib/app-state";
import { getAction } from "@/lib/actions/graph";
import { GOALS, type Goal } from "@/lib/goals";
import { todayIso } from "@/lib/dates";
import type { DecisionTrail, PlannedStep, ReportPreviewView, WorkflowEvent } from "@/lib/workflow-types";
import { DATA_HANDLERS } from "../actions/registry";
import { extractIntent } from "../ai/intent";
import type { LLMClient } from "../ai/types";
import type { Db } from "../db/client";
import {
  users,
  workflowSteps,
  workflows,
  type StepStatus,
  type WorkflowRow,
  type WorkflowStatus,
  type WorkflowStepRow,
} from "../db/schema";
import { logger } from "../logger";
import { shortestPath, type PathResult, type PlannedAction } from "../planner/shortestPath";
import { can, hasPermission, PermissionError, rolesWith, type Actor, type Permission } from "../rbac";
import { writeAudit } from "../services/audit";
import { DomainError, type ServiceContext } from "../services/context";
import { appendEvent, listEvents } from "./events";
import { hashPlan } from "./refs";
import { assertStepTransition, assertWorkflowTransition } from "./state-machine";

// ---------------------------------------------------------------- types & options

export const simulateSchema = z.object({
  action: z.enum(["generateReport", "exportReport", "runDiagnosis"]),
  /** transient: fails once (retry fixes it) · persistent: that action always fails (replan fixes it)
   *  · outage: every action in its group fails (rollback). */
  mode: z.enum(["transient", "persistent", "outage"]),
});
export type Simulate = z.infer<typeof simulateSchema>;

export interface EngineOptions {
  llm?: LLMClient;
  today?: string;
  /** Base for exponential retry backoff. */
  backoffMs?: number;
  /** Pause before each data step so the live timeline is watchable. */
  stepDelayMs?: number;
}

export const MAX_ATTEMPTS = 3; // 1 try + 2 retries
const MAX_REPLANS = 2;
export const UNDO_WINDOW_MS = 60_000;

export interface StoredPlan {
  goal: Goal | null;
  goalLabel: string;
  version: number;
  replans: number;
  confirmedGroups: string[];
  llm: string;
}

export class WorkflowError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "WorkflowError";
  }
}

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const envNum = (k: string, fallback: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && process.env[k] !== undefined ? v : fallback;
};
const isTest = () => process.env.NODE_ENV === "test";

function toStep(p: PlannedAction, index: number): PlannedStep {
  return {
    index,
    actionId: p.actionId,
    kind: p.kind,
    params: p.params,
    description: p.description,
    risk: p.risk,
    reversible: p.reversible,
    permission: p.permission,
    manual: p.manual,
  };
}

function parseState(v: unknown): AppState {
  const r = appStateSchema.safeParse(v);
  return r.success ? r.data : INITIAL_STATE;
}

// ---------------------------------------------------------------- persistence helpers

async function setStatus(db: Db, wf: { id: string; status: WorkflowStatus }, to: WorkflowStatus, reason: string, result?: unknown) {
  assertWorkflowTransition(wf.status, to);
  const terminal = to !== "running" && to !== "awaiting_confirmation";
  const updated = await db
    .update(workflows)
    .set({
      status: to,
      updatedAt: new Date(),
      ...(terminal ? { finishedAt: new Date() } : {}),
      ...(result !== undefined ? { result } : {}),
    })
    .where(and(eq(workflows.id, wf.id), eq(workflows.status, wf.status)))
    .returning({ id: workflows.id });
  if (!updated.length) throw new WorkflowError(409, `Workflow is no longer ${wf.status}.`);
  await appendEvent(db, wf.id, "workflow.status", { from: wf.status, to, reason });
  wf.status = to;
}

type StepRef = Pick<WorkflowStepRow, "id" | "workflowId" | "index" | "actionId" | "status">;

async function setStepStatus(
  db: Db,
  step: StepRef,
  to: StepStatus,
  extra: { error?: string; output?: unknown; verification?: unknown; attempts?: number } = {},
): Promise<boolean> {
  assertStepTransition(step.status, to);
  const updated = await db
    .update(workflowSteps)
    .set({
      status: to,
      updatedAt: new Date(),
      ...(extra.error !== undefined ? { error: extra.error } : {}),
      ...(extra.output !== undefined ? { output: extra.output } : {}),
      ...(extra.verification !== undefined ? { verification: extra.verification } : {}),
      ...(extra.attempts !== undefined ? { attempts: extra.attempts } : {}),
    })
    .where(and(eq(workflowSteps.id, step.id), eq(workflowSteps.status, step.status)))
    .returning({ id: workflowSteps.id });
  if (!updated.length) return false; // someone else advanced it (idempotent retry)
  await appendEvent(db, step.workflowId, "step.status", {
    index: step.index,
    actionId: step.actionId,
    from: step.status,
    to,
    ...(extra.error ? { error: extra.error } : {}),
  });
  step.status = to;
  return true;
}

async function loadActor(db: Db, userId: string): Promise<Actor> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw new WorkflowError(404, "User not found.");
  return { id: u.id, name: u.name, role: u.role };
}

async function getSteps(db: Db, workflowId: string): Promise<WorkflowStepRow[]> {
  return db.select().from(workflowSteps).where(eq(workflowSteps.workflowId, workflowId)).orderBy(asc(workflowSteps.index));
}

async function loadWorkflow(db: Db, id: string): Promise<WorkflowRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new WorkflowError(404, "Workflow not found.");
  const [wf] = await db.select().from(workflows).where(eq(workflows.id, id));
  if (!wf) throw new WorkflowError(404, "Workflow not found.");
  return wf;
}

async function loadOwned(db: Db, actor: Actor, id: string): Promise<WorkflowRow> {
  const wf = await loadWorkflow(db, id);
  if (wf.userId !== actor.id && !hasPermission(actor, "audit:view")) {
    throw new WorkflowError(403, "This workflow belongs to another user.");
  }
  return wf;
}

async function setCurrentState(db: Db, id: string, state: AppState) {
  await db.update(workflows).set({ currentState: state, updatedAt: new Date() }).where(eq(workflows.id, id));
}

// ---------------------------------------------------------------- submit

export interface SubmitInput {
  message: string;
  state: AppState;
  simulate?: Simulate | null;
}

export interface SubmitResult {
  workflowId: string;
  status: WorkflowStatus;
  /** Caller should invoke advance() (e.g. via next/server `after`). */
  shouldAdvance: boolean;
}

function whyPath(r: Extract<PathResult, { kind: "path" }>): string {
  return `Shortest valid path: ${r.steps.length} action(s), cost ${r.cost} (${r.optimalPaths} optimal path(s) among ${r.explored} explored states). By hand: ~${r.manualInteractions} interactions.`;
}

/** intent → goal → shortest path → validate → authorize → (preview + confirm if risky). */
export async function submitIntent(db: Db, actorIn: Actor, input: SubmitInput, opts: EngineOptions = {}): Promise<SubmitResult> {
  const today = opts.today ?? todayIso();
  const actor = await loadActor(db, actorIn.id); // role from the DB, not the session
  const state = parseState(input.state);
  const intent = await extractIntent({ db, actor, message: input.message, state, today, llm: opts.llm });
  const goal = intent.kind === "goal" ? intent.goal : intent.kind === "unavailable" ? intent.goal : null;
  const plan: StoredPlan = {
    goal,
    goalLabel: goal ? GOALS[goal.type].label(goal) : "",
    version: 0,
    replans: 0,
    confirmedGroups: [],
    llm: intent.llm,
  };

  const [wf] = await db
    .insert(workflows)
    .values({
      userId: actor.id,
      intentText: input.message,
      goal,
      plan,
      planHash: hashPlan([]),
      startState: state,
      currentState: state,
      simulate: input.simulate ?? null,
    })
    .returning();
  if (!wf) throw new Error("insert failed");
  const ref = { id: wf.id, status: wf.status };
  await appendEvent(db, wf.id, "workflow.created", {
    intent: input.message,
    userName: actor.name,
    role: actor.role,
    llm: intent.llm,
    startState: state,
  });
  logger.info("workflow.created", { workflowId: wf.id, userId: actor.id, llm: intent.llm, kind: intent.kind });

  if (intent.security.length) {
    await appendEvent(db, wf.id, "security", {
      kind: "injection_detected",
      message: `Instruction-like text found in ${intent.security.length} stored record(s). It was passed to the model only as untrusted data.`,
      findings: intent.security.map((f) => ({ source: f.source, pattern: f.pattern, excerpt: f.excerpt })),
    });
  }
  if (intent.rejected.length) {
    await appendEvent(db, wf.id, "security", {
      kind: "injection_blocked",
      message: `Ignored ${intent.rejected.length} goal(s) the model proposed that you never asked for (${intent.rejected.map((r) => r.goal).join(", ")}).`,
      rejectedGoals: intent.rejected.map((r) => r.goal),
    });
    await writeAudit(db, { db, actor, workflowId: wf.id }, {
      action: "security.injection_blocked",
      entityType: "workflow",
      entityId: wf.id,
      details: { goals: intent.rejected.map((r) => r.goal) },
    });
    logger.warn("security.injection_blocked", { workflowId: wf.id, goals: intent.rejected.map((r) => r.goal) });
  }

  if (intent.kind === "needs_clarification") {
    await appendEvent(db, wf.id, "intent.clarification", { question: intent.question, missing: intent.missing });
    await setStatus(db, ref, "needs_clarification", intent.question, { question: intent.question });
    return { workflowId: wf.id, status: ref.status, shouldAdvance: false };
  }

  if (intent.kind === "unavailable" && !goal) {
    const perm = GOALS[intent.goalType].attemptPermission;
    const reason = `Permission denied: this goal needs ${perm} (held by ${rolesWith(perm).join(", ")}); role "${actor.role}" doesn't have it.`;
    await appendEvent(db, wf.id, "plan.denied", { missing: [{ permission: perm, actionId: intent.goalType, grantedTo: rolesWith(perm) }], wouldBe: [] });
    await denyAudit(db, actor, wf.id, [perm]);
    await setStatus(db, ref, "denied", reason, { denied: reason });
    return { workflowId: wf.id, status: ref.status, shouldAdvance: false };
  }

  const g = goal!;
  await appendEvent(db, wf.id, "goal.extracted", { goal: g as unknown as Record<string, unknown>, label: plan.goalLabel, attempts: intent.attempts });

  const path = shortestPath(state, g, { allowed: (p) => hasPermission(actor, p) });
  if (path.kind === "denied") {
    const perms = [...new Set(path.missing.map((m) => m.permission))];
    await appendEvent(db, wf.id, "plan.denied", {
      missing: path.missing,
      wouldBe: path.wouldBe.map((p, i) => toStep(p, i)),
    });
    await denyAudit(db, actor, wf.id, perms);
    const reason =
      `Permission denied: ${path.missing.map((m) => `${m.actionId} needs ${m.permission}`).join("; ")}. ` +
      `Role "${actor.role}" lacks ${perms.join(", ")} (held by: ${[...new Set(path.missing.flatMap((m) => m.grantedTo))].join(", ")}).`;
    await setStatus(db, ref, "denied", reason, { denied: reason, missing: perms });
    return { workflowId: wf.id, status: ref.status, shouldAdvance: false };
  }
  if (path.kind === "no_path") {
    const q = `I can't reach that from here: ${path.reason} Could you check the ids or rephrase?`;
    await appendEvent(db, wf.id, "intent.clarification", { question: q, missing: [] });
    await setStatus(db, ref, "needs_clarification", path.reason, { question: q });
    return { workflowId: wf.id, status: ref.status, shouldAdvance: false };
  }

  const steps = path.steps.map(toStep);
  const planHash = hashPlan(steps);
  plan.version = 1;
  await db.update(workflows).set({ plan, planHash }).where(eq(workflows.id, wf.id));
  await appendEvent(db, wf.id, "plan.generated", {
    version: 1,
    reason: whyPath(path),
    steps,
    explored: path.explored,
    optimalPaths: path.optimalPaths,
    manualInteractions: path.manualInteractions,
    planHash,
  });

  if (!steps.length) {
    await appendEvent(db, wf.id, "workflow.result", { summary: ["Already there — the goal is satisfied in the current view."], actions: 0, manualInteractions: 0 });
    await setStatus(db, ref, "completed", "Goal already satisfied.", { summary: ["Already satisfied"] });
    return { workflowId: wf.id, status: ref.status, shouldAdvance: false };
  }

  await db.insert(workflowSteps).values(
    steps.map((s) => ({ workflowId: wf.id, index: s.index, actionId: s.actionId, kind: s.kind, input: s.params })),
  );

  const risky = steps.filter((s) => s.risk === "high");
  if (risky.length) {
    const previews = await previewPlan(db, actor, steps, state, today);
    await db.update(workflows).set({ impact: previews }).where(eq(workflows.id, wf.id));
    await appendEvent(db, wf.id, "preview.ready", { previews, planHash });
    await setStatus(db, ref, "awaiting_confirmation", "High-risk steps: review the dry-run preview and confirm.");
    return { workflowId: wf.id, status: ref.status, shouldAdvance: false };
  }
  await setStatus(db, ref, "running", "Low-risk plan runs immediately.");
  return { workflowId: wf.id, status: ref.status, shouldAdvance: true };
}

async function denyAudit(db: Db, actor: Actor, workflowId: string, perms: string[]) {
  await writeAudit(db, { db, actor, workflowId }, {
    action: "workflow.denied",
    entityType: "workflow",
    entityId: workflowId,
    details: { missing: perms },
  });
}

/** Phase 13: dry-run every high-risk data step against the simulated state at that point. */
async function previewPlan(db: Db, actor: Actor, steps: PlannedStep[], start: AppState, today: string) {
  const ctx: ServiceContext = { db, actor, today };
  const out: Array<{ index: number; actionId: string; preview: ReportPreviewView }> = [];
  let s = start;
  for (const step of steps) {
    const handler = DATA_HANDLERS[step.actionId];
    if (step.risk === "high" && handler?.preview) {
      out.push({ index: step.index, actionId: step.actionId, preview: (await handler.preview(ctx, step.params, s)) as ReportPreviewView });
    }
    s = getAction(step.actionId)!.effect(s, step.params);
  }
  return out;
}

// ---------------------------------------------------------------- confirm / cancel / undo

export async function confirmWorkflow(db: Db, actor: Actor, id: string, planHash: string): Promise<WorkflowStatus> {
  const wf = await loadWorkflow(db, id);
  if (wf.userId !== actor.id) throw new WorkflowError(403, "Only the requester can confirm.");
  if (wf.status !== "awaiting_confirmation") {
    if (wf.status === "running" || wf.status === "completed") return wf.status; // double-click safe
    throw new WorkflowError(409, `Workflow is ${wf.status}.`);
  }
  const steps = await getSteps(db, id);
  const current = hashPlan(steps.map((s) => ({ index: s.index, actionId: s.actionId, params: s.input })));
  // The plan executed must be exactly the plan that was previewed.
  if (planHash !== wf.planHash || current !== wf.planHash) {
    throw new WorkflowError(409, "The plan changed since it was previewed. Review it again.");
  }
  const plan = wf.plan as StoredPlan;
  plan.confirmedGroups = [...new Set(steps.filter((s) => getAction(s.actionId)?.risk === "high").map((s) => getAction(s.actionId)!.group))];
  await db.update(workflows).set({ plan }).where(eq(workflows.id, id));
  await writeAudit(db, { db, actor, workflowId: id }, { action: "workflow.confirm", entityType: "workflow", entityId: id, details: { planHash } });
  await setStatus(db, { id, status: wf.status }, "running", `Confirmed by ${actor.name}.`);
  return "running";
}

export async function cancelWorkflow(db: Db, actor: Actor, id: string): Promise<WorkflowStatus> {
  const wf = await loadWorkflow(db, id);
  if (wf.userId !== actor.id) throw new WorkflowError(403, "Only the requester can cancel.");
  if (wf.status === "cancelled") return wf.status;
  if (wf.status !== "awaiting_confirmation" && wf.status !== "planned") throw new WorkflowError(409, `Cannot cancel a ${wf.status} workflow.`);
  for (const s of await getSteps(db, id)) if (s.status === "pending") await setStepStatus(db, s, "skipped");
  await setStatus(db, { id, status: wf.status }, "cancelled", `Cancelled by ${actor.name}.`);
  return "cancelled";
}

/** Phase 17: undo a completed workflow within 60 seconds. */
export async function undoWorkflow(db: Db, actor: Actor, id: string, now = Date.now()): Promise<WorkflowStatus> {
  const wf = await loadWorkflow(db, id);
  if (wf.userId !== actor.id) throw new WorkflowError(403, "Only the requester can undo.");
  if (wf.status !== "completed") throw new WorkflowError(409, `Only completed workflows can be undone (this one is ${wf.status}).`);
  if (!wf.finishedAt || now - wf.finishedAt.getTime() > UNDO_WINDOW_MS) throw new WorkflowError(409, "The 60-second undo window has passed.");
  await appendEvent(db, id, "recovery", { rung: "rollback", message: `Undo requested by ${actor.name}.` });
  return compensate(db, wf, { id, status: wf.status }, "Undone by user.");
}

// ---------------------------------------------------------------- execution

function decisionFor(actor: Actor, step: WorkflowStepRow, state: AppState, plan: StoredPlan): DecisionTrail {
  const action = getAction(step.actionId)!;
  const pre = action.pre(state, step.input);
  const perm = can(actor, action.permission(step.input));
  return {
    index: step.index,
    actionId: step.actionId,
    goal: plan.goalLabel,
    whyPath: `Step ${step.index + 1} of plan v${plan.version}: "${action.describe(step.input)}" moves the app toward ${plan.goalLabel}.`,
    precondition: { ok: pre === null, reason: pre ?? "All preconditions hold in the current state." },
    permission: {
      required: perm.permission,
      role: actor.role,
      allowed: perm.allowed,
      reason: perm.reason,
      grantedTo: perm.grantedTo,
    },
    risk: action.risk,
    outcome: pre === null && perm.allowed ? "allowed" : "denied",
  };
}

function simulatedFailure(sim: Simulate | null, actionId: string, attempt: number, version: number): string | null {
  if (!sim) return null;
  const target = getAction(sim.action);
  const action = getAction(actionId);
  if (!target || !action) return null;
  const hit =
    sim.mode === "outage" ? action.group === target.group : actionId === sim.action && (sim.mode === "persistent" || (attempt === 1 && version === 1));
  return hit ? `Report engine returned HTTP 502 (simulated ${sim.mode} failure on ${actionId}).` : null;
}

export type AdvanceResult = WorkflowStatus | "waiting_for_browser";

/**
 * Runs the workflow forward from where it is. Data steps execute here (with retries and
 * verification); a UI step is handed to the browser (step.ui_request) and advance returns
 * until the browser reports what it observed. Safe to call repeatedly.
 */
export async function advance(db: Db, id: string, opts: EngineOptions = {}): Promise<AdvanceResult> {
  const today = opts.today ?? todayIso();
  const backoff = opts.backoffMs ?? envNum("RETRY_BACKOFF_MS", isTest() ? 0 : 400);
  const stepDelay = opts.stepDelayMs ?? envNum("DEMO_STEP_DELAY_MS", isTest() ? 0 : 600);

  for (let guard = 0; guard < 50; guard++) {
    const wf = await loadWorkflow(db, id);
    if (wf.status !== "running") return wf.status;
    const ref = { id, status: wf.status };
    const plan = wf.plan as StoredPlan;
    const steps = await getSteps(db, id);
    const step = steps.find((s) => s.status === "pending" || s.status === "running" || s.status === "verifying");
    if (!step) {
      const done = steps.filter((s) => s.status === "succeeded");
      const summary = done.map((s) => getAction(s.actionId)!.describe(s.input));
      const manual = done.reduce((n, s) => n + getAction(s.actionId)!.manual(s.input), 0);
      await appendEvent(db, id, "workflow.result", { summary, actions: done.length, manualInteractions: manual });
      await setStatus(db, ref, "completed", `Goal reached: ${plan.goalLabel}.`, { summary });
      return "completed";
    }
    if (step.kind === "ui" && step.status !== "pending") return "waiting_for_browser";

    const actor = await loadActor(db, wf.userId); // RBAC re-checked per step with the CURRENT role
    const state = parseState(wf.currentState);
    const decision = decisionFor(actor, step, state, plan);
    await appendEvent(db, id, "step.decision", decision);

    if (!decision.permission.allowed) {
      await setStepStatus(db, step, "skipped", { error: decision.permission.reason });
      return recover(db, wf, ref, step, new PermissionError(can(actor, decision.permission.required as Permission)), today, "permission");
    }
    if (!decision.precondition.ok) {
      // The live state drifted from the plan (e.g. the user clicked elsewhere): replan from it.
      await setStepStatus(db, step, "skipped", { error: `Precondition failed: ${decision.precondition.reason}` });
      const r = await recover(db, wf, ref, step, new DomainError("invalid_state", decision.precondition.reason), today, "precondition");
      if (r !== "running") return r;
      continue;
    }

    if (step.kind === "ui") {
      await setStepStatus(db, step, "running", { attempts: 1 });
      await appendEvent(db, id, "step.ui_request", {
        index: step.index,
        actionId: step.actionId,
        params: step.input as Record<string, unknown>,
        target: getAction(step.actionId)!.target(step.input),
        attempt: 1,
      });
      return "waiting_for_browser";
    }

    // ---- data step: execute → verify, with retry + backoff
    if (step.status === "pending") await setStepStatus(db, step, "running", { attempts: 1 });
    await sleep(stepDelay);
    const handler = DATA_HANDLERS[step.actionId]!;
    const ctx: ServiceContext = { db, actor, today, workflowId: id };
    let lastError: unknown = null;
    let succeeded = false;
    for (let attempt = Math.max(1, step.attempts); attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        let json: unknown;
        if (step.status === "verifying") {
          // Resumed after a crash between execute and verify: never re-execute, just verify.
          json = step.output;
        } else {
          const sim = simulatedFailure(wf.simulate as Simulate | null, step.actionId, attempt, plan.version);
          if (sim) throw new DomainError("transient", sim);
          // Side effects + "verifying" mark + result event commit atomically.
          json = await db.transaction(async (tx) => {
            const out = await handler.execute({ ...ctx, db: tx }, step.input, state);
            const j = JSON.parse(JSON.stringify(out ?? null)) as unknown;
            await setStepStatus(tx, step, "verifying", { output: j, attempts: attempt });
            await appendEvent(tx, id, "step.result", {
              index: step.index,
              actionId: step.actionId,
              output: j,
              summary: getAction(step.actionId)!.describe(step.input),
            });
            return j;
          });
        }
        const v = await handler.verify(ctx, step.input, json, state);
        await appendEvent(db, id, "step.verification", { index: step.index, actionId: step.actionId, ...v, attempt });
        if (!v.ok) throw new DomainError("transient", `Postcondition failed: expected ${v.expected}, observed ${v.observed}`);
        await setStepStatus(db, step, "succeeded", { verification: v });
        await setCurrentState(db, id, getAction(step.actionId)!.effect(state, step.input, json));
        succeeded = true;
        break;
      } catch (err) {
        lastError = err;
        const retryable = err instanceof DomainError && err.code === "transient";
        if (step.status === "verifying") await setStepStatus(db, step, "running", { attempts: attempt + 1 });
        if (!retryable || attempt === MAX_ATTEMPTS) break;
        const wait = backoff * 2 ** (attempt - 1);
        await appendEvent(db, id, "step.retry", {
          index: step.index,
          actionId: step.actionId,
          attempt: attempt + 1,
          error: err instanceof Error ? err.message : String(err),
          backoffMs: wait,
        });
        await appendEvent(db, id, "recovery", { rung: "retry", message: `Retrying ${step.actionId} (attempt ${attempt + 1}/${MAX_ATTEMPTS}) after ${wait}ms.` });
        await sleep(wait);
      }
    }
    if (!succeeded) {
      const msg = lastError instanceof Error ? lastError.message : String(lastError);
      await setStepStatus(db, step, "failed", { error: msg });
      const r = await recover(db, await loadWorkflow(db, id), ref, step, lastError, today, "execution");
      if (r !== "running") return r;
    }
  }
  throw new Error("advance(): too many iterations");
}

/** The browser reports what it observed after performing a UI step; the server verifies it. */
export async function reportUiStep(
  db: Db,
  actor: Actor,
  id: string,
  index: number,
  observed: Snapshot,
  opts: EngineOptions = {},
): Promise<{ ok: boolean; status: AdvanceResult }> {
  const today = opts.today ?? todayIso();
  const wf = await loadWorkflow(db, id);
  if (wf.userId !== actor.id) throw new WorkflowError(403, "Not your workflow.");
  if (wf.status !== "running") return { ok: false, status: wf.status };
  const steps = await getSteps(db, id);
  const step = steps.find((s) => s.index === index);
  if (!step || step.kind !== "ui") throw new WorkflowError(404, "No such UI step.");
  if (step.status !== "running") return { ok: step.status === "succeeded", status: wf.status }; // duplicate report

  const action = getAction(step.actionId)!;
  const before = parseState(wf.currentState);
  const expected = action.effect(before, step.input);
  await setStepStatus(db, step, "verifying");
  const problem = action.post(observed, expected, step.input);
  const attempt = step.attempts;
  await appendEvent(db, id, "step.verification", {
    index,
    actionId: step.actionId,
    ok: problem === null,
    expected: `route ${expected.route}${expected.route === "/compare" ? ` showing ${expected.compareIds.join(", ")}` : ""}`,
    observed: problem ?? `route ${observed.rendered?.pathname ?? observed.route} as expected`,
    attempt,
  });
  const { rendered: _r, ...real } = observed;
  const realState = parseState(real);
  if (problem === null) {
    await setStepStatus(db, step, "succeeded", { verification: { ok: true } });
    await setCurrentState(db, id, realState);
    return { ok: true, status: "running" };
  }
  if (attempt < MAX_ATTEMPTS) {
    await setStepStatus(db, step, "running", { attempts: attempt + 1 });
    await appendEvent(db, id, "recovery", { rung: "retry", message: `UI check failed (${problem}); retrying ${step.actionId}.` });
    await appendEvent(db, id, "step.ui_request", {
      index,
      actionId: step.actionId,
      params: step.input as Record<string, unknown>,
      target: action.target(step.input),
      attempt: attempt + 1,
    });
    return { ok: false, status: "waiting_for_browser" };
  }
  await setStepStatus(db, step, "failed", { error: problem });
  await setCurrentState(db, id, realState);
  const r = await recover(db, await loadWorkflow(db, id), { id, status: wf.status }, step, new DomainError("invalid_state", problem), today, "verification");
  return { ok: false, status: r };
}

// ---------------------------------------------------------------- recovery ladder

/**
 * Rung 1 (retry) happens inline. Here: 2) replan from the CURRENT state for an alternate
 * path, 3) ask a clarification when the failure needs user input, 4) roll back.
 * Returns "running" when a new path was appended and execution should continue.
 */
async function recover(
  db: Db,
  wf: WorkflowRow,
  ref: { id: string; status: WorkflowStatus },
  failed: WorkflowStepRow,
  err: unknown,
  today: string,
  cause: "execution" | "verification" | "precondition" | "permission",
): Promise<AdvanceResult> {
  const plan = wf.plan as StoredPlan;
  const message = err instanceof Error ? err.message : String(err);
  const actor = await loadActor(db, wf.userId);
  const steps = await getSteps(db, wf.id);
  const state = parseState(wf.currentState);

  if (cause !== "permission" && plan.goal && plan.replans < MAX_REPLANS) {
    // Ban the action that failed at execution; for UI drift just replan from the real state.
    const banned = new Set(cause === "execution" ? [failed.actionId] : []);
    for (const s of steps) if (s.status === "failed" && getAction(s.actionId)?.kind === "data") banned.add(s.actionId);
    const path = shortestPath(state, plan.goal, { allowed: (p) => hasPermission(actor, p), banned });
    if (path.kind === "path" && path.steps.length) {
      const newGroups = path.steps.filter((s) => s.risk === "high").map((s) => s.group).filter((g) => !plan.confirmedGroups.includes(g));
      // Only take the alternate path if it adds no high-risk capability the user hasn't confirmed.
      if (!newGroups.length) {
        for (const s of steps) if (s.status === "pending") await setStepStatus(db, s, "skipped", { error: "Replaced by replan" });
        const base = Math.max(...steps.map((s) => s.index)) + 1;
        const next = path.steps.map((p, i) => toStep(p, base + i));
        plan.version += 1;
        plan.replans += 1;
        await db.insert(workflowSteps).values(
          next.map((s) => ({ workflowId: wf.id, index: s.index, actionId: s.actionId, kind: s.kind, input: s.params })),
        );
        await db.update(workflows).set({ plan }).where(eq(workflows.id, wf.id));
        await appendEvent(db, wf.id, "recovery", {
          rung: "replan",
          message: `${failed.actionId} failed (${message}). Replanned from the current state: ${next.map((s) => s.actionId).join(" → ")}.`,
        });
        await appendEvent(db, wf.id, "plan.generated", {
          version: plan.version,
          reason: `Replan after ${failed.actionId} failed. ${whyPath(path)}`,
          steps: next,
          explored: path.explored,
          optimalPaths: path.optimalPaths,
          manualInteractions: path.manualInteractions,
          planHash: hashPlan(next),
        });
        return "running";
      }
    }
    await appendEvent(db, wf.id, "recovery", {
      rung: "replan",
      message: path.kind === "path" ? "Alternate path needs a new confirmation; not taken automatically." : `No alternate path: ${path.kind === "no_path" ? path.reason : "permission denied"}`,
    });
  }

  if (err instanceof DomainError && (err.code === "not_found" || err.code === "validation")) {
    const question = `${message} What should I use instead?`;
    await appendEvent(db, wf.id, "recovery", { rung: "clarify", message: question });
    await appendEvent(db, wf.id, "intent.clarification", { question, missing: [] });
    for (const s of steps) if (s.status === "pending") await setStepStatus(db, s, "skipped");
    await setStatus(db, ref, "needs_clarification", question, { question });
    return ref.status;
  }

  return compensate(db, wf, ref, `${failed.actionId} failed: ${message}`);
}

/** Rung 4: undo completed reversible steps in reverse order, then restore the UI snapshot. */
async function compensate(db: Db, wf: WorkflowRow, ref: { id: string; status: WorkflowStatus }, reason: string): Promise<WorkflowStatus> {
  const actor = await loadActor(db, wf.userId);
  const steps = await getSteps(db, wf.id);
  for (const s of steps) if (s.status === "pending") await setStepStatus(db, s, "skipped", { error: "Skipped during rollback" });
  await appendEvent(db, wf.id, "recovery", { rung: "rollback", message: `Rolling back: ${reason}` });

  let compensationError: string | null = null;
  let undone = 0;
  for (const s of [...steps].reverse()) {
    if (s.status !== "succeeded") continue;
    const handler = DATA_HANDLERS[s.actionId];
    try {
      if (handler?.undo) {
        await db.transaction(async (tx) => {
          await handler.undo!({ db: tx, actor, workflowId: wf.id }, s.output);
          await setStepStatus(tx, s, "compensated");
        });
      } else {
        await setStepStatus(db, s, "compensated"); // UI steps / reads: covered by the UI snapshot restore
      }
      undone++;
    } catch (e) {
      compensationError = e instanceof Error ? e.message : String(e);
      logger.error("compensation.failed", { workflowId: wf.id, index: s.index, error: compensationError });
      break;
    }
  }
  const start = parseState(wf.startState);
  await appendEvent(db, wf.id, "ui.restore", { state: start });
  await setCurrentState(db, wf.id, start);
  await writeAudit(db, { db, actor, workflowId: wf.id }, { action: "workflow.rollback", entityType: "workflow", entityId: wf.id, details: { undone, reason } });

  if (compensationError) {
    await setStatus(db, ref, "failed", `${reason}. Compensation failed: ${compensationError}`, { error: reason });
  } else {
    await setStatus(db, ref, "rolled_back", `${reason}. Rolled back ${undone} step(s) in reverse order and restored the UI.`, { error: reason });
  }
  return ref.status;
}

// ---------------------------------------------------------------- queries

export async function getWorkflowEvents(db: Db, actor: Actor, id: string, afterSeq = 0): Promise<WorkflowEvent[]> {
  await loadOwned(db, actor, id);
  return listEvents(db, id, afterSeq);
}

export async function getWorkflowStatus(db: Db, id: string): Promise<WorkflowStatus | null> {
  const [wf] = await db.select({ status: workflows.status }).from(workflows).where(eq(workflows.id, id));
  return wf?.status ?? null;
}

/** Action History: own workflows; admins (audit:view) see everyone's. */
export async function listWorkflows(db: Db, actor: Actor, limit = 50) {
  const all = hasPermission(actor, "audit:view");
  const rows = await db
    .select({
      id: workflows.id,
      intent: workflows.intentText,
      status: workflows.status,
      plan: workflows.plan,
      createdAt: workflows.createdAt,
      finishedAt: workflows.finishedAt,
      userName: users.name,
      role: users.role,
    })
    .from(workflows)
    .innerJoin(users, eq(users.id, workflows.userId))
    .where(all ? undefined : eq(workflows.userId, actor.id))
    .orderBy(desc(workflows.createdAt))
    .limit(limit);
  const out = [];
  for (const r of rows) {
    const steps = await getSteps(db, r.id);
    out.push({
      id: r.id,
      intent: r.intent,
      status: r.status,
      goal: (r.plan as StoredPlan).goalLabel,
      userName: r.userName,
      role: r.role,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      steps: steps.map((s) => ({
        index: s.index,
        actionId: s.actionId,
        status: s.status,
        attempts: s.attempts,
        verified: (s.verification as { ok?: boolean } | null)?.ok ?? null,
      })),
    });
  }
  return out;
}
