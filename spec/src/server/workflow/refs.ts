import { createHash } from "node:crypto";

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

/** Hash of the exact plan the user previewed; confirm must present the same hash. */
export function hashPlan(steps: ReadonlyArray<{ index: number; actionId: string; params: unknown }>): string {
  const canonical = stableStringify(steps.map((s) => ({ index: s.index, actionId: s.actionId, params: s.params })));
  return createHash("sha256").update(canonical).digest("hex");
}
