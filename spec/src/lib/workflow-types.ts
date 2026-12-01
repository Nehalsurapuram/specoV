/** Event contract shared by the engine (writer) and the UI timeline / replay (readers). */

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

export type StepStatus = "pending" | "running" | "succeeded" | "failed" | "skipped" | "compensated";
export type Role = "employee" | "manager" | "admin";

export interface PlannedStep {
  index: number;
  tool: string;
  args: Record<string, unknown>;
  risk: "low" | "high";
  reversible: boolean;
  description: string;
}

/** Phase 12: why a step was allowed, denied or blocked. Never contains other users' private data. */
export interface DecisionTrail {
  index: number;
  tool: string;
  phase: "plan" | "execute";
  validation: { ok: boolean; error?: string };
  permission: {
    required: string;
    role: Role;
    allowed: boolean;
    reason: string;
    grantedTo: Role[];
  };
  risk: "low" | "high";
  justification: { ok: boolean; reason: string };
  outcome: "allowed" | "denied" | "blocked";
}

export interface ImpactBalance {
  employee: string;
  type: string;
  before: number;
  after: number;
}
export interface ImpactRequest {
  employee: string;
  dates: string;
  from: string | null;
  to: string | null;
}
export interface Impact {
  balances: ImpactBalance[];
  requests: ImpactRequest[];
  notifications: Array<{ to: string; message: string }>;
  steps: Array<{ index: number; tool: string; summary?: string; error?: string }>;
}

export interface SecurityEventPayload {
  kind: "injection_detected" | "injection_blocked";
  message: string;
  findings?: Array<{ source: string; pattern: string; excerpt: string }>;
  blockedSteps?: Array<{ index: number; tool: string }>;
}

type E<T extends string, P> = { seq: number; type: T; payload: P; at: string };

export type WorkflowEvent =
  | E<"workflow.created", { intent: string; userName: string; role: Role; llm: string }>
  | E<"plan.generated", { steps: PlannedStep[]; confidence: string; confidenceReason: string; attempts: number; planHash: string }>
  | E<"plan.clarification", { question: string; missing: string[] }>
  | E<"step.decision", DecisionTrail>
  | E<"security", SecurityEventPayload>
  | E<"policy.decided", { decision: string; reason: string }>
  | E<"preview.ready", { impact: Impact; planHash: string }>
  | E<"workflow.status", { from: WorkflowStatus | null; to: WorkflowStatus; reason: string }>
  | E<"step.status", { index: number; tool: string; from: StepStatus; to: StepStatus; summary?: string; error?: string }>
  | E<"workflow.result", { summary: string[] }>;

export const TERMINAL: ReadonlySet<WorkflowStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
  "rolled_back",
  "denied",
  "needs_clarification",
]);

/** Folded view of a workflow, rebuilt purely from its events (used by live view and replay). */
export interface WorkflowState {
  id: string;
  intent: string;
  status: WorkflowStatus;
  llm?: string;
  steps: Array<PlannedStep & { status: StepStatus; summary?: string; error?: string }>;
  decisions: DecisionTrail[];
  security: SecurityEventPayload[];
  policy?: { decision: string; reason: string };
  confidence?: { level: string; reason: string };
  impact?: Impact;
  planHash?: string;
  clarification?: { question: string; missing: string[] };
  result?: string[];
  statusReason?: string;
  lastSeq: number;
}

export function emptyState(id: string): WorkflowState {
  return { id, intent: "", status: "planned", steps: [], decisions: [], security: [], lastSeq: 0 };
}

export function applyEvent(s: WorkflowState, e: WorkflowEvent): WorkflowState {
  if (e.seq <= s.lastSeq) return s;
  const next: WorkflowState = { ...s, lastSeq: e.seq };
  switch (e.type) {
    case "workflow.created":
      return { ...next, intent: e.payload.intent, llm: e.payload.llm };
    case "plan.generated":
      return {
        ...next,
        steps: e.payload.steps.map((st) => ({ ...st, status: "pending" as const })),
        confidence: { level: e.payload.confidence, reason: e.payload.confidenceReason },
        planHash: e.payload.planHash,
      };
    case "plan.clarification":
      return { ...next, clarification: e.payload };
    case "step.decision":
      return {
        ...next,
        decisions: [...s.decisions.filter((d) => !(d.index === e.payload.index && d.phase === e.payload.phase)), e.payload],
      };
    case "security":
      return { ...next, security: [...s.security, e.payload] };
    case "policy.decided":
      return { ...next, policy: e.payload };
    case "preview.ready":
      return { ...next, impact: e.payload.impact, planHash: e.payload.planHash };
    case "workflow.status":
      return { ...next, status: e.payload.to, statusReason: e.payload.reason };
    case "step.status":
      return {
        ...next,
        steps: s.steps.map((st) =>
          st.index === e.payload.index
            ? { ...st, status: e.payload.to, summary: e.payload.summary ?? st.summary, error: e.payload.error ?? st.error }
            : st,
        ),
      };
    case "workflow.result":
      return { ...next, result: e.payload.summary };
  }
}
