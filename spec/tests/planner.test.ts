import { describe, expect, it } from "vitest";
import { INITIAL_STATE, type AppState } from "@/lib/app-state";
import { ACTIONS } from "@/lib/actions/graph";
import { GOALS, type Goal } from "@/lib/goals";
import { shortestPath } from "@/server/planner/shortestPath";
import { hasPermission, type Permission } from "@/server/rbac";

const as = (role: "support_agent" | "finance_analyst" | "admin") => ({ allowed: (p: Permission) => hasPermission({ role }, p) });
const ids = (r: ReturnType<typeof shortestPath>) => (r.kind === "path" ? r.steps.map((s) => s.actionId) : []);

const compare: Goal = { type: "COMPARE_PRODUCTS", productIds: ["prd_01", "prd_02", "prd_03"] };
const diagnose: Goal = { type: "DIAGNOSE_PAYMENT", paymentId: "pay_1042" };
const report: Goal = { type: "PREPARE_REPORT", reportType: "payments_summary", start: "2026-11-01", end: "2026-11-30", export: true };

/** Brute-force: length of the cheapest path by exhaustive DFS (to prove BFS optimality). */
function bruteForceCost(start: AppState, goal: Goal, allowed: (p: Permission) => boolean, depth = 6): number {
  let best = Infinity;
  const dfs = (s: AppState, cost: number, d: number) => {
    if (cost >= best) return;
    if (GOALS[goal.type].satisfied(s, goal)) {
      best = cost;
      return;
    }
    if (d === depth) return;
    for (const a of ACTIONS) {
      for (const p of a.candidates(goal, s)) {
        if (a.pre(s, p) !== null || !allowed(a.permission(p))) continue;
        dfs(a.effect(s, p), cost + a.cost, d + 1);
      }
    }
  };
  dfs(start, 0, 0);
  return best;
}

describe("shortestPath", () => {
  it("compare with the 3 rows already selected is a single action", () => {
    const r = shortestPath({ ...INITIAL_STATE, selection: compare.productIds }, compare, as("support_agent"));
    expect(ids(r)).toEqual(["openCompare"]);
  });

  it("path changes with the starting state", () => {
    const fromPayments = shortestPath({ ...INITIAL_STATE, route: "/payments" }, compare, as("support_agent"));
    expect(ids(fromPayments)).toEqual(["navigate", "selectRows", "openCompare"]);
    const fromProducts = shortestPath(INITIAL_STATE, compare, as("support_agent"));
    expect(ids(fromProducts)).toEqual(["selectRows", "openCompare"]);
  });

  it("diagnose from /products: navigate → open → event log → diagnosis", () => {
    const r = shortestPath(INITIAL_STATE, diagnose, as("support_agent"));
    expect(ids(r)).toEqual(["navigate", "openPayment", "openEventLog", "runDiagnosis"]);
  });

  it("diagnose with the payment and its log already open is one step", () => {
    const s: AppState = { ...INITIAL_STATE, route: "/payments/pay_1042", openPaymentId: "pay_1042", openPanel: "events" };
    expect(ids(shortestPath(s, diagnose, as("support_agent")))).toEqual(["runDiagnosis"]);
  });

  it("report for finance: 5 actions, never the costlier batch engine", () => {
    const r = shortestPath(INITIAL_STATE, report, as("finance_analyst"));
    expect(r.kind).toBe("path");
    expect(ids(r)).toHaveLength(5);
    expect(ids(r)).toContain("generateReport");
    expect(ids(r)).not.toContain("generateReportBatch");
    expect(ids(r).at(-1)).toBe("exportReport");
  });

  it("is actually shortest (matches exhaustive search)", () => {
    const starts: AppState[] = [
      INITIAL_STATE,
      { ...INITIAL_STATE, route: "/reports" },
      { ...INITIAL_STATE, route: "/payments", dateRange: { start: "2026-11-01", end: "2026-11-30" } },
    ];
    const allowed = as("admin").allowed;
    for (const s of starts) {
      for (const g of [compare, diagnose, report]) {
        const r = shortestPath(s, g, { allowed });
        expect(r.kind).toBe("path");
        if (r.kind === "path") expect(r.cost).toBe(bruteForceCost(s, g, allowed));
      }
    }
  });

  it("respects preconditions at every step", () => {
    const r = shortestPath(INITIAL_STATE, report, as("admin"));
    if (r.kind !== "path") throw new Error("no path");
    let s = INITIAL_STATE;
    for (const step of r.steps) {
      const a = ACTIONS.find((x) => x.id === step.actionId)!;
      expect(a.pre(s, step.params)).toBeNull();
      s = a.effect(s, step.params);
    }
    expect(GOALS.PREPARE_REPORT.satisfied(s, report)).toBe(true);
  });

  it("denies support agents, naming report:export and the action that needs it", () => {
    const r = shortestPath(INITIAL_STATE, report, as("support_agent"));
    expect(r.kind).toBe("denied");
    if (r.kind !== "denied") return;
    expect(r.missing.map((m) => m.permission)).toContain("report:export");
    expect(r.missing.find((m) => m.permission === "report:export")).toMatchObject({
      actionId: "exportReport",
      grantedTo: ["finance_analyst", "admin"],
    });
  });

  it("replans around a banned action using the alternate engine", () => {
    const s: AppState = {
      ...INITIAL_STATE,
      route: "/reports",
      dateRange: { start: "2026-11-01", end: "2026-11-30" },
      reportDraft: { type: "payments_summary", range: { start: "2026-11-01", end: "2026-11-30" } },
    };
    const r = shortestPath(s, report, { ...as("finance_analyst"), banned: new Set(["generateReport"]) });
    expect(ids(r)).toEqual(["generateReportBatch", "exportReport"]);
    const none = shortestPath(s, report, { ...as("finance_analyst"), banned: new Set(["generateReport", "generateReportBatch"]) });
    expect(none.kind).toBe("no_path");
  });

  it("reports the manual-interaction estimate and number of optimal paths", () => {
    const r = shortestPath(INITIAL_STATE, report, as("finance_analyst"));
    if (r.kind !== "path") throw new Error();
    expect(r.manualInteractions).toBeGreaterThan(r.steps.length);
    expect(r.optimalPaths).toBe(2); // date range before/after opening the builder
  });

  it("a satisfied goal yields an empty path", () => {
    const s: AppState = { ...INITIAL_STATE, route: "/compare", compareIds: compare.productIds };
    const r = shortestPath(s, compare, as("support_agent"));
    expect(r.kind === "path" && r.steps.length).toBe(0);
  });
});
