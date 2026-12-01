"use client";

import { FileSpreadsheet, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { REPORT_LABELS, type ReportType } from "@/lib/app-state";
import { useConsole } from "@/lib/store";
import type { WorkflowState } from "@/lib/workflow-types";

function kb(n: number) {
  return n > 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
}

/** Lists exactly what will happen, with the dry-run preview, before any high-risk step runs. */
export function ConfirmDialog({ wf }: { wf: WorkflowState | undefined }) {
  const [busy, setBusy] = useState(false);
  const toast = useConsole((s) => s.toast);
  const open = wf?.status === "awaiting_confirmation";
  if (!wf) return null;

  const act = async (kind: "confirm" | "cancel") => {
    setBusy(true);
    try {
      await api(`/api/workflows/${wf.id}/${kind}`, { body: kind === "confirm" ? { planHash: wf.plan?.planHash } : {} });
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && act("cancel")}>
      <DialogContent className="sm:max-w-xl" data-testid="confirm-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-amber-600" /> Confirm high-risk actions
          </DialogTitle>
          <DialogDescription>“{wf.intent}” → {wf.goal?.label}. Nothing has been written yet; this is a dry run.</DialogDescription>
        </DialogHeader>
        <ol className="space-y-1 text-sm">
          {wf.steps.map((s) => (
            <li key={s.index} className="flex items-center gap-2">
              <span className="w-5 text-right text-muted-foreground">{s.index + 1}.</span>
              <span className={s.risk === "high" ? "font-semibold" : ""}>{s.description}</span>
              {s.risk === "high" && <span className="rounded bg-amber-100 px-1.5 text-[10px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">HIGH RISK</span>}
            </li>
          ))}
        </ol>
        {wf.previews?.map((p) => (
          <div key={p.index} className="rounded-lg border bg-muted/30 p-3 text-sm">
            <div className="mb-2 flex items-center gap-1.5 font-medium">
              <FileSpreadsheet className="size-4" />
              {p.actionId === "exportReport" ? "Export preview" : "Report preview"} · {REPORT_LABELS[p.preview.type as ReportType] ?? p.preview.type}
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
              <span className="text-muted-foreground">Before</span>
              <span className="text-muted-foreground">After</span>
              <span>No report for this range</span>
              <span>
                <b>{p.preview.rowCount}</b> rows, {p.preview.range.start} → {p.preview.range.end}
              </span>
              <span>—</span>
              <span>
                {p.actionId === "exportReport" ? `CSV file ≈ ${kb(p.preview.estimatedBytes)}` : `Totals: $${p.preview.totals.total_usd?.toLocaleString() ?? 0}`}
              </span>
            </div>
            <div className="mt-2 text-xs">
              Columns: {p.preview.columns.map((c) => (
                <code key={c} className={`mr-1 rounded px-1 ${p.preview.redactedColumns.includes(c) ? "bg-amber-100 line-through decoration-amber-600 dark:bg-amber-950" : "bg-muted"}`}>
                  {c}
                </code>
              ))}
            </div>
            {p.preview.redactedColumns.length > 0 && (
              <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
                {p.preview.redactedColumns.join(", ")} will be redacted for your role (needs pii:view).
              </p>
            )}
          </div>
        ))}
        <p className="text-xs text-muted-foreground">Plan hash {wf.plan?.planHash.slice(0, 12)}… — the server refuses to run a plan that differs from this preview.</p>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => act("cancel")}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => act("confirm")} data-testid="confirm-run">
            Confirm and run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
