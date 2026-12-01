import type { StepStatus, WorkflowStatus } from "../db/schema";

export const WORKFLOW_TRANSITIONS: Record<WorkflowStatus, readonly WorkflowStatus[]> = {
  planned: ["awaiting_confirmation", "running", "completed", "cancelled", "denied", "needs_clarification"],
  awaiting_confirmation: ["running", "cancelled"],
  running: ["completed", "failed", "rolled_back", "needs_clarification"],
  completed: ["rolled_back"], // 60-second undo
  failed: [],
  cancelled: [],
  rolled_back: [],
  denied: [],
  needs_clarification: [],
};

export const STEP_TRANSITIONS: Record<StepStatus, readonly StepStatus[]> = {
  pending: ["running", "skipped"],
  running: ["verifying", "failed"],
  verifying: ["succeeded", "running", "failed"], // running = retry after a failed verification
  succeeded: ["compensated"],
  failed: [],
  skipped: [],
  compensated: [],
};

export const ALL_WORKFLOW_STATUSES = Object.keys(WORKFLOW_TRANSITIONS) as WorkflowStatus[];
export const ALL_STEP_STATUSES = Object.keys(STEP_TRANSITIONS) as StepStatus[];

export class IllegalTransitionError extends Error {
  constructor(
    public readonly kind: "workflow" | "step",
    public readonly from: string,
    public readonly to: string,
  ) {
    super(`Illegal ${kind} transition ${from} -> ${to}`);
    this.name = "IllegalTransitionError";
  }
}

export function canTransitionWorkflow(from: WorkflowStatus, to: WorkflowStatus): boolean {
  return WORKFLOW_TRANSITIONS[from].includes(to);
}

export function canTransitionStep(from: StepStatus, to: StepStatus): boolean {
  return STEP_TRANSITIONS[from].includes(to);
}

export function assertWorkflowTransition(from: WorkflowStatus, to: WorkflowStatus): void {
  if (!canTransitionWorkflow(from, to)) throw new IllegalTransitionError("workflow", from, to);
}

export function assertStepTransition(from: StepStatus, to: StepStatus): void {
  if (!canTransitionStep(from, to)) throw new IllegalTransitionError("step", from, to);
}

/** Terminal = no further automatic progress (completed can still be undone by the user). */
export function isTerminal(status: WorkflowStatus): boolean {
  return status === "completed" || WORKFLOW_TRANSITIONS[status].length === 0;
}
