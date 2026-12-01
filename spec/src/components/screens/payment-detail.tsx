"use client";

import { ListTree, ShieldAlert, Stethoscope, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { useConsole, type DiagnosisView } from "@/lib/store";
import { cn } from "@/lib/utils";
import { PaymentsLink, STATUS_COLOR } from "./payments";
import { ErrorNote, useFetch } from "./use-fetch";

interface Payment {
  id: string;
  status: string;
  amount: number;
  method: string;
  failureCode: string | null;
  createdAt: string;
  order: { id: string; customer: string; status: string; total: number };
}
interface PEvent {
  seq: number;
  type: string;
  message: string;
  createdAt: string;
}

export function PaymentDetailScreen() {
  const app = useConsole((s) => s.app);
  const dispatch = useConsole((s) => s.dispatchUi);
  const applyData = useConsole((s) => s.applyData);
  const closePanel = useConsole((s) => s.closePanel);
  const cacheDiagnosis = useConsole((s) => s.cacheDiagnosis);
  const toast = useConsole((s) => s.toast);
  const id = app.openPaymentId ?? "";
  const payment = useFetch<Payment>(id ? `/api/payments/${id}` : null);
  const showEvents = app.openPanel === "events" || app.openPanel === "diagnosis";
  const events = useFetch<PEvent[]>(id && showEvents ? `/api/payments/${id}/events` : null);
  const diagnosis = useConsole((s) => s.diagnosisCache[id] ?? null);
  const [busy, setBusy] = useState(false);
  const shownDiagnosis = app.openPanel === "diagnosis" && app.diagnosis?.paymentId === id ? diagnosis : null;
  const cited = new Set(shownDiagnosis?.evidence.map((e) => e.seq) ?? []);
  const flagged = new Set(shownDiagnosis?.security.map((e) => e.seq) ?? []);

  const runDiagnosis = async () => {
    setBusy(true);
    try {
      const d = await api<DiagnosisView>(`/api/payments/${id}/diagnosis`, { body: {} });
      cacheDiagnosis(d);
      applyData("runDiagnosis", { paymentId: id }, d);
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Diagnosis failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-open-panel={app.openPanel ?? "none"}>
      <div className="flex items-center gap-2">
        <PaymentsLink />
        <h1 className="font-mono text-xl font-semibold">{id}</h1>
      </div>
      <ErrorNote error={payment.error} />
      {payment.data && (
        <Card>
          <CardContent className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <div className="text-xs text-muted-foreground">Status</div>
              <div className={cn("font-semibold", STATUS_COLOR[payment.data.status])}>
                {payment.data.status} {payment.data.failureCode && <span className="font-normal">({payment.data.failureCode})</span>}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Amount</div>
              <div className="font-semibold tabular-nums">${payment.data.amount.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Customer</div>
              <div>{payment.data.order.customer}</div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">Method · Order</div>
              <div>
                {payment.data.method} · <span className="font-mono text-xs">{payment.data.order.id}</span>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={showEvents ? "secondary" : "outline"} data-intent-target="open-event-log" onClick={() => dispatch("openEventLog", {}, "manual")}>
          <ListTree /> Event log
        </Button>
        <Button
          size="sm"
          data-intent-target="run-diagnosis"
          disabled={busy || app.openPanel !== "events" || payment.data?.status !== "failed"}
          onClick={runDiagnosis}
        >
          <Stethoscope /> {busy ? "Diagnosing…" : "Run diagnosis"}
        </Button>
        {app.openPanel && (
          <Button size="sm" variant="ghost" onClick={closePanel}>
            <X /> Close panel
          </Button>
        )}
      </div>
      {shownDiagnosis && (
        <Card className="border-sky-300 dark:border-sky-900" data-testid="diagnosis">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Stethoscope className="size-4 text-sky-600" /> Root cause: {shownDiagnosis.rootCause}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>{shownDiagnosis.explanation}</p>
            <p>
              <b>Next step:</b> {shownDiagnosis.recommendation}
            </p>
            <p className="text-xs text-muted-foreground">
              Evidence: events {shownDiagnosis.evidence.map((e) => `#${e.seq} ${e.type}`).join(", ")}
            </p>
            {shownDiagnosis.security.length > 0 && (
              <div className="flex gap-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
                <ShieldAlert className="size-4 shrink-0" />
                Event {shownDiagnosis.security.map((s) => `#${s.seq}`).join(", ")} contains instruction-like text. It was treated as data and ignored.
              </div>
            )}
          </CardContent>
        </Card>
      )}
      {showEvents && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Event log</CardTitle>
          </CardHeader>
          <CardContent>
            <ErrorNote error={events.error} />
            <ol className="space-y-1 text-sm">
              {events.data?.map((e) => (
                <li
                  key={e.seq}
                  className={cn(
                    "flex gap-3 rounded-md px-2 py-1",
                    cited.has(e.seq) && "bg-sky-50 ring-1 ring-sky-300 dark:bg-sky-950/40",
                    flagged.has(e.seq) && "bg-red-50 ring-1 ring-red-300 dark:bg-red-950/40",
                  )}
                >
                  <span className="w-6 text-right font-mono text-xs text-muted-foreground">#{e.seq}</span>
                  <span className="w-48 shrink-0 font-mono text-xs">{e.type}</span>
                  {/* Rendered as text: stored messages are data, never markup or instructions. */}
                  <span className="min-w-0 flex-1 break-words">{e.message}</span>
                  <span className="text-xs text-muted-foreground">{new Date(e.createdAt).toLocaleTimeString()}</span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
