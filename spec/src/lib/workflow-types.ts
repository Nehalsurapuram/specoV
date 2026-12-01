import { applyAction } from "./actions/graph";
import type { AppState, Role } from "./app-state";

/** Event contract shared by the engine (writer) and the live timeline / replay (readers). */

export type WorkflowStatus =
  | "planned"
  | "awaiting_confirmation"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "rolled_back"
  | "denied"
  | "needs_clarification";

export type StepStatus = "pending" | "running" | "verifying" | "succeeded" | "failed" | "skipped" | "compensated";

export interface PlannedStep {
  index: number;
  actionId: string;
  kind: "ui" | "data";
  params: Record<string, unknown>;
  description: string;
  risk: "low" | "high";
  reversible: boolean;
  permission: string;
  manual: number;
}

/** Phase 14: why the engine did (or refused) each step. Never includes other users' data. */
export interface DecisionTrail {
  index: number;
  actionId: string;
  goal: string;
  whyPath: string;
  precondition: { ok: boolean; reason: string };
  permission: { required: string; role: Role; allowed: boolean; reason: string; grantedTo: Role[] };
  risk: "low" | "high";
  outcome: "allowed" | "denied";
}

export interface ReportPreviewView {
  type: string;
  range: { start: string; end: string };
  rowCount: number;
  columns: string[];
  redactedColumns: string[];
  estimatedBytes: number;
  totals: Record<string, number>;
}

export interface SecurityPayload {
  kind: "injection_detected" | "injection_blocked";
  message: string;
  findings?: Array<{ source: string; pattern: string; excerpt: string }>;
  rejectedGoals?: string[];
}

export type RecoveryRung = "retry" | "replan" | "clarify" | "rollback";

type E<T extends string, P> = { seq: number; type: T; payload: P; at: string };

export type WorkflowEvent =
  | E<"workflow.created", { intent: string; userName: string; role: Role; llm: string; startState: AppState }>
  | E<"goal.extracted", { goal: Record<string, unknown>; label: string; attempts: number }>
  | E<"intent.clarification", { question: string; missing: string[] }>
  | E<"security", SecurityPayload>
  | E<
      "plan.generated",
      {
        version: number;
        reason: string;
        steps: PlannedStep[];
        explored: number;
        optimalPaths: number;
        manualInteractions: number;
        planHash: string;
      }
    >
  | E<"plan.denied", { missing: Array<{ permission: string; actionId: string; grantedTo: Role[] }>; wouldBe: PlannedStep[] }>
  | E<"preview.ready", { previews: Array<{ index: number; actionId: string; preview: ReportPreviewView }>; planHash: string }>
  | E<"workflow.status", { from: WorkflowStatus | null; to: WorkflowStatus; reason: string }>
  | E<"step.decision", DecisionTrail>
  | E<"step.status", { index: number; actionId: string; from: StepStatus; to: StepStatus; error?: string }>
  | E<"step.ui_request", { index: number; actionId: string; params: Record<string, unknown>; target: string; attempt: number }>
  | E<"step.result", { index: number; actionId: string; output: unknown; summary: string }>
  | E<"step.verification", { index: number; actionId: string; ok: boolean; expected: string; observed: string; attempt: number }>
  | E<"step.retry", { index: number; actionId: string; attempt: number; error: string; backoffMs: number }>
  | E<"recovery", { rung: RecoveryRung; message: string }>
  | E<"ui.restore", { state: AppState }>
  | E<"workflow.result", { summary: string[]; actions: number; manualInteractions: number }>;

export const TERMINAL: ReadonlySet<WorkflowStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
  "rolled_back",
  "denied",
  "needs_clarification",
]);

export interface StepView extends PlannedStep {
  status: StepStatus;
  attempts: number;
  error?: string;
  summary?: string;
  verification?: { ok: boolean; expected: string; observed: string };
}

/** Folded view of a workflow, rebuilt purely from its events (live view AND replay). */
export interface WorkflowState {
  id: string;
  intent: string;
  status: WorkflowStatus;
  statusReason?: string;
  /** When the current status was reached (ISO) — e.g. for the 60s undo countdown. */
  statusAt?: string;
  llm?: string;
  goal?: { label: string; params: Record<string, unknown> };
  steps: StepView[];
  plan?: { version: number; explored: number; optimalPaths: number; manualInteractions: number; planHash: string };
  decisions: DecisionTrail[];
  security: SecurityPayload[];
  denial?: { missing: Array<{ permission: string; actionId: string; grantedTo: Role[] }>; wouldBe: PlannedStep[] };
  previews?: Array<{ index: number; actionId: string; preview: ReportPreviewView }>;
  clarification?: { question: string; missing: string[] };
  recovery: Array<{ rung: RecoveryRung; message: string }>;
  result?: { summary: string[]; actions: number; manualInteractions: number };
  /** UI state as of the last folded event (for replay). */
  ui: AppState | null;
  pendingUi: Record<number, { actionId: string; params: Record<string, unknown> }>;
  lastSeq: number;
}

export function emptyState(id: string): WorkflowState {
  return { id, intent: "", status: "planned", steps: [], decisions: [], security: [], recovery: [], ui: null, pendingUi: {}, lastSeq: 0 };
}

function patchStep(s: WorkflowState, index: number, f: (st: StepView) => StepView): StepView[] {
  return s.steps.map((st) => (st.index === index ? f(st) : st));
}

function safeApply(ui: AppState | null, actionId: string, params: unknown, output?: unknown): AppState | null {
  if (!ui) return ui;
  try {
    return applyAction(ui, actionId, params, output);
  } catch {
    return ui;
  }
}

export function applyEvent(s: WorkflowState, e: WorkflowEvent): WorkflowState {
  if (e.seq <= s.lastSeq) return s;
  const n: WorkflowState = { ...s, lastSeq: e.seq };
  switch (e.type) {
    case "workflow.created":
      return { ...n, intent: e.payload.intent, llm: e.payload.llm, ui: e.payload.startState };
    case "goal.extracted":
      return { ...n, goal: { label: e.payload.label, params: e.payload.goal } };
    case "intent.clarification":
      return { ...n, clarification: e.payload };
    case "security":
      return { ...n, security: [...s.security, e.payload] };
    case "plan.generated": {
      const kept = s.steps.filter((st) => st.index < (e.payload.steps[0]?.index ?? Infinity));
      return {
        ...n,
        steps: [...kept, ...e.payload.steps.map((st) => ({ ...st, status: "pending" as const, attempts: 0 }))],
        plan: {
          version: e.payload.version,
          explored: e.payload.explored,
          optimalPaths: e.payload.optimalPaths,
          manualInteractions: e.payload.manualInteractions,
          planHash: e.payload.planHash,
        },
      };
    }
    case "plan.denied":
      return { ...n, denial: e.payload };
    case "preview.ready":
      return { ...n, previews: e.payload.previews };
    case "workflow.status":
      return { ...n, status: e.payload.to, statusReason: e.payload.reason, statusAt: e.at };
    case "step.decision":
      return { ...n, decisions: [...s.decisions.filter((d) => d.index !== e.payload.index), e.payload] };
    case "step.status":
      return {
        ...n,
        steps: patchStep(s, e.payload.index, (st) => ({ ...st, status: e.payload.to, error: e.payload.error ?? st.error })),
      };
    case "step.ui_request":
      return {
        ...n,
        steps: patchStep(s, e.payload.index, (st) => ({ ...st, attempts: e.payload.attempt })),
        pendingUi: { ...s.pendingUi, [e.payload.index]: { actionId: e.payload.actionId, params: e.payload.params } },
      };
    case "step.result":
      return {
        ...n,
        steps: patchStep(s, e.payload.index, (st) => ({ ...st, summary: e.payload.summary })),
        ui: safeApply(s.ui, e.payload.actionId, s.steps.find((x) => x.index === e.payload.index)?.params ?? {}, e.payload.output),
      };
    case "step.verification": {
      const pending = s.pendingUi[e.payload.index];
      const ui = e.payload.ok && pending ? safeApply(s.ui, pending.actionId, pending.params) : s.ui;
      return {
        ...n,
        ui,
        steps: patchStep(s, e.payload.index, (st) => ({
          ...st,
          attempts: Math.max(st.attempts, e.payload.attempt),
          verification: { ok: e.payload.ok, expected: e.payload.expected, observed: e.payload.observed },
        })),
      };
    }
    case "step.retry":
      return { ...n, steps: patchStep(s, e.payload.index, (st) => ({ ...st, attempts: e.payload.attempt, error: e.payload.error })) };
    case "recovery":
      return { ...n, recovery: [...s.recovery, e.payload] };
    case "ui.restore":
      return { ...n, ui: e.payload.state };
    case "workflow.result":
      return { ...n, result: e.payload };
  }
}
