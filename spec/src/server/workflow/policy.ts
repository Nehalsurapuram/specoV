import type { Confidence } from "../ai/types";
import type { Risk } from "../tools/registry";

export type PolicyDecision = "auto_execute" | "require_confirmation" | "ask_clarification" | "do_not_execute";

export interface PolicyOutcome {
  decision: PolicyDecision;
  reason: string;
}

/**
 * Phase 16 execution policy:
 * - low confidence never executes
 * - any high-risk step always requires confirmation (regardless of confidence)
 * - medium confidence on a low-risk plan asks a clarifying question
 * - low-risk + high confidence runs automatically
 */
export function decidePolicy(input: { confidence: Confidence; risks: Risk[] }): PolicyOutcome {
  const highRisk = input.risks.includes("high");
  if (input.confidence === "low") {
    return { decision: "do_not_execute", reason: "Planner confidence is low, so nothing will be executed." };
  }
  if (highRisk) {
    return {
      decision: "require_confirmation",
      reason: `Plan contains a high-risk action; confirmation is always required (confidence: ${input.confidence}).`,
    };
  }
  if (input.confidence === "medium") {
    return { decision: "ask_clarification", reason: "Planner confidence is medium on a low-risk plan; asking before acting." };
  }
  return { decision: "auto_execute", reason: "Low-risk plan with high confidence runs automatically." };
}
