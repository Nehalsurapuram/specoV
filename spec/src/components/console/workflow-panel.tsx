"use client";

import { Info, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { api } from "@/lib/api";
import { useConsole } from "@/lib/store";
import { DecisionTrailView, ManualVsIntent, StatusBadge, Timeline } from "./timeline";

const UNDO_MS = 60_000;

export function WorkflowPanel() {
  const wf = useConsole((s) => (s.activeId ? s.workflows[s.activeId] : undefined));
  const toast = useConsole((s) => s.toast);
  const [why, setWhy] = useState(false);
  const [closed, setClosed] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Undo window starts when the server recorded "completed" (from the event timestamp).
  const doneAt = wf?.status === "completed" && wf.steps.length && wf.statusAt ? Date.parse(wf.statusAt) : null;

  useEffect(() => {
    if (!doneAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [doneAt]);

  if (!wf || closed === wf.id) return null;
  const undoLeft = doneAt ? Math.max(0, Math.ceil((UNDO_MS - (now - doneAt)) / 1000)) : 0;
  const reversible = wf.steps.some((s) => s.kind === "data" && s.reversible && s.status === "succeeded" && s.actionId !== "runDiagnosis");

  return (
    <aside className="flex w-full flex-col gap-3 border-l bg-background p-4 lg:w-[380px]" data-testid="workflow-panel">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs text-muted-foreground">Intent</div>
          <div className="truncate font-medium">“{wf.intent || "…"}”</div>
          {wf.goal && <div className="text-xs text-muted-foreground">Goal: {wf.goal.label}</div>}
        </div>
        <div className="flex items-center gap-1">
          <StatusBadge status={wf.status} />
          <Button size="icon-sm" variant="ghost" onClick={() => setClosed(wf.id)} aria-label="Close panel">
            <X />
          </Button>
        </div>
      </div>
      <ManualVsIntent wf={wf} />
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        <Timeline wf={wf} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => setWhy(true)} data-testid="why-button">
          <Info /> Why did it do this?
        </Button>
        {undoLeft > 0 && reversible && (
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                await api(`/api/workflows/${wf.id}/undo`, { body: {} });
              } catch (e) {
                toast("error", e instanceof Error ? e.message : "Undo failed");
              }
            }}
          >
            <Undo2 /> Undo ({undoLeft}s)
          </Button>
        )}
        {wf.llm && <span className="self-center text-[10px] text-muted-foreground">model: {wf.llm}</span>}
      </div>
      <Sheet open={why} onOpenChange={setWhy}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Why did it do this?</SheetTitle>
          </SheetHeader>
          <div className="px-4 pb-6">
            <DecisionTrailView wf={wf} />
          </div>
        </SheetContent>
      </Sheet>
    </aside>
  );
}
