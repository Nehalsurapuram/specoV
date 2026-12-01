import type { Role } from "../db/schema";
import type { LLMToolDefinition } from "../tools/registry";

export type JsonPrimitive = string | number | boolean | null;

/** Untrusted stored records, always rendered to the LLM inside delimited <data> blocks. */
export interface DataBlock {
  source: string;
  description: string;
  items: Array<Record<string, JsonPrimitive>>;
}

export interface PlannerContext {
  today: string;
  user: { name: string; role: Role };
  data: DataBlock[];
}

export interface LLMToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface LLMPlanResponse {
  toolCalls: LLMToolCall[];
  text: string;
  refused?: boolean;
  /** Provider-specific transcript needed to continue the conversation on retry. */
  raw?: unknown;
}

export interface LLMPlanRequest {
  message: string;
  context: PlannerContext;
  /** Tools the user is permitted to call, plus planner meta-tools. */
  tools: LLMToolDefinition[];
  /** Actions that exist but the user may NOT perform (names + descriptions only). */
  forbiddenActions: Array<{ name: string; description: string }>;
  retry?: {
    previous: LLMPlanResponse;
    errors: Array<{ toolCallId: string; error: string }>;
  };
}

export interface LLMClient {
  readonly name: string;
  plan(req: LLMPlanRequest): Promise<LLMPlanResponse>;
}

export type Confidence = "low" | "medium" | "high";

export interface PlanStep {
  index: number;
  tool: string;
  args: Record<string, unknown>;
  /** "forbidden_request": the user asked for an action they lack permission for. */
  origin: "llm" | "forbidden_request";
}

export interface SecurityFinding {
  kind: "prompt_injection";
  source: string;
  recordId: string | null;
  excerpt: string;
  pattern: string;
}

export interface StepValidation {
  index: number;
  tool: string;
  ok: boolean;
  error?: string;
}

export type PlannerOutcome =
  | {
      kind: "plan";
      steps: PlanStep[];
      confidence: Confidence;
      confidenceReason: string;
      validation: StepValidation[];
      attempts: number;
      llm: string;
      security: SecurityFinding[];
    }
  | {
      kind: "needs_clarification";
      question: string;
      missing: string[];
      attempts: number;
      llm: string;
      security: SecurityFinding[];
    };
