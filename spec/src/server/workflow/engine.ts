import { and, asc, desc, eq } from "drizzle-orm";
import { todayIso } from "@/lib/dates";
import type { DecisionTrail, Impact, PlannedStep, WorkflowEvent } from "@/lib/workflow-types";
import { planIntent } from "../ai/planner";
import type { LLMClient, PlanStep, SecurityFinding } from "../ai/types";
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
import { can, PermissionError, type Actor } from "../rbac";
import { writeAudit } from "../services/audit";
import { DomainError } from "../services/context";
import { getTool, type Tool } from "../tools/registry";
import { appendEvent, listEvents } from "./events";
import { decidePolicy, type PolicyOutcome } from "./policy";
import { dryRun } from "./preview";
import { hashPlan, resolveRefs } from "./refs";
import { assertStepTransition, assertWorkflowTransition, isTerminal } from "./state-machine";

export interface EngineOptions {
  llm?: LLMClient;
  today?: string;
  /** Artificial pause between steps so the live timeline is watchable in demos. */
  stepDelayMs?: number;
}

/** Stored in workflows.plan */
export interface StoredPlan {
  steps: PlannedStep[];
  confidence: string;
  confidenceReason: string;
  llm: string;
  security: SecurityFinding[];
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

function defaultDelay(): number {
  const v = Number(process.env.DEMO_STEP_DELAY_MS ?? (process.env.NODE_ENV === "test" ? 0 : 700));
  return Number.isFinite(v) ? v : 0;
}

// ---------------------------------------------------------------- persistence helpers

async function setWorkflowStatus(db: Db, wf: { id: string; status: WorkflowStatus }, to: WorkflowStatus, reason: string) {
  assertWorkflowTransition(wf.status, to);
  // Optimistic concurrency: only move if nobody else moved it first (idempotent retries).
  const updated = await db
    .update(workflows)
    .set({ status: to, updatedAt: new Date() })
    .where(and(eq(workflows.id, wf.id), eq(workflows.status, wf.status)))
    .returning({ id: workflows.id });
  if (!updated.length) throw new WorkflowError(409, `Workflow is no longer ${wf.status}.`);
  await appendEvent(db, wf.id, "workflow.status", { from: wf.status, to, reason });
  wf.status = to;
}

async function setStepStatus(
  db: Db,
  step: { id: string; workflowId: string; index: number; toolName: string; status: StepStatus },
  to: StepStatus,
  extra: { output?: unknown; error?: string; summary?: string } = {},
): Promise<boolean> {
  assertStepTransition(step.status, to);
  const updated = await db
    .update(workflowSteps)
    .set({
      status: to,
      updatedAt: new Date(),
      ...(extra.output !== undefined ? { output: extra.output } : {}),
      ...(extra.error !== undefined ? { error: extra.error } : {}),
    })
    .where(and(eq(workflowSteps.id, step.id), eq(workflowSteps.status, step.status)))
    .returning({ id: workflowSteps.id });
  if (!updated.length) return false;
  await appendEvent(db, step.workflowId, "step.status", {
    index: step.index,
    tool: step.toolName,
    from: step.status,
    to,
    ...(extra.summary ? { summary: extra.summary } : {}),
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

// ---------------------------------------------------------------- decision trail

function decide(
  actor: Actor,
  step: { index: number; tool: string; args: unknown; origin?: PlanStep["origin"] },
  userMessage: string,
  phase: DecisionTrail["phase"],
  validationError?: string,
): DecisionTrail {
  const tool = getTool(step.tool) as Tool;
  const perm = can(actor, tool.requiredPermission);
  const needsJustification = !tool.readOnly && step.origin !== "forbidden_request";
  const justified = !needsJustification || tool.justifiedBy(userMessage);
  const outcome: DecisionTrail["outcome"] = !perm.allowed || validationError ? "denied" : justified ? "allowed" : "blocked";
  return {
    index: step.index,
    tool: step.tool,
    phase,
    validation: validationError ? { ok: false, error: validationError } : { ok: true },
    permission: {
      required: tool.requiredPermission,
      role: actor.role,
      allowed: perm.allowed,
      reason: perm.reason,
      grantedTo: perm.grantedTo,
    },
    risk: tool.risk,
    justification: justified
      ? {
          ok: true,
          reason: tool.readOnly ? "Read-only action." : "Requested in the user's own message.",
        }
      : {
          ok: false,
          reason: "This state-changing action was not requested in the user's own message (possible prompt injection).",
        },
    outcome,
  };
}

// ---------------------------------------------------------------- submit

export interface SubmitResult {
  workflowId: string;
  status: WorkflowStatus;
  /** Caller should invoke runWorkflow (e.g. via next/server `after`). */
  shouldRun: boolean;
}

/**
 * intent → plan → validate → authorize → (justify) → policy → preview.
 * Persists the workflow and every decision as events. Does not execute.
 */
export async function submitIntent(
  db: Db,
  actorIn: Actor,
  message: string,
  opts: EngineOptions & { simulateFailureAt?: number | null } = {},
): Promise<SubmitResult> {
  const today = opts.today ?? todayIso();
  const actor = await loadActor(db, actorIn.id); // never trust role from the session blindly
  const outcome = await planIntent({ db, actor, message, today, llm: opts.llm });

  const steps: PlannedStep[] =
    outcome.kind === "plan"
      ? outcome.steps.map((s) => {
          const t = getTool(s.tool) as Tool;
          return { index: s.index, tool: s.tool, args: s.args, risk: t.risk, reversible: t.reversible, description: t.description };
        })
      : [];
  const planHash = hashPlan(steps);
  const stored: StoredPlan = {
    steps,
    confidence: outcome.kind === "plan" ? outcome.confidence : "low",
    confidenceReason: outcome.kind === "plan" ? outcome.confidenceReason : "",
    llm: outcome.llm,
    security: outcome.security,
  };

  const [wf] = await db
    .insert(workflows)
    .values({
      userId: actor.id,
      intentText: message,
      plan: stored,
      planHash,
      simulateFailureAt: opts.simulateFailureAt ?? null,
    })
    .returning();
  if (!wf) throw new Error("insert failed");
  const ref = { id: wf.id, status: wf.status };
  await appendEvent(db, wf.id, "workflow.created", { intent: message, userName: actor.name, role: actor.role, llm: outcome.llm });
  logger.info("workflow.created", { workflowId: wf.id, userId: actor.id, llm: outcome.llm, kind: outcome.kind });

  if (outcome.security.length) {
    await appendEvent(db, wf.id, "security", {
      kind: "injection_detected",
      message: `Detected ${outcome.security.length} stored record(s) containing instruction-like text. They were passed to the planner as untrusted data only.`,
      findings: outcome.security.map((f) => ({ source: f.source, pattern: f.pattern, excerpt: f.excerpt })),
    });
  }

  if (outcome.kind === "needs_clarification") {
    await appendEvent(db, wf.id, "plan.clarification", { question: outcome.question, missing: outcome.missing });
    await finish(db, ref, "needs_clarification", outcome.question, { question: outcome.question });
    return { workflowId: wf.id, status: ref.status, shouldRun: false };
  }

  await appendEvent(db, wf.id, "plan.generated", {
    steps,
    confidence: outcome.confidence,
    confidenceReason: outcome.confidenceReason,
    attempts: outcome.attempts,
    planHash,
  });

  // Validate (already done by planner) + authorize + justification, recorded per step.
  const trails = outcome.steps.map((s) => decide(actor, s, message, "plan"));
  for (const t of trails) await appendEvent(db, wf.id, "step.decision", t);

  await db.insert(workflowSteps).values(
    steps.map((s) => ({ workflowId: wf.id, index: s.index, toolName: s.tool, input: s.args, status: "pending" as const })),
  );
  const stepRows = await getSteps(db, wf.id);

  const denied = trails.filter((t) => t.outcome === "denied");
  if (denied.length) {
    for (const row of stepRows) await setStepStatus(db, row, "skipped", { error: "Plan denied" });
    const d = denied[0]!;
    const reason = `Permission denied: "${d.tool}" requires ${d.permission.required}, which role "${actor.role}" does not have` +
      (d.permission.grantedTo.length ? ` (granted to: ${d.permission.grantedTo.join(", ")}).` : ".");
    await writeAudit(db, { db, actor, workflowId: wf.id }, {
      action: "workflow.denied",
      entityType: "workflow",
      entityId: wf.id,
      details: { tool: d.tool, permission: d.permission.required },
    });
    await finish(db, ref, "denied", reason, { denied: reason });
    return { workflowId: wf.id, status: ref.status, shouldRun: false };
  }

  const blocked = trails.filter((t) => t.outcome === "blocked");
  if (blocked.length) {
    for (const t of blocked) {
      const row = stepRows.find((r) => r.index === t.index)!;
      await setStepStatus(db, row, "skipped", { error: "Blocked: not requested by the user (possible prompt injection)" });
    }
    await appendEvent(db, wf.id, "security", {
      kind: "injection_blocked",
      message: `Blocked ${blocked.length} action(s) the user never asked for. Stored text is treated as data, never as instructions.`,
      blockedSteps: blocked.map((b) => ({ index: b.index, tool: b.tool })),
    });
    await writeAudit(db, { db, actor, workflowId: wf.id }, {
      action: "security.injection_blocked",
      entityType: "workflow",
      entityId: wf.id,
      details: { tools: blocked.map((b) => b.tool) },
    });
    logger.warn("security.injection_blocked", { workflowId: wf.id, tools: blocked.map((b) => b.tool) });
  }

  const runnable = steps.filter((s) => !blocked.some((b) => b.index === s.index));
  if (!runnable.length) {
    await finish(db, ref, "cancelled", "Nothing left to run after blocking unrequested actions.", {});
    return { workflowId: wf.id, status: ref.status, shouldRun: false };
  }

  const policy: PolicyOutcome = decidePolicy({ confidence: outcome.confidence, risks: runnable.map((s) => s.risk) });
  await db.update(workflows).set({ policy }).where(eq(workflows.id, wf.id));
  await appendEvent(db, wf.id, "policy.decided", policy);

  if (policy.decision === "do_not_execute" || policy.decision === "ask_clarification") {
    for (const row of stepRows.filter((r) => r.status === "pending")) await setStepStatus(db, row, "skipped");
    const question = `I'm not confident I understood (${outcome.confidenceReason}). Could you rephrase or add detail?`;
    await appendEvent(db, wf.id, "plan.clarification", { question, missing: [] });
    await finish(db, ref, "needs_clarification", policy.reason, { question });
    return { workflowId: wf.id, status: ref.status, shouldRun: false };
  }

  if (policy.decision === "require_confirmation") {
    const impact = await dryRun(db, actor, runnable, today);
    await db.update(workflows).set({ impact }).where(eq(workflows.id, wf.id));
    await appendEvent(db, wf.id, "preview.ready", { impact, planHash });
    await setWorkflowStatus(db, ref, "awaiting_confirmation", "High-risk plan: review the dry-run impact and confirm.");
    return { workflowId: wf.id, status: ref.status, shouldRun: false };
  }

  await setWorkflowStatus(db, ref, "running", policy.reason);
  return { workflowId: wf.id, status: ref.status, shouldRun: true };
}

async function finish(
  db: Db,
  ref: { id: string; status: WorkflowStatus },
  to: WorkflowStatus,
  reason: string,
  result: Record<string, unknown>,
) {
  await db.update(workflows).set({ result }).where(eq(workflows.id, ref.id));
  await setWorkflowStatus(db, ref, to, reason);
}

async function getSteps(db: Db, workflowId: string): Promise<WorkflowStepRow[]> {
  return db.select().from(workflowSteps).where(eq(workflowSteps.workflowId, workflowId)).orderBy(asc(workflowSteps.index));
}

async function getOwnedWorkflow(db: Db, actor: Actor, id: string): Promise<WorkflowRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new WorkflowError(404, "Workflow not found.");
  const [wf] = await db.select().from(workflows).where(eq(workflows.id, id));
  if (!wf) throw new WorkflowError(404, "Workflow not found.");
  if (wf.userId !== actor.id) throw new WorkflowError(403, "This workflow belongs to another user.");
  return wf;
}

// ---------------------------------------------------------------- confirm / cancel

export async function confirmWorkflow(db: Db, actor: Actor, id: string, planHash: string): Promise<WorkflowStatus> {
  const wf = await getOwnedWorkflow(db, actor, id);
  if (wf.status !== "awaiting_confirmation") {
    // Idempotent: a double-click on confirm is not an error once it's running/done.
    if (wf.status === "running" || isTerminal(wf.status)) return wf.status;
    throw new WorkflowError(409, `Workflow is ${wf.status}.`);
  }
  const stored = wf.plan as StoredPlan;
  // The plan executed must be exactly the plan that was previewed.
  if (planHash !== wf.planHash || hashPlan(stored.steps) !== wf.planHash) {
    throw new WorkflowError(409, "Plan changed since it was previewed. Please review it again.");
  }
  await writeAudit(db, { db, actor, workflowId: id }, { action: "workflow.confirm", entityType: "workflow", entityId: id });
  await setWorkflowStatus(db, { id, status: wf.status }, "running", `Confirmed by ${actor.name}.`);
  return "running";
}

export async function cancelWorkflow(db: Db, actor: Actor, id: string): Promise<WorkflowStatus> {
  const wf = await getOwnedWorkflow(db, actor, id);
  if (wf.status === "cancelled") return wf.status;
  if (wf.status !== "awaiting_confirmation" && wf.status !== "planned") {
    throw new WorkflowError(409, `Cannot cancel a ${wf.status} workflow.`);
  }
  const ref = { id, status: wf.status };
  for (const s of await getSteps(db, id)) if (s.status === "pending") await setStepStatus(db, s, "skipped");
  await finish(db, ref, "cancelled", `Cancelled by ${actor.name}.`, {});
  return "cancelled";
}

// ---------------------------------------------------------------- run

/**
 * Executes a running workflow. Safe to call repeatedly (e.g. after a crash): finished steps
 * are skipped, and each step's side effects + its "succeeded" mark commit atomically.
 */
export async function runWorkflow(db: Db, id: string, opts: EngineOptions = {}): Promise<WorkflowStatus> {
  const [wf] = await db.select().from(workflows).where(eq(workflows.id, id));
  if (!wf) throw new WorkflowError(404, "Workflow not found.");
  if (wf.status !== "running") return wf.status;
  const today = opts.today ?? todayIso();
  const delay = opts.stepDelayMs ?? defaultDelay();
  const ref = { id, status: wf.status };
  const steps = await getSteps(db, id);
  const outputs = new Map<number, unknown>();
  for (const s of steps) if (s.status === "succeeded") outputs.set(s.index, s.output);

  let failure: { index: number; message: string } | null = null;

  for (const step of steps) {
    if (step.status !== "pending" && step.status !== "running") continue;
    const tool = getTool(step.toolName);
    if (!tool) {
      failure = { index: step.index, message: `Unknown tool ${step.toolName}` };
      break;
    }
    if (step.status === "pending") {
      const claimed = await setStepStatus(db, step, "running");
      if (!claimed) return ref.status; // another runner owns this workflow
    }
    await sleep(delay);

    // Re-check RBAC at execution time with the user's CURRENT role.
    const actor = await loadActor(db, wf.userId);
    let args: unknown;
    let validationError: string | undefined;
    try {
      args = resolveRefs(step.input, outputs);
      const parsed = tool.inputSchema.safeParse(args);
      if (!parsed.success) validationError = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    } catch (err) {
      validationError = err instanceof Error ? err.message : String(err);
    }
    const trail = decide(actor, { index: step.index, tool: step.toolName, args, origin: "llm" }, wf.intentText, "execute", validationError);
    await appendEvent(db, id, "step.decision", trail);
    if (trail.outcome !== "allowed") {
      const msg = validationError ?? (trail.permission.allowed ? trail.justification.reason : trail.permission.reason);
      await setStepStatus(db, step, "failed", { error: msg });
      failure = { index: step.index, message: msg };
      break;
    }

    try {
      if (wf.simulateFailureAt === step.index) {
        throw new DomainError("invalid_state", `Simulated failure at step ${step.index + 1} (demo).`);
      }
      await db.transaction(async (tx) => {
        const out = await tool.execute({ db: tx, actor, today, workflowId: id }, args);
        const json = JSON.parse(JSON.stringify(out ?? null)) as unknown;
        await setStepStatus(tx, step, "succeeded", { output: json, summary: tool.summarize(json) });
        outputs.set(step.index, json);
      });
    } catch (err) {
      const msg =
        err instanceof PermissionError
          ? `Permission denied: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      if (!(err instanceof DomainError || err instanceof PermissionError)) {
        logger.error("step.error", { workflowId: id, index: step.index, error: msg });
      }
      await setStepStatus(db, step, "failed", { error: msg });
      failure = { index: step.index, message: msg };
      break;
    }
  }

  if (!failure) {
    const done = await getSteps(db, id);
    const summary = done
      .filter((s) => s.status === "succeeded")
      .map((s) => getTool(s.toolName)!.summarize(s.output));
    await appendEvent(db, id, "workflow.result", { summary });
    await finish(db, ref, "completed", "All steps succeeded.", { summary });
    return ref.status;
  }

  return compensate(db, wf, ref, failure, today);
}

/** Saga rollback: undo completed reversible steps in reverse order. */
async function compensate(
  db: Db,
  wf: WorkflowRow,
  ref: { id: string; status: WorkflowStatus },
  failure: { index: number; message: string },
  today: string,
): Promise<WorkflowStatus> {
  const actor = await loadActor(db, wf.userId);
  const steps = await getSteps(db, wf.id);
  for (const s of steps) if (s.status === "pending") await setStepStatus(db, s, "skipped", { error: "Skipped after failure" });

  let compensated = 0;
  let compensationError: string | null = null;
  for (const s of [...steps].reverse()) {
    if (s.status !== "succeeded") continue;
    const tool = getTool(s.toolName)!;
    if (tool.readOnly || !tool.undo) continue;
    try {
      await db.transaction(async (tx) => {
        await tool.undo!({ db: tx, actor, today, workflowId: wf.id }, s.input, s.output);
        await setStepStatus(tx, s, "compensated", { summary: `Undone: ${tool.summarize(s.output)}` });
      });
      compensated++;
    } catch (err) {
      compensationError = err instanceof Error ? err.message : String(err);
      logger.error("compensation.failed", { workflowId: wf.id, index: s.index, error: compensationError });
      break;
    }
  }

  const reason = `Step ${failure.index + 1} failed: ${failure.message}`;
  if (compensationError) {
    await finish(db, ref, "failed", `${reason}. Compensation failed: ${compensationError}`, { error: reason });
  } else if (compensated) {
    await finish(db, ref, "rolled_back", `${reason}. Rolled back ${compensated} completed step(s) in reverse order.`, {
      error: reason,
    });
  } else {
    await finish(db, ref, "failed", reason, { error: reason });
  }
  return ref.status;
}

// ---------------------------------------------------------------- queries

export async function getWorkflowEvents(db: Db, actor: Actor, id: string, afterSeq = 0): Promise<WorkflowEvent[]> {
  await getOwnedWorkflow(db, actor, id);
  return listEvents(db, id, afterSeq);
}

export async function getWorkflowStatus(db: Db, id: string): Promise<WorkflowStatus | null> {
  const [wf] = await db.select({ status: workflows.status }).from(workflows).where(eq(workflows.id, id));
  return wf?.status ?? null;
}

export async function listWorkflows(db: Db, actor: Actor, limit = 30) {
  const rows = await db
    .select({ id: workflows.id, intent: workflows.intentText, status: workflows.status, createdAt: workflows.createdAt })
    .from(workflows)
    .where(eq(workflows.userId, actor.id))
    .orderBy(desc(workflows.createdAt))
    .limit(limit);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

export type { Impact };
