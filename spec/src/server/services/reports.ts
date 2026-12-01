import { createHash } from "node:crypto";
import { and, asc, desc, eq, gte, lt } from "drizzle-orm";
import type { ReportType } from "@/lib/app-state";
import { addDays, isValidIsoDate } from "@/lib/dates";
import type { Db } from "../db/client";
import { orders, payments, reports } from "../db/schema";
import { assertCan, hasPermission } from "../rbac";
import { writeAudit } from "./audit";
import { DomainError, type ServiceContext } from "./context";

export interface ReportParams {
  type: ReportType;
  start: string;
  end: string;
}

type Cell = string | number;
interface Table {
  columns: string[];
  rows: Cell[][];
}

export const PII_COLUMNS = ["customer_name", "customer_email"];

function validate(p: ReportParams) {
  if (!isValidIsoDate(p.start) || !isValidIsoDate(p.end)) throw new DomainError("validation", "Invalid date range.");
  if (p.end < p.start) throw new DomainError("validation", "Range end is before its start.");
  if ((Date.parse(p.end) - Date.parse(p.start)) / 86_400_000 > 366) {
    throw new DomainError("validation", "Ranges are limited to one year.");
  }
}

async function buildTable(db: Db, p: ReportParams): Promise<Table> {
  const from = new Date(`${p.start}T00:00:00Z`);
  const to = new Date(`${addDays(p.end, 1)}T00:00:00Z`);
  if (p.type === "revenue") {
    const rows = await db
      .select({ createdAt: orders.createdAt, total: orders.total, status: orders.status })
      .from(orders)
      .where(and(gte(orders.createdAt, from), lt(orders.createdAt, to)))
      .orderBy(asc(orders.createdAt));
    const byDay = new Map<string, { orders: number; revenue: number }>();
    for (const r of rows) {
      const d = r.createdAt.toISOString().slice(0, 10);
      const agg = byDay.get(d) ?? { orders: 0, revenue: 0 };
      agg.orders++;
      if (r.status === "paid" || r.status === "shipped") agg.revenue += r.total;
      byDay.set(d, agg);
    }
    return {
      columns: ["date", "orders", "revenue_usd"],
      rows: [...byDay].map(([d, a]) => [d, a.orders, Math.round(a.revenue * 100) / 100]),
    };
  }
  const conds = [gte(payments.createdAt, from), lt(payments.createdAt, to)];
  if (p.type === "failed_payments") conds.push(eq(payments.status, "failed"));
  const rows = await db
    .select({ p: payments, o: orders })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(and(...conds))
    .orderBy(asc(payments.createdAt));
  const columns = ["payment_id", "created_at", "customer_name", "customer_email", "method", "status", "amount_usd"];
  if (p.type === "failed_payments") columns.push("failure_code");
  return {
    columns,
    rows: rows.map(({ p: pay, o }) => {
      const r: Cell[] = [pay.id, pay.createdAt.toISOString(), o.customer, o.customerEmail, pay.method, pay.status, pay.amount];
      if (p.type === "failed_payments") r.push(pay.failureCode ?? "");
      return r;
    }),
  };
}

function redact(col: string, v: Cell): Cell {
  const s = String(v);
  if (col === "customer_email") return s.replace(/^(.).*@/, "$1***@");
  if (col === "customer_name") return s.split(/\s+/).map((w) => `${w[0] ?? ""}.`).join(" ");
  return v;
}

function toCsv(t: Table, redacted: string[]): string {
  const esc = (v: Cell) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [t.columns.join(",")];
  for (const row of t.rows) {
    lines.push(row.map((v, i) => esc(redacted.includes(t.columns[i]!) ? redact(t.columns[i]!, v) : v)).join(","));
  }
  return lines.join("\n") + "\n";
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function summarize(t: Table): Record<string, number> {
  const amountIdx = t.columns.findIndex((c) => c === "amount_usd" || c === "revenue_usd");
  const total = amountIdx >= 0 ? t.rows.reduce((n, r) => n + Number(r[amountIdx] ?? 0), 0) : 0;
  return { rows: t.rows.length, total_usd: Math.round(total * 100) / 100 };
}

function redactionFor(ctx: ServiceContext, t: Table): string[] {
  return hasPermission(ctx.actor, "pii:view") ? [] : t.columns.filter((c) => PII_COLUMNS.includes(c));
}

export interface ReportPreview {
  type: ReportType;
  range: { start: string; end: string };
  rowCount: number;
  columns: string[];
  redactedColumns: string[];
  estimatedBytes: number;
  totals: Record<string, number>;
}

/** Dry run: computes exactly what generate/export would produce, writing nothing. */
export async function previewReport(ctx: ServiceContext, p: ReportParams): Promise<ReportPreview> {
  assertCan(ctx.actor, "report:generate");
  validate(p);
  const t = await buildTable(ctx.db, p);
  const redacted = redactionFor(ctx, t);
  return {
    type: p.type,
    range: { start: p.start, end: p.end },
    rowCount: t.rows.length,
    columns: t.columns,
    redactedColumns: redacted,
    estimatedBytes: Buffer.byteLength(toCsv(t, redacted)),
    totals: summarize(t),
  };
}

export async function generateReport(ctx: ServiceContext, p: ReportParams, engine: "standard" | "batch" = "standard") {
  assertCan(ctx.actor, "report:generate");
  validate(p);
  return ctx.db.transaction(async (tx) => {
    const t = await buildTable(tx, p);
    const [row] = await tx
      .insert(reports)
      .values({
        type: p.type,
        rangeStart: p.start,
        rangeEnd: p.end,
        engine,
        rowCount: t.rows.length,
        summary: summarize(t),
        createdBy: ctx.actor.id,
      })
      .returning();
    if (!row) throw new Error("insert failed");
    await writeAudit(tx, ctx, {
      action: "report.generate",
      entityType: "report",
      entityId: row.id,
      details: { type: p.type, start: p.start, end: p.end, rows: t.rows.length, engine },
    });
    return { reportId: row.id, type: p.type, start: p.start, end: p.end, rowCount: t.rows.length, engine };
  });
}

export async function voidReport(ctx: ServiceContext, reportId: string) {
  await ctx.db.transaction(async (tx) => {
    await tx.update(reports).set({ status: "voided", csv: null, csvSha256: null, exportedAt: null }).where(eq(reports.id, reportId));
    await writeAudit(tx, ctx, { action: "report.void", entityType: "report", entityId: reportId, details: {} });
  });
}

async function loadReport(db: Db, reportId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(reportId)) throw new DomainError("not_found", "Report not found.");
  const [r] = await db.select().from(reports).where(eq(reports.id, reportId));
  if (!r) throw new DomainError("not_found", "Report not found.");
  return r;
}

export async function exportReport(ctx: ServiceContext, reportId: string) {
  assertCan(ctx.actor, "report:export");
  return ctx.db.transaction(async (tx) => {
    const r = await loadReport(tx, reportId);
    if (r.status === "voided") throw new DomainError("invalid_state", "Report was voided.");
    const t = await buildTable(tx, { type: r.type as ReportType, start: r.rangeStart, end: r.rangeEnd });
    const redacted = redactionFor(ctx, t);
    const csv = toCsv(t, redacted);
    const hash = sha256(csv);
    await tx
      .update(reports)
      .set({ status: "exported", csv, csvSha256: hash, exportedAt: new Date(), redactedColumns: redacted })
      .where(eq(reports.id, reportId));
    await writeAudit(tx, ctx, {
      action: "report.export",
      entityType: "report",
      entityId: reportId,
      details: { rows: t.rows.length, redacted },
    });
    return {
      reportId,
      filename: `${r.type}_${r.rangeStart}_${r.rangeEnd}.csv`,
      bytes: Buffer.byteLength(csv),
      rows: t.rows.length,
      sha256: hash,
      redactedColumns: redacted,
    };
  });
}

export async function revokeExport(ctx: ServiceContext, reportId: string) {
  await ctx.db.transaction(async (tx) => {
    await tx.update(reports).set({ status: "generated", csv: null, csvSha256: null, exportedAt: null }).where(eq(reports.id, reportId));
    await writeAudit(tx, ctx, { action: "report.export.revoke", entityType: "report", entityId: reportId, details: {} });
  });
}

/** Ground truth for postconditions (reads the DB, bypassing caches). */
export async function inspectReport(db: Db, reportId: string) {
  const r = await loadReport(db, reportId);
  return {
    status: r.status,
    rowCount: r.rowCount,
    csvRows: r.csv ? r.csv.trimEnd().split("\n").length - 1 : null,
    csvSha256: r.csv ? sha256(r.csv) : null,
    storedSha256: r.csvSha256,
    exportedAt: r.exportedAt?.toISOString() ?? null,
  };
}

export async function listReports(ctx: ServiceContext) {
  assertCan(ctx.actor, "report:generate");
  const rows = await ctx.db
    .select({
      id: reports.id,
      type: reports.type,
      rangeStart: reports.rangeStart,
      rangeEnd: reports.rangeEnd,
      status: reports.status,
      engine: reports.engine,
      rowCount: reports.rowCount,
      createdAt: reports.createdAt,
      exportedAt: reports.exportedAt,
    })
    .from(reports)
    .orderBy(desc(reports.createdAt))
    .limit(50);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), exportedAt: r.exportedAt?.toISOString() ?? null }));
}

export async function getReportCsv(ctx: ServiceContext, reportId: string) {
  assertCan(ctx.actor, "report:export");
  const r = await loadReport(ctx.db, reportId);
  if (!r.csv) throw new DomainError("invalid_state", "Report has not been exported.");
  return { filename: `${r.type}_${r.rangeStart}_${r.rangeEnd}.csv`, csv: r.csv };
}
