"use client";

import { Download, FileSpreadsheet, Lock } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api";
import { REPORT_LABELS, REPORT_TYPES } from "@/lib/app-state";
import { useConsole } from "@/lib/store";
import { DateRangePicker } from "./date-range";
import { ErrorNote, useFetch } from "./use-fetch";

interface ReportRow {
  id: string;
  type: string;
  rangeStart: string;
  rangeEnd: string;
  status: string;
  engine: string;
  rowCount: number;
  createdAt: string;
}

export function ReportsScreen() {
  const app = useConsole((s) => s.app);
  const me = useConsole((s) => s.me);
  const dispatch = useConsole((s) => s.dispatchUi);
  const applyData = useConsole((s) => s.applyData);
  const toast = useConsole((s) => s.toast);
  const canGenerate = me?.permissions.includes("report:generate") ?? false;
  const canExport = me?.permissions.includes("report:export") ?? false;
  const list = useFetch<ReportRow[]>(canGenerate ? `/api/reports?v=${app.report?.id ?? ""}${app.lastExport?.reportId ?? ""}` : null);
  const [busy, setBusy] = useState(false);
  const draft = app.reportDraft;
  const ready = Boolean(draft?.range);

  const generate = async () => {
    if (!draft?.range) return;
    setBusy(true);
    try {
      const params = { type: draft.type, start: draft.range.start, end: draft.range.end };
      const out = await api<{ reportId: string; rowCount: number }>("/api/reports", { body: params });
      applyData("generateReport", params, out);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Generate failed");
    } finally {
      setBusy(false);
    }
  };
  const exportIt = async () => {
    if (!app.report) return;
    setBusy(true);
    try {
      const out = await api<{ rows: number; filename: string; bytes: number }>(`/api/reports/${app.report.id}/export`, { body: {} });
      applyData("exportReport", {}, out);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Export failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Reports</h1>
      {!canGenerate && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
          <Lock className="size-4" /> Your role ({me?.role}) lacks <code>report:generate</code> and <code>report:export</code> (finance_analyst, admin).
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Report builder</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <DateRangePicker />
          <div className="flex flex-wrap gap-2" data-intent-target="report-builder">
            {REPORT_TYPES.map((t) => (
              <Button key={t} size="sm" variant={draft?.type === t ? "default" : "outline"} disabled={!canGenerate} onClick={() => dispatch("openReportBuilder", { type: t }, "manual")}>
                <FileSpreadsheet /> {REPORT_LABELS[t]}
              </Button>
            ))}
          </div>
          <div className="rounded-lg bg-muted/40 p-3 text-sm">
            {draft ? (
              <>
                Draft: <b>{REPORT_LABELS[draft.type]}</b>{" "}
                {draft.range ? `${draft.range.start} → ${draft.range.end}` : <span className="text-muted-foreground">(set a date range)</span>}
              </>
            ) : (
              <span className="text-muted-foreground">Pick a report type to open the builder.</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" data-intent-target="generate-report" disabled={!ready || busy || !canGenerate} onClick={generate}>
              Generate
            </Button>
            <Button size="sm" variant="outline" data-intent-target="export-report" disabled={!app.report || busy || !canExport} onClick={exportIt}>
              Export CSV
            </Button>
            {app.report && (
              <span className="text-sm text-muted-foreground">
                Generated: {REPORT_LABELS[app.report.type]}, {app.report.rowCount} rows
              </span>
            )}
          </div>
          {app.lastExport && (
            <div className="flex items-center gap-3 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-900 dark:bg-emerald-950/40" data-testid="last-export">
              <Download className="size-4 text-emerald-700" />
              <span>
                <b>{app.lastExport.filename}</b> — {app.lastExport.rows} rows, {(app.lastExport.bytes / 1024).toFixed(1)} KB (verified)
              </span>
              <a className="ml-auto text-sm font-medium underline" href={`/api/reports/${app.lastExport.reportId}/download`}>
                Download
              </a>
            </div>
          )}
        </CardContent>
      </Card>
      {canGenerate && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Recent reports</CardTitle>
          </CardHeader>
          <CardContent>
            <ErrorNote error={list.error} />
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Range</TableHead>
                  <TableHead>Rows</TableHead>
                  <TableHead>Engine</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data?.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{REPORT_LABELS[r.type as keyof typeof REPORT_LABELS] ?? r.type}</TableCell>
                    <TableCell className="text-xs">
                      {r.rangeStart} → {r.rangeEnd}
                    </TableCell>
                    <TableCell className="tabular-nums">{r.rowCount}</TableCell>
                    <TableCell>{r.engine}</TableCell>
                    <TableCell>{r.status}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
