"use client";

import { Pause, Play, SkipBack } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { applyEvent, emptyState, type WorkflowEvent } from "@/lib/workflow-types";
import { DecisionTrailView, ManualVsIntent, StatusBadge, Timeline } from "../console/timeline";
import type { HistoryRow } from "./history";
import { ErrorNote, useFetch } from "./use-fetch";

function describe(e: WorkflowEvent): string {
  switch (e.type) {
    case "workflow.status":
      return `status → ${e.payload.to}`;
    case "step.status":
      return `step ${e.payload.index + 1} ${e.payload.actionId}: ${e.payload.from} → ${e.payload.to}`;
    case "step.ui_request":
      return `browser asked to ${e.payload.actionId} (attempt ${e.payload.attempt})`;
    case "step.verification":
      return `verify step ${e.payload.index + 1}: ${e.payload.ok ? "ok" : "FAILED"}`;
    case "recovery":
      return `recovery: ${e.payload.rung}`;
    case "security":
      return `security: ${e.payload.kind}`;
    default:
      return e.type;
  }
}

/** Plays back any past workflow from workflow_events with a scrubber (Phase 17). */
const subscribe = (cb: () => void) => {
  window.addEventListener("popstate", cb);
  return () => window.removeEventListener("popstate", cb);
};

function useUrlId(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => new URLSearchParams(window.location.search).get("id"),
    () => null,
  );
}

export function ReplayScreen() {
  const urlId = useUrlId();
  const [picked, setPicked] = useState<string | null>(null);
  const id = picked ?? urlId;
  const list = useFetch<HistoryRow[]>("/api/workflows");
  const events = useFetch<WorkflowEvent[]>(id ? `/api/workflows/${id}` : null);
  /** null = "at the end" (newest event). */
  const [posState, setPos] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const total = events.data?.length ?? 0;
  const pos = posState ?? total;

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      setPos((p) => {
        const cur = p ?? total;
        if (cur >= total) {
          setPlaying(false);
          return cur;
        }
        return cur + 1;
      });
    }, 450);
    return () => clearInterval(t);
  }, [playing, total]);

  const state = useMemo(() => (events.data ?? []).slice(0, pos).reduce(applyEvent, emptyState(id ?? "")), [events.data, pos, id]);
  const current = events.data?.[pos - 1];

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Replay</h1>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="h-8 max-w-full rounded-md border bg-background px-2 text-sm"
          value={id ?? ""}
          onChange={(e) => {
            setPicked(e.target.value || null);
            setPos(null);
            window.history.replaceState(null, "", e.target.value ? `/replay?id=${e.target.value}` : "/replay");
          }}
          aria-label="Workflow"
        >
          <option value="">Pick a workflow…</option>
          {list.data?.map((w) => (
            <option key={w.id} value={w.id}>
              {new Date(w.createdAt).toLocaleTimeString()} · {w.userName} · “{w.intent.slice(0, 50)}” · {w.status}
            </option>
          ))}
        </select>
      </div>
      <ErrorNote error={events.error} />
      {events.data && (
        <>
          <div className="flex items-center gap-2 rounded-xl border p-3">
            <Button size="icon-sm" variant="outline" onClick={() => setPos(0)} aria-label="Rewind">
              <SkipBack />
            </Button>
            <Button
              size="icon-sm"
              variant="outline"
              onClick={() => {
                if (pos >= total) setPos(0);
                setPlaying(!playing);
              }}
              aria-label={playing ? "Pause" : "Play"}
            >
              {playing ? <Pause /> : <Play />}
            </Button>
            <input type="range" min={0} max={total} value={pos} onChange={(e) => setPos(Number(e.target.value))} className="flex-1 accent-sky-600" aria-label="Scrubber" />
            <span className="w-20 text-right text-xs tabular-nums text-muted-foreground">
              {pos}/{total}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{current ? `#${current.seq} ${describe(current)} · ${new Date(current.at).toLocaleTimeString()}` : "Start"}</p>
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-1">
              <CardHeader>
                <CardTitle className="flex items-center justify-between text-base">
                  Timeline <StatusBadge status={state.status} />
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="text-sm">“{state.intent}”</div>
                <ManualVsIntent wf={state} />
                <Timeline wf={state} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">UI state at this point</CardTitle>
              </CardHeader>
              <CardContent>
                {state.ui ? (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">route</dt>
                    <dd className="font-mono">{state.ui.route}</dd>
                    <dt className="text-muted-foreground">selection</dt>
                    <dd className="font-mono">{state.ui.selection.join(", ") || "—"}</dd>
                    <dt className="text-muted-foreground">compare</dt>
                    <dd className="font-mono">{state.ui.compareIds.join(", ") || "—"}</dd>
                    <dt className="text-muted-foreground">payment</dt>
                    <dd className="font-mono">{state.ui.openPaymentId ?? "—"}</dd>
                    <dt className="text-muted-foreground">panel</dt>
                    <dd className="font-mono">{state.ui.openPanel ?? "—"}</dd>
                    <dt className="text-muted-foreground">date range</dt>
                    <dd className="font-mono">{state.ui.dateRange ? `${state.ui.dateRange.start} → ${state.ui.dateRange.end}` : "—"}</dd>
                    <dt className="text-muted-foreground">diagnosis</dt>
                    <dd>{state.ui.diagnosis?.rootCause ?? "—"}</dd>
                    <dt className="text-muted-foreground">report</dt>
                    <dd>{state.ui.report ? `${state.ui.report.type}, ${state.ui.report.rowCount} rows` : "—"}</dd>
                    <dt className="text-muted-foreground">export</dt>
                    <dd>{state.ui.lastExport ? state.ui.lastExport.filename : "—"}</dd>
                  </dl>
                ) : (
                  <p className="text-sm text-muted-foreground">—</p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Decision trail</CardTitle>
              </CardHeader>
              <CardContent>
                <DecisionTrailView wf={state} />
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
