import type { AppState, Role } from "@/lib/app-state";
import type { Goal, GoalType } from "@/lib/goals";

export type JsonPrimitive = string | number | boolean | null;

/** Stored records, always rendered to the LLM inside delimited, escaped <data> blocks. */
export interface DataBlock {
  source: string;
  description: string;
  trust: "app" | "untrusted";
  items: Array<Record<string, JsonPrimitive>>;
}

export interface IntentContext {
  today: string;
  user: { name: string; role: Role };
  /** Compact snapshot of the live UI state (for resolving "these", "this payment"). */
  state: Pick<AppState, "route" | "selection" | "openPaymentId" | "dateRange" | "reportDraft" | "filters">;
  data: DataBlock[];
}

export interface LLMToolDefinition {
  name: string;
  description: string;
  input_schema: { type: "object"; [k: string]: unknown };
}

export interface LLMToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface LLMResponse {
  toolCalls: LLMToolCall[];
  text: string;
  refused?: boolean;
  /** Provider transcript needed to continue the conversation on retry. */
  raw?: unknown;
}

export interface IntentRequest {
  message: string;
  context: IntentContext;
  /** Goal tools this role may attempt + meta tools. */
  tools: LLMToolDefinition[];
  /** Goals that exist but this role can't attempt. */
  unavailableGoals: Array<{ tool: string; description: string }>;
  retry?: { previous: LLMResponse; errors: Array<{ toolCallId: string; error: string }> };
}

export interface LLMClient {
  readonly name: string;
  extract(req: IntentRequest): Promise<LLMResponse>;
}

export interface SecurityFinding {
  source: string;
  recordId: string | null;
  excerpt: string;
  pattern: string;
}

interface Common {
  attempts: number;
  llm: string;
  security: SecurityFinding[];
  /** Goals the model proposed that the user's own message did not justify (likely injection). */
  rejected: Array<{ goal: GoalType; reason: string }>;
}

export type IntentOutcome =
  | (Common & { kind: "goal"; goal: Goal })
  | (Common & { kind: "unavailable"; goalType: GoalType; goal: Goal | null })
  | (Common & { kind: "needs_clarification"; question: string; missing: string[] });
