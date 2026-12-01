import { z } from "zod";
import type { Permission } from "@/server/rbac";
import {
  dateRangeSchema,
  INITIAL_STATE,
  REPORT_LABELS,
  REPORT_TYPES,
  sameRange,
  sameSet,
  type AppState,
  type Snapshot,
} from "../app-state";
import type { Goal } from "../goals";

/**
 * THE action graph — single source of truth for what can be done in the app.
 * Pure and client-safe: the browser store, the BFS planner and the tests all use it.
 * Server-only behaviour of data actions (execute/verify/preview/undo) lives in
 * src/server/actions/registry.ts, keyed by the same ids.
 */

export type ActionKind = "ui" | "data";
export type Risk = "low" | "high";

export interface Action {
  id: string;
  kind: ActionKind;
  label: string;
  params: z.ZodType;
  permission: (params: unknown) => Permission;
  risk: Risk;
  reversible: boolean;
  /** Planner edge weight (ties broken by registry order). */
  cost: number;
  /** Alternate actions that achieve the same thing share a group (used for replanning). */
  group: string;
  /** Estimated manual interactions (clicks/typing/selects) to do this by hand. */
  manual: (params: unknown) => number;
  /** null when satisfied, otherwise a human-readable reason. */
  pre: (s: AppState, params: unknown) => string | null;
  /** Pure state transition. `output` is the data action's server result, when known. */
  effect: (s: AppState, params: unknown, output?: unknown) => AppState;
  /** UI postcondition against the OBSERVED (browser-reported) snapshot. null = ok. */
  post: (observed: Snapshot, expected: AppState, params: unknown) => string | null;
  /** Parameter instances worth exploring for a goal from a state. */
  candidates: (goal: Goal, s: AppState) => unknown[];
  /** DOM target for the action cursor: element with data-intent-target="<value>". */
  target: (params: unknown) => string;
  describe: (params: unknown) => string;
}

interface Spec<S extends z.ZodType> {
  id: string;
  kind: ActionKind;
  label: string;
  params: S;
  permission: Permission | ((p: z.infer<S>) => Permission);
  risk?: Risk;
  reversible?: boolean;
  cost?: number;
  group?: string;
  manual: number | ((p: z.infer<S>) => number);
  pre: (s: AppState, p: z.infer<S>) => string | null;
  effect: (s: AppState, p: z.infer<S>, output?: unknown) => AppState;
  /** Keys of AppState whose observed values must equal the expected effect. */
  verifyKeys?: Array<keyof AppState>;
  candidates: (goal: Goal, s: AppState) => Array<z.infer<S>>;
  target: string | ((p: z.infer<S>) => string);
  describe: (p: z.infer<S>) => string;
}

function eq(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function define<S extends z.ZodType>(spec: Spec<S>): Action {
  const parse = (p: unknown) => spec.params.parse(p) as z.infer<S>;
  const keys = spec.verifyKeys ?? [];
  return {
    id: spec.id,
    kind: spec.kind,
    label: spec.label,
    params: spec.params,
    permission: (p) => (typeof spec.permission === "function" ? spec.permission(parse(p)) : spec.permission),
    risk: spec.risk ?? "low",
    reversible: spec.reversible ?? true,
    cost: spec.cost ?? 1,
    group: spec.group ?? spec.id,
    manual: (p) => (typeof spec.manual === "function" ? spec.manual(parse(p)) : spec.manual),
    pre: (s, p) => {
      const r = spec.params.safeParse(p);
      return r.success ? spec.pre(s, r.data as z.infer<S>) : "invalid parameters";
    },
    effect: (s, p, out) => spec.effect(s, parse(p), out),
    post: (observed, expected) => {
      for (const k of keys) {
        if (!eq(observed[k], expected[k])) {
          return `expected ${String(k)}=${JSON.stringify(expected[k])}, observed ${JSON.stringify(observed[k])}`;
        }
      }
      // What the browser actually rendered must agree too.
      const r = observed.rendered;
      if (r) {
        if (r.pathname !== expected.route) return `expected URL ${expected.route}, browser shows ${r.pathname}`;
        if (expected.route === "/compare" && r.compareIds && !sameSet(r.compareIds, expected.compareIds)) {
          return `compare view shows ${r.compareIds.join(",")}, expected ${expected.compareIds.join(",")}`;
        }
        if (expected.route === "/products" && r.selectedRows && !sameSet(r.selectedRows, expected.selection)) {
          return `table has ${r.selectedRows.length} rows checked, expected ${expected.selection.length}`;
        }
        if (expected.route.startsWith("/payments/") && r.panel !== undefined && r.panel !== expected.openPanel) {
          return `panel ${r.panel ?? "none"} is open, expected ${expected.openPanel ?? "none"}`;
        }
      }
      return null;
    },
    candidates: spec.candidates,
    target: (p) => (typeof spec.target === "function" ? spec.target(parse(p)) : spec.target),
    describe: (p) => {
      const r = spec.params.safeParse(p);
      return r.success ? spec.describe(r.data as z.infer<S>) : spec.label;
    },
  };
}

const ROUTES = ["/products", "/payments", "/reports"] as const;
const isPaymentDetail = (route: string) => /^\/payments\/pay_\d+$/.test(route);
const reportDraftRange = (s: AppState) => s.reportDraft?.range ?? null;

export const ACTIONS: Action[] = [
  // ------------------------------------------------------------------ UI actions
  define({
    id: "navigate",
    kind: "ui",
    label: "Navigate",
    params: z.strictObject({ route: z.enum(ROUTES) }),
    permission: (p) => (p.route === "/products" ? "product:view" : "payment:view"),
    manual: 1,
    pre: (s, p) => (s.route === p.route ? `already on ${p.route}` : null),
    effect: (s, p) => ({
      ...s,
      route: p.route,
      openPaymentId: null,
      openPanel: null,
    }),
    verifyKeys: ["route"],
    candidates: (_g, s) => ROUTES.filter((r) => r !== s.route).map((route) => ({ route })),
    target: (p) => `nav:${p.route}`,
    describe: (p) => `Go to ${p.route}`,
  }),
  define({
    id: "setFilters",
    kind: "ui",
    label: "Set filters",
    params: z.strictObject({
      category: z.string().nullable().optional(),
      status: z.string().nullable().optional(),
      method: z.string().nullable().optional(),
    }),
    permission: (p) => (p.category !== undefined ? "product:view" : "payment:view"),
    manual: (p) => 2 * Object.keys(p).length,
    pre: (s, p) => {
      if (s.route !== "/products" && s.route !== "/payments") return "filters exist only on list pages";
      const next = { ...s.filters, ...p };
      return eq(next, s.filters) ? "filters already set" : null;
    },
    effect: (s, p) => ({ ...s, filters: { ...s.filters, ...p } }),
    verifyKeys: ["filters"],
    candidates: (g, s) =>
      g.type === "FIND_PAYMENTS" && s.route === "/payments"
        ? [{ status: g.status ?? null, method: g.method ?? null }]
        : [],
    target: () => "filters",
    describe: (p) =>
      `Filter by ${Object.entries(p)
        .map(([k, v]) => `${k}=${v ?? "any"}`)
        .join(", ")}`,
  }),
  define({
    id: "selectRows",
    kind: "ui",
    label: "Select rows",
    params: z.strictObject({ ids: z.array(z.string()).min(1).max(10) }),
    permission: "product:view",
    manual: (p) => p.ids.length,
    pre: (s, p) =>
      s.route !== "/products" ? "rows can only be selected on /products" : sameSet(s.selection, p.ids) ? "already selected" : null,
    effect: (s, p) => ({ ...s, selection: [...p.ids] }),
    verifyKeys: ["selection"],
    candidates: (g) => (g.type === "COMPARE_PRODUCTS" ? [{ ids: g.productIds }] : []),
    target: () => "products-table",
    describe: (p) => `Select ${p.ids.join(", ")}`,
  }),
  define({
    id: "clearSelection",
    kind: "ui",
    label: "Clear selection",
    params: z.strictObject({}),
    permission: "product:view",
    manual: 1,
    pre: (s) => (s.selection.length ? null : "nothing selected"),
    effect: (s) => ({ ...s, selection: [] }),
    verifyKeys: ["selection"],
    candidates: () => [],
    target: () => "clear-selection",
    describe: () => "Clear selection",
  }),
  define({
    id: "openCompare",
    kind: "ui",
    label: "Open compare",
    params: z.strictObject({}),
    permission: "product:view",
    manual: 1,
    pre: (s) => {
      if (s.route !== "/products") return "compare opens from /products";
      if (s.selection.length < 2 || s.selection.length > 4) return `need 2-4 selected products (have ${s.selection.length})`;
      return null;
    },
    effect: (s) => ({ ...s, route: "/compare", compareIds: [...s.selection] }),
    verifyKeys: ["route", "compareIds"],
    candidates: () => [{}],
    target: () => "open-compare",
    describe: () => "Open the comparison view",
  }),
  define({
    id: "openPayment",
    kind: "ui",
    label: "Open payment",
    params: z.strictObject({ paymentId: z.string().regex(/^pay_\d+$/) }),
    permission: "payment:view",
    manual: 3, // focus search, type id, open row
    pre: (s, p) => {
      if (s.route !== "/payments" && !isPaymentDetail(s.route)) return "payments are opened from /payments";
      return s.openPaymentId === p.paymentId ? "already open" : null;
    },
    effect: (s, p) => ({
      ...s,
      route: `/payments/${p.paymentId}`,
      openPaymentId: p.paymentId,
      openPanel: null,
      diagnosis: null,
    }),
    verifyKeys: ["route", "openPaymentId"],
    candidates: (g) =>
      g.type === "DIAGNOSE_PAYMENT" || g.type === "OPEN_PAYMENT" ? [{ paymentId: g.paymentId }] : [],
    target: (p) => `payment:${p.paymentId}`,
    describe: (p) => `Open payment ${p.paymentId}`,
  }),
  define({
    id: "openEventLog",
    kind: "ui",
    label: "Open event log",
    params: z.strictObject({}),
    permission: "payment:events:view",
    manual: 1,
    pre: (s) => {
      if (!s.openPaymentId || !isPaymentDetail(s.route)) return "no payment open";
      return s.openPanel ? `${s.openPanel} panel already open` : null;
    },
    effect: (s) => ({ ...s, openPanel: "events" }),
    verifyKeys: ["openPanel"],
    candidates: () => [{}],
    target: () => "open-event-log",
    describe: () => "Open the event log",
  }),
  define({
    id: "setDateRange",
    kind: "ui",
    label: "Set date range",
    params: dateRangeSchema.strict(),
    permission: "payment:view",
    manual: 4, // two date pickers
    pre: (s, p) => {
      if (s.route !== "/payments" && s.route !== "/reports") return "date range exists on /payments and /reports";
      if (p.end < p.start) return "end before start";
      return sameRange(s.dateRange, p) ? "range already set" : null;
    },
    effect: (s, p) => ({
      ...s,
      dateRange: { start: p.start, end: p.end },
      reportDraft: s.reportDraft ? { ...s.reportDraft, range: { start: p.start, end: p.end } } : null,
    }),
    verifyKeys: ["dateRange"],
    candidates: (g) => {
      if (g.type === "PREPARE_REPORT") return [{ start: g.start, end: g.end }];
      if (g.type === "FIND_PAYMENTS" && g.start && g.end) return [{ start: g.start, end: g.end }];
      return [];
    },
    target: () => "date-range",
    describe: (p) => `Set date range ${p.start} → ${p.end}`,
  }),
  define({
    id: "openReportBuilder",
    kind: "ui",
    label: "Open report builder",
    params: z.strictObject({ type: z.enum(REPORT_TYPES) }),
    permission: "report:generate",
    manual: 2,
    pre: (s, p) => {
      if (s.route !== "/reports") return "report builder lives on /reports";
      return s.reportDraft?.type === p.type ? "builder already open for this type" : null;
    },
    effect: (s, p) => ({ ...s, reportDraft: { type: p.type, range: s.dateRange } }),
    verifyKeys: ["reportDraft"],
    candidates: (g) => (g.type === "PREPARE_REPORT" ? [{ type: g.reportType }] : []),
    target: () => "report-builder",
    describe: (p) => `Open the ${REPORT_LABELS[p.type]} builder`,
  }),

  // ------------------------------------------------------------------ data actions
  define({
    id: "runDiagnosis",
    kind: "data",
    label: "Run diagnosis",
    params: z.strictObject({ paymentId: z.string().regex(/^pay_\d+$/) }),
    permission: "payment:diagnose",
    manual: 2,
    pre: (s, p) => {
      if (s.openPaymentId !== p.paymentId) return `payment ${p.paymentId} is not open`;
      return s.openPanel === "events" ? null : "open the event log first";
    },
    effect: (s, p, out) => ({
      ...s,
      openPanel: "diagnosis",
      diagnosis: { paymentId: p.paymentId, rootCause: rootCauseOf(out) },
    }),
    candidates: (g) => (g.type === "DIAGNOSE_PAYMENT" ? [{ paymentId: g.paymentId }] : []),
    target: () => "run-diagnosis",
    describe: (p) => `Diagnose ${p.paymentId} from its event log`,
  }),
  define({
    id: "generateReport",
    kind: "data",
    label: "Generate report",
    params: z.strictObject({ type: z.enum(REPORT_TYPES), start: z.string(), end: z.string() }),
    permission: "report:generate",
    risk: "high",
    cost: 1,
    group: "report.generate",
    manual: 1,
    pre: (s, p) => {
      if (s.route !== "/reports") return "reports are generated on /reports";
      if (s.reportDraft?.type !== p.type) return "report builder not open for this type";
      return sameRange(reportDraftRange(s), p) ? null : "builder date range does not match";
    },
    effect: (s, p, out) => ({
      ...s,
      report: { id: idOf(out, "reportId"), type: p.type, range: { start: p.start, end: p.end }, rowCount: numOf(out, "rowCount") },
      lastExport: null,
    }),
    candidates: (g) =>
      g.type === "PREPARE_REPORT" ? [{ type: g.reportType, start: g.start, end: g.end }] : [],
    target: () => "generate-report",
    describe: (p) => `Generate ${REPORT_LABELS[p.type]} for ${p.start} → ${p.end}`,
  }),
  define({
    id: "generateReportBatch",
    kind: "data",
    label: "Generate report (batch engine)",
    params: z.strictObject({ type: z.enum(REPORT_TYPES), start: z.string(), end: z.string() }),
    permission: "report:generate",
    risk: "high",
    cost: 3, // slower fallback engine; only chosen when the fast path is unavailable
    group: "report.generate",
    manual: 1,
    pre: (s, p) => {
      if (s.route !== "/reports") return "reports are generated on /reports";
      if (s.reportDraft?.type !== p.type) return "report builder not open for this type";
      return sameRange(reportDraftRange(s), p) ? null : "builder date range does not match";
    },
    effect: (s, p, out) => ({
      ...s,
      report: { id: idOf(out, "reportId"), type: p.type, range: { start: p.start, end: p.end }, rowCount: numOf(out, "rowCount") },
      lastExport: null,
    }),
    candidates: (g) =>
      g.type === "PREPARE_REPORT" ? [{ type: g.reportType, start: g.start, end: g.end }] : [],
    target: () => "generate-report",
    describe: (p) => `Generate ${REPORT_LABELS[p.type]} on the batch engine`,
  }),
  define({
    id: "exportReport",
    kind: "data",
    label: "Export report",
    params: z.strictObject({}),
    permission: "report:export",
    risk: "high",
    manual: 2,
    pre: (s) => {
      if (s.route !== "/reports") return "exports happen on /reports";
      return s.report ? null : "no generated report to export";
    },
    effect: (s, _p, out) =>
      s.report
        ? {
            ...s,
            lastExport: {
              reportId: s.report.id,
              type: s.report.type,
              range: s.report.range,
              rows: numOf(out, "rows"),
              filename: strOf(out, "filename"),
              bytes: numOf(out, "bytes"),
            },
          }
        : s,
    candidates: (g) => (g.type === "PREPARE_REPORT" && g.export ? [{}] : []),
    target: () => "export-report",
    describe: () => "Export the report to CSV",
  }),
];

function field(out: unknown, key: string): unknown {
  return out && typeof out === "object" ? (out as Record<string, unknown>)[key] : undefined;
}
function idOf(out: unknown, key: string): string {
  const v = field(out, key);
  return typeof v === "string" ? v : "pending";
}
function numOf(out: unknown, key: string): number {
  const v = field(out, key);
  return typeof v === "number" ? v : 0;
}
function strOf(out: unknown, key: string): string {
  const v = field(out, key);
  return typeof v === "string" ? v : "";
}
function rootCauseOf(out: unknown): string {
  const v = field(out, "rootCause");
  return typeof v === "string" ? v : "pending";
}

const byId = new Map(ACTIONS.map((a) => [a.id, a]));

export function getAction(id: string): Action | undefined {
  return byId.get(id);
}

export function applyAction(s: AppState, actionId: string, params: unknown, output?: unknown): AppState {
  const a = getAction(actionId);
  if (!a) throw new Error(`Unknown action ${actionId}`);
  return a.effect(s, params, output);
}

export { INITIAL_STATE };
