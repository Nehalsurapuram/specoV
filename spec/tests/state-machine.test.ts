import { describe, expect, it } from "vitest";
import {
  ALL_STEP_STATUSES,
  ALL_WORKFLOW_STATUSES,
  assertStepTransition,
  assertWorkflowTransition,
  canTransitionStep,
  canTransitionWorkflow,
  IllegalTransitionError,
  isTerminal,
} from "@/server/workflow/state-machine";

const LEGAL_WF = new Set([
  "planned>awaiting_confirmation",
  "planned>running",
  "planned>completed",
  "planned>cancelled",
  "planned>denied",
  "planned>needs_clarification",
  "awaiting_confirmation>running",
  "awaiting_confirmation>cancelled",
  "running>completed",
  "running>failed",
  "running>rolled_back",
  "running>needs_clarification",
  "completed>rolled_back",
]);

const LEGAL_STEP = new Set([
  "pending>running",
  "pending>skipped",
  "running>verifying",
  "running>failed",
  "verifying>succeeded",
  "verifying>running",
  "verifying>failed",
  "succeeded>compensated",
]);

describe("workflow transitions (exhaustive)", () => {
  for (const from of ALL_WORKFLOW_STATUSES) {
    for (const to of ALL_WORKFLOW_STATUSES) {
      const legal = LEGAL_WF.has(`${from}>${to}`);
      it(`${from} -> ${to} is ${legal ? "legal" : "illegal"}`, () => {
        expect(canTransitionWorkflow(from, to)).toBe(legal);
        if (legal) expect(() => assertWorkflowTransition(from, to)).not.toThrow();
        else expect(() => assertWorkflowTransition(from, to)).toThrow(IllegalTransitionError);
      });
    }
  }
  it("terminal states", () => {
    for (const s of ["completed", "failed", "cancelled", "rolled_back", "denied", "needs_clarification"] as const) {
      expect(isTerminal(s)).toBe(true);
    }
    expect(isTerminal("running")).toBe(false);
    expect(isTerminal("awaiting_confirmation")).toBe(false);
  });
});

describe("step transitions (exhaustive)", () => {
  for (const from of ALL_STEP_STATUSES) {
    for (const to of ALL_STEP_STATUSES) {
      const legal = LEGAL_STEP.has(`${from}>${to}`);
      it(`${from} -> ${to} is ${legal ? "legal" : "illegal"}`, () => {
        expect(canTransitionStep(from, to)).toBe(legal);
        if (legal) expect(() => assertStepTransition(from, to)).not.toThrow();
        else expect(() => assertStepTransition(from, to)).toThrow(IllegalTransitionError);
      });
    }
  }
});
