import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { AppState, ReportType } from "@/lib/app-state";
import { ACTIONS } from "@/lib/actions/graph";
import { paymentEvents, payments } from "../db/schema";
import type { ServiceContext } from "../services/context";
import { DomainError } from "../services/context";
import { diagnosePaymentFailure } from "../services/diagnosis";
import { exportReport, generateReport, inspectReport, previewReport, revokeExport, voidReport } from "../services/reports";

/**
 * Server-only half of the action registry: how DATA actions execute, how their
 * postconditions are verified against the real DB, how they are previewed (dry run)
 * and undone. Pure graph data (pre/effect/permission/risk/cost) lives in
 * src/lib/actions/graph.ts under the same ids.
 */

export interface Verification {
  ok: boolean;
  expected: string;
  observed: string;
}

export interface DataHandler {
  execute(ctx: ServiceContext, params: unknown, state: AppState): Promise<unknown>;
  verify(ctx: ServiceContext, params: unknown, output: unknown, state: AppState): Promise<Verification>;
  preview?(ctx: ServiceContext, params: unknown, state: AppState): Promise<unknown>;
  undo?(ctx: ServiceContext, output: unknown): Promise<void>;
}

const reportParams = z.object({ type: z.enum(["payments_summary", "failed_payments", "revenue"]), start: z.string(), end: z.string() });
const diagnosisOut = z.object({
  paymentId: z.string(),
  code: z.string(),
  evidence: z.array(z.object({ seq: z.number() })),
});
const generateOut = z.object({ reportId: z.string(), rowCount: z.number() });
const exportOut = z.object({ reportId: z.string(), rows: z.number(), sha256: z.string() });

function reportFromState(state: AppState): { id: string; type: ReportType; start: string; end: string } {
  if (!state.report || state.report.id === "pending") throw new DomainError("invalid_state", "No generated report to export.");
  return { id: state.report.id, type: state.report.type, start: state.report.range.start, end: state.report.range.end };
}

const generate = (engine: "standard" | "batch"): DataHandler => ({
  execute: (ctx, p) => generateReport(ctx, reportParams.parse(p), engine),
  verify: async (ctx, _p, out) => {
    const o = generateOut.parse(out);
    const r = await inspectReport(ctx.db, o.reportId);
    const ok = r.status === "generated" && r.rowCount === o.rowCount;
    return { ok, expected: `report ${o.reportId.slice(0, 8)} generated with ${o.rowCount} rows`, observed: `status=${r.status}, rows=${r.rowCount}` };
  },
  preview: (ctx, p) => previewReport(ctx, reportParams.parse(p)),
  undo: (ctx, out) => voidReport(ctx, generateOut.parse(out).reportId),
});

export const DATA_HANDLERS: Record<string, DataHandler> = {
  runDiagnosis: {
    execute: (ctx, p) => diagnosePaymentFailure(ctx, z.object({ paymentId: z.string() }).parse(p).paymentId),
    verify: async (ctx, _p, out) => {
      const o = diagnosisOut.parse(out);
      const [pay] = await ctx.db.select({ status: payments.status }).from(payments).where(eq(payments.id, o.paymentId));
      const seqs = o.evidence.map((e) => e.seq);
      const found = seqs.length
        ? await ctx.db
            .select({ seq: paymentEvents.seq })
            .from(paymentEvents)
            .where(and(eq(paymentEvents.paymentId, o.paymentId), inArray(paymentEvents.seq, seqs)))
        : [];
      const ok = pay?.status === "failed" && seqs.length > 0 && found.length === new Set(seqs).size;
      return {
        ok,
        expected: `root cause for a failed payment, citing ${seqs.length} real event(s)`,
        observed: `payment status=${pay?.status ?? "missing"}, ${found.length}/${new Set(seqs).size} cited events exist`,
      };
    },
  },
  generateReport: generate("standard"),
  generateReportBatch: generate("batch"),
  exportReport: {
    execute: (ctx, _p, state) => exportReport(ctx, reportFromState(state).id),
    verify: async (ctx, _p, out) => {
      const o = exportOut.parse(out);
      const r = await inspectReport(ctx.db, o.reportId);
      const ok = r.status === "exported" && r.csvSha256 === o.sha256 && r.storedSha256 === o.sha256 && r.csvRows === o.rows;
      return {
        ok,
        expected: `CSV stored, ${o.rows} rows, sha256 ${o.sha256.slice(0, 10)}…`,
        observed: `status=${r.status}, rows=${r.csvRows ?? "none"}, sha256 ${r.csvSha256?.slice(0, 10) ?? "none"}…`,
      };
    },
    preview: async (ctx, _p, state) => {
      const r = state.report;
      if (!r) throw new DomainError("invalid_state", "No report to preview.");
      return previewReport(ctx, { type: r.type, start: r.range.start, end: r.range.end });
    },
    undo: (ctx, out) => revokeExport(ctx, exportOut.parse(out).reportId),
  },
};

// Every data action in the graph must have a handler (fail fast at import).
for (const a of ACTIONS) {
  if (a.kind === "data" && !DATA_HANDLERS[a.id]) throw new Error(`Missing data handler for ${a.id}`);
}
