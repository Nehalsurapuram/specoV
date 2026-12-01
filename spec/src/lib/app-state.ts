import { z } from "zod";
import { ISO_DATE } from "./dates";

export const ROLES = ["support_agent", "finance_analyst", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const REPORT_TYPES = ["payments_summary", "failed_payments", "revenue"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export const REPORT_LABELS: Record<ReportType, string> = {
  payments_summary: "Payments summary",
  failed_payments: "Failed payments",
  revenue: "Revenue by day",
};

export const PAYMENT_STATUSES = ["succeeded", "failed", "pending", "refunded"] as const;
export const PAYMENT_METHODS = ["card", "wallet", "bank_transfer"] as const;
export const PRODUCT_CATEGORIES = ["laptops", "phones", "headphones"] as const;

export const dateRangeSchema = z.object({
  start: z.string().regex(ISO_DATE, "YYYY-MM-DD"),
  end: z.string().regex(ISO_DATE, "YYYY-MM-DD"),
});
export type DateRange = z.infer<typeof dateRangeSchema>;

export const appStateSchema = z.object({
  route: z.string().max(200),
  filters: z.object({
    category: z.string().max(40).nullable(),
    status: z.string().max(40).nullable(),
    method: z.string().max(40).nullable(),
  }),
  selection: z.array(z.string().max(40)).max(50),
  compareIds: z.array(z.string().max(40)).max(10),
  openPaymentId: z.string().max(40).nullable(),
  openPanel: z.enum(["events", "diagnosis"]).nullable(),
  dateRange: dateRangeSchema.nullable(),
  reportDraft: z.object({ type: z.enum(REPORT_TYPES), range: dateRangeSchema.nullable() }).nullable(),
  diagnosis: z.object({ paymentId: z.string(), rootCause: z.string() }).nullable(),
  report: z
    .object({ id: z.string(), type: z.enum(REPORT_TYPES), range: dateRangeSchema, rowCount: z.number() })
    .nullable(),
  lastExport: z
    .object({
      reportId: z.string(),
      type: z.enum(REPORT_TYPES),
      range: dateRangeSchema,
      rows: z.number(),
      filename: z.string(),
      bytes: z.number(),
    })
    .nullable(),
});
export type AppState = z.infer<typeof appStateSchema>;

/** What the browser actually rendered, read from the DOM/URL — used for verification. */
export const renderedSchema = z.object({
  pathname: z.string().max(200),
  compareIds: z.array(z.string()).optional(),
  selectedRows: z.array(z.string()).optional(),
  panel: z.string().nullable().optional(),
});
export type Rendered = z.infer<typeof renderedSchema>;

export const snapshotSchema = appStateSchema.extend({ rendered: renderedSchema.optional() });
export type Snapshot = z.infer<typeof snapshotSchema>;

export const INITIAL_STATE: AppState = {
  route: "/products",
  filters: { category: null, status: null, method: null },
  selection: [],
  compareIds: [],
  openPaymentId: null,
  openPanel: null,
  dateRange: null,
  reportDraft: null,
  diagnosis: null,
  report: null,
  lastExport: null,
};

export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

export function sameRange(a: DateRange | null | undefined, b: DateRange | null | undefined): boolean {
  return Boolean(a && b && a.start === b.start && a.end === b.end);
}

/** Canonical key for BFS visited-set (order-insensitive where order doesn't matter). */
export function stateKey(s: AppState): string {
  return JSON.stringify([
    s.route,
    s.filters,
    [...s.selection].sort(),
    [...s.compareIds].sort(),
    s.openPaymentId,
    s.openPanel,
    s.dateRange,
    s.reportDraft,
    s.diagnosis?.paymentId ?? null,
    s.report ? [s.report.type, s.report.range] : null,
    s.lastExport ? [s.lastExport.type, s.lastExport.range] : null,
  ]);
}

/** Route → URL query (filters/dates live in the URL so the store and URL stay in sync). */
export function toUrl(s: AppState): string {
  const q = new URLSearchParams();
  if (s.route === "/products" && s.filters.category) q.set("category", s.filters.category);
  if (s.route === "/payments") {
    if (s.filters.status) q.set("status", s.filters.status);
    if (s.filters.method) q.set("method", s.filters.method);
  }
  if ((s.route === "/payments" || s.route === "/reports") && s.dateRange) {
    q.set("from", s.dateRange.start);
    q.set("to", s.dateRange.end);
  }
  if (s.route === "/compare" && s.compareIds.length) q.set("ids", s.compareIds.join(","));
  if (s.route.startsWith("/payments/") && s.openPanel) q.set("panel", s.openPanel);
  const qs = q.toString();
  return qs ? `${s.route}?${qs}` : s.route;
}

/** Derives the "rendered" view a correct UI would show for a state (used by tests/driver). */
export function renderOf(s: AppState): Rendered {
  return {
    pathname: s.route,
    compareIds: s.route === "/compare" ? [...s.compareIds] : undefined,
    selectedRows: s.route === "/products" ? [...s.selection] : undefined,
    panel: s.route.startsWith("/payments/") ? s.openPanel : undefined,
  };
}
