import { createHash } from "node:crypto";
import { REF_PATTERN } from "../ai/planner";

/** Replaces "$steps.N.output.path" strings with values from earlier step outputs. */
export function resolveRefs(value: unknown, outputs: ReadonlyMap<number, unknown>): unknown {
  if (typeof value === "string") {
    const m = REF_PATTERN.exec(value);
    if (!m) return value;
    const idx = Number(m[1]);
    if (!outputs.has(idx)) throw new Error(`Reference ${value} points to a step without output.`);
    let cur: unknown = outputs.get(idx);
    for (const key of (m[2] ?? "").split(".").filter(Boolean)) {
      if (cur === null || typeof cur !== "object") throw new Error(`Reference ${value} could not be resolved.`);
      cur = (cur as Record<string, unknown>)[key];
    }
    if (cur === undefined) throw new Error(`Reference ${value} resolved to nothing.`);
    return cur;
  }
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, outputs));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveRefs(v, outputs)]));
  }
  return value;
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function hashPlan(steps: ReadonlyArray<{ index: number; tool: string; args: unknown }>): string {
  const canonical = stableStringify(steps.map((s) => ({ index: s.index, tool: s.tool, args: s.args })));
  return createHash("sha256").update(canonical).digest("hex");
}
