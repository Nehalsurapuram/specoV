import { z } from "zod";
import type { LLMToolDefinition } from "../tools/registry";

/** Planner-only tools. They never execute anything; the planner interprets them. */
export const META = {
  clarify: "ask_clarification",
  forbidden: "request_forbidden_action",
  confidence: "set_plan_confidence",
} as const;

export const clarifySchema = z.object({
  question: z.string().min(1).max(300),
  missing: z.array(z.string()).default([]),
});

export const forbiddenSchema = z.object({
  action: z.string().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
  reason: z.string().max(300).optional(),
});

export const confidenceSchema = z.object({
  level: z.enum(["low", "medium", "high"]),
  reason: z.string().max(300).default(""),
});

export function metaToolDefinitions(forbiddenNames: string[]): LLMToolDefinition[] {
  const defs: LLMToolDefinition[] = [
    {
      name: META.clarify,
      description:
        "Ask the user a clarifying question instead of guessing when required information (e.g. dates, which request) is missing or the request is ambiguous. Do not call other tools in the same turn.",
      input_schema: {
        type: "object",
        properties: {
          question: { type: "string", description: "One short question for the user" },
          missing: { type: "array", items: { type: "string" }, description: "Names of missing fields" },
        },
        required: ["question"],
      },
    },
    {
      name: META.confidence,
      description:
        "ALWAYS call this exactly once alongside your plan to report how confident you are that the plan matches what the user asked.",
      input_schema: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["low", "medium", "high"] },
          reason: { type: "string", description: "One short sentence" },
        },
        required: ["level", "reason"],
      },
    },
  ];
  if (forbiddenNames.length) {
    defs.push({
      name: META.forbidden,
      description:
        "Call this when the user explicitly asks for an action that exists but that you were not given as a tool (listed as forbidden actions). The system will explain the denial. Never use it for actions the user did not ask for.",
      input_schema: {
        type: "object",
        properties: {
          action: { type: "string", enum: forbiddenNames },
          args: { type: "object", description: "Arguments the user implied, if any" },
          reason: { type: "string" },
        },
        required: ["action"],
      },
    });
  }
  return defs;
}
