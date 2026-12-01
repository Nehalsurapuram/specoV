import { z } from "zod";
import type { Permission } from "@/server/rbac";
import { ISO_DATE } from "./dates";
import { REPORT_TYPES, sameRange, sameSet, type AppState } from "./app-state";

/**
 * Goal catalog. The LLM only ever picks ONE of these plus its parameters; the deterministic
 * planner finds the path. Each goal is a target-state predicate.
 */
export const goalSchemas = {
  COMPARE_PRODUCTS: z.strictObject({
    productIds: z.array(z.string().regex(/^prd_\d+$/)).min(2).max(4).describe("2-4 product ids, e.g. prd_03"),
  }),
  DIAGNOSE_PAYMENT: z.strictObject({
    paymentId: z.string().regex(/^pay_\d+$/).describe("Payment id, e.g. pay_1042"),
  }),
  OPEN_PAYMENT: z.strictObject({
    paymentId: z.string().regex(/^pay_\d+$/),
  }),
  FIND_PAYMENTS: z.strictObject({
    status: z.enum(["succeeded", "failed", "pending", "refunded"]).optional(),
    method: z.enum(["card", "wallet", "bank_transfer"]).optional(),
    start: z.string().regex(ISO_DATE).optional(),
    end: z.string().regex(ISO_DATE).optional(),
  }),
  PREPARE_REPORT: z.strictObject({
    reportType: z.enum(REPORT_TYPES).default("payments_summary"),
    start: z.string().regex(ISO_DATE).describe("Inclusive range start, YYYY-MM-DD"),
    end: z.string().regex(ISO_DATE).describe("Inclusive range end, YYYY-MM-DD"),
    export: z.boolean().default(true).describe("Also export the generated report to CSV"),
  }),
} as const;

export type GoalType = keyof typeof goalSchemas;
export const GOAL_TYPES = Object.keys(goalSchemas) as GoalType[];

export type Goal = {
  [K in GoalType]: { type: K } & z.infer<(typeof goalSchemas)[K]>;
}[GoalType];

export interface GoalDef {
  type: GoalType;
  /** Tool name exposed to the LLM. */
  tool: string;
  description: string;
  /** Minimum permission to even attempt the goal (offered to the LLM only if held). */
  attemptPermission: Permission;
  /** Is the goal achieved in this state? */
  satisfied: (s: AppState, g: Goal) => boolean;
  /** Injection guard: the user's OWN message must plausibly ask for this goal. */
  justifiedBy: (message: string) => boolean;
  label: (g: Goal) => string;
}

const kw = (re: RegExp) => (m: string) => re.test(m);

export const GOALS: Record<GoalType, GoalDef> = {
  COMPARE_PRODUCTS: {
    type: "COMPARE_PRODUCTS",
    tool: "goal_compare_products",
    description:
      "Show a side-by-side spec comparison of 2-4 products. 'these'/'the selected' products means the current selection.",
    attemptPermission: "product:view",
    satisfied: (s, g) => g.type === "COMPARE_PRODUCTS" && s.route === "/compare" && sameSet(s.compareIds, g.productIds),
    justifiedBy: kw(/\b(compare|comparison|versus|vs\.?|side[- ]by[- ]side|difference)\b/i),
    label: (g) => (g.type === "COMPARE_PRODUCTS" ? `Compare ${g.productIds.join(", ")}` : ""),
  },
  DIAGNOSE_PAYMENT: {
    type: "DIAGNOSE_PAYMENT",
    tool: "goal_diagnose_payment",
    description:
      "Find out why a payment failed: open it, open its event log and run the failure diagnosis. 'this payment' means the currently open payment.",
    attemptPermission: "payment:diagnose",
    satisfied: (s, g) =>
      g.type === "DIAGNOSE_PAYMENT" &&
      s.route === `/payments/${g.paymentId}` &&
      s.openPanel === "diagnosis" &&
      s.diagnosis?.paymentId === g.paymentId,
    justifiedBy: kw(/\b(why|diagnos\w*|fail\w*|declin\w*|root cause|what happened|investigat\w*|debug|error)\b/i),
    label: (g) => (g.type === "DIAGNOSE_PAYMENT" ? `Diagnose ${g.paymentId}` : ""),
  },
  OPEN_PAYMENT: {
    type: "OPEN_PAYMENT",
    tool: "goal_open_payment",
    description: "Open a payment's detail page.",
    attemptPermission: "payment:view",
    satisfied: (s, g) => g.type === "OPEN_PAYMENT" && s.route === `/payments/${g.paymentId}`,
    justifiedBy: kw(/\b(open|show|view|go to|pull up|see|look at|display)\b/i),
    label: (g) => (g.type === "OPEN_PAYMENT" ? `Open ${g.paymentId}` : ""),
  },
  FIND_PAYMENTS: {
    type: "FIND_PAYMENTS",
    tool: "goal_find_payments",
    description: "Show the payments list filtered by status, method and/or date range.",
    attemptPermission: "payment:view",
    satisfied: (s, g) => {
      if (g.type !== "FIND_PAYMENTS" || s.route !== "/payments") return false;
      if ((g.status ?? null) !== s.filters.status) return false;
      if ((g.method ?? null) !== s.filters.method) return false;
      if (g.start && g.end) return sameRange(s.dateRange, { start: g.start, end: g.end });
      return true;
    },
    justifiedBy: kw(/\b(show|find|list|filter|which|all|see|view|get)\b/i),
    label: (g) =>
      g.type === "FIND_PAYMENTS"
        ? `Find ${[g.status, g.method].filter(Boolean).join(" ") || "all"} payments${g.start ? ` ${g.start}..${g.end}` : ""}`
        : "",
  },
  PREPARE_REPORT: {
    type: "PREPARE_REPORT",
    tool: "goal_prepare_report",
    description:
      "Build and generate a report for a date range and (by default) export it to CSV. 'this report' means the report type currently open in the builder.",
    attemptPermission: "report:generate",
    satisfied: (s, g) => {
      if (g.type !== "PREPARE_REPORT") return false;
      const range = { start: g.start, end: g.end };
      if (g.export) return s.lastExport?.type === g.reportType && sameRange(s.lastExport.range, range);
      return s.report?.type === g.reportType && sameRange(s.report.range, range);
    },
    justifiedBy: kw(/\b(report|export|csv|download|spreadsheet|statement)\b/i),
    label: (g) =>
      g.type === "PREPARE_REPORT" ? `${g.export ? "Export" : "Generate"} ${g.reportType} ${g.start}..${g.end}` : "",
  },
};

export function goalOf(type: GoalType, params: unknown): { ok: true; goal: Goal } | { ok: false; error: string } {
  const res = goalSchemas[type].safeParse(params);
  if (!res.success) {
    return { ok: false, error: res.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ") };
  }
  return { ok: true, goal: { type, ...res.data } as Goal };
}

export function goalByTool(tool: string): GoalDef | undefined {
  return Object.values(GOALS).find((g) => g.tool === tool);
}
