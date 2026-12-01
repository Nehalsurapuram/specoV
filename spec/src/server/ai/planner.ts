import type { z } from "zod";
import type { Db } from "../db/client";
import { hasPermission, type Actor } from "../rbac";
import { getTool, registryToLLMTools, tools } from "../tools/registry";
import { buildPlannerContext } from "./context";
import { detectInjection } from "./injection";
import { getLLM } from "./llm";
import { clarifySchema, confidenceSchema, forbiddenSchema, META, metaToolDefinitions } from "./meta-tools";
import type {
  Confidence,
  LLMClient,
  LLMPlanRequest,
  LLMPlanResponse,
  PlannerOutcome,
  PlanStep,
  StepValidation,
} from "./types";

export const MAX_STEPS = 10;
export const REF_PATTERN = /^\$steps\.(\d+)\.output((?:\.[A-Za-z0-9_]+)*)$/;

function valueAt(obj: unknown, path: ReadonlyArray<PropertyKey>): unknown {
  let cur: unknown = obj;
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<PropertyKey, unknown>)[key];
  }
  return cur;
}

/**
 * Validates args against the tool's Zod schema, tolerating `$steps.N.output.x` references
 * to EARLIER steps (they are resolved and re-validated at execution time).
 */
export function validateArgs(schema: z.ZodType, args: unknown, stepIndex: number): string | null {
  const res = schema.safeParse(args);
  if (res.success) return null;
  const real = res.error.issues.filter((issue) => {
    const v = valueAt(args, issue.path);
    if (typeof v !== "string") return true;
    const m = REF_PATTERN.exec(v);
    return !(m && Number(m[1]) < stepIndex);
  });
  if (!real.length) return null;
  return real.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
}

interface Interpreted {
  steps: Array<PlanStep & { callId: string }>;
  clarify: { question: string; missing: string[] } | null;
  confidence: { level: Confidence; reason: string } | null;
  errors: Array<{ toolCallId: string; error: string }>;
  validation: StepValidation[];
}

function interpret(resp: LLMPlanResponse): Interpreted {
  const out: Interpreted = { steps: [], clarify: null, confidence: null, errors: [], validation: [] };
  for (const c of resp.toolCalls) {
    if (c.name === META.clarify) {
      const p = clarifySchema.safeParse(c.input);
      out.clarify = p.success ? p.data : { question: "Could you clarify what you'd like to do?", missing: [] };
      continue;
    }
    if (c.name === META.confidence) {
      const p = confidenceSchema.safeParse(c.input);
      if (p.success) out.confidence = p.data;
      continue;
    }
    const index = out.steps.length;
    if (c.name === META.forbidden) {
      const p = forbiddenSchema.safeParse(c.input);
      if (!p.success || !getTool(p.data.action)) {
        out.errors.push({ toolCallId: c.id, error: "request_forbidden_action.action must be a forbidden action name" });
        continue;
      }
      // Kept in the plan so the code (not the LLM) issues the denial, with an explanation.
      out.steps.push({ index, tool: p.data.action, args: p.data.args, origin: "forbidden_request", callId: c.id });
      out.validation.push({ index, tool: p.data.action, ok: true });
      continue;
    }
    const tool = getTool(c.name);
    if (!tool) {
      out.errors.push({ toolCallId: c.id, error: `Unknown tool "${c.name}"` });
      continue;
    }
    const args = (c.input && typeof c.input === "object" ? c.input : {}) as Record<string, unknown>;
    const error = validateArgs(tool.inputSchema, args, index);
    if (error) {
      out.errors.push({ toolCallId: c.id, error });
      continue;
    }
    out.steps.push({ index, tool: c.name, args, origin: "llm", callId: c.id });
    out.validation.push({ index, tool: c.name, ok: true });
  }
  return out;
}

export interface PlanIntentInput {
  db: Db;
  actor: Actor;
  message: string;
  today: string;
  llm?: LLMClient;
}

export async function planIntent(input: PlanIntentInput): Promise<PlannerOutcome> {
  const llm = input.llm ?? getLLM();
  const context = await buildPlannerContext(input.db, input.actor, input.today);
  const security = detectInjection(context.data);

  const permitted = tools.filter((t) => hasPermission(input.actor, t.requiredPermission));
  const forbidden = tools.filter((t) => !hasPermission(input.actor, t.requiredPermission));
  const req: LLMPlanRequest = {
    message: input.message,
    context,
    tools: [...registryToLLMTools(permitted), ...metaToolDefinitions(forbidden.map((t) => t.name))],
    forbiddenActions: forbidden.map((t) => ({ name: t.name, description: t.description })),
  };

  const base = { llm: llm.name, security };
  let attempts = 0;
  let resp: LLMPlanResponse;
  let result: Interpreted;
  for (;;) {
    attempts += 1;
    resp = await llm.plan(req);
    if (resp.refused) {
      return { ...base, kind: "needs_clarification", question: "I can't help with that request.", missing: [], attempts };
    }
    result = interpret(resp);
    if (!result.errors.length || attempts >= 2) break;
    // One retry with the validation errors fed back to the model.
    req.retry = { previous: resp, errors: result.errors };
  }

  if (result.clarify) {
    return { ...base, kind: "needs_clarification", question: result.clarify.question, missing: result.clarify.missing, attempts };
  }
  if (result.errors.length) {
    return {
      ...base,
      kind: "needs_clarification",
      question: `I couldn't build a valid plan (${result.errors[0]!.error}). Could you rephrase with the exact details?`,
      missing: [],
      attempts,
    };
  }
  if (!result.steps.length) {
    return {
      ...base,
      kind: "needs_clarification",
      question: resp.text.trim() || "I'm not sure what you'd like to do. Could you rephrase?",
      missing: [],
      attempts,
    };
  }
  if (result.steps.length > MAX_STEPS) {
    return { ...base, kind: "needs_clarification", question: `That's more than ${MAX_STEPS} actions; please split it up.`, missing: [], attempts };
  }
  return {
    ...base,
    kind: "plan",
    steps: result.steps.map(({ callId: _c, ...s }) => s),
    confidence: result.confidence?.level ?? "high",
    confidenceReason: result.confidence?.reason ?? "Planner did not report confidence; defaulted to high.",
    validation: result.validation,
    attempts,
  };
}
