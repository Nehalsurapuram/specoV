import { renderOf, type AppState, type Snapshot } from "@/lib/app-state";
import { applyAction } from "@/lib/actions/graph";
import { applyEvent, emptyState, type WorkflowState } from "@/lib/workflow-types";
import type { Db } from "../db/client";
import type { Actor } from "../rbac";
import { advance, getWorkflowEvents, reportUiStep, type EngineOptions } from "../workflow/engine";
import { listEvents } from "../workflow/events";

/** A browser that misbehaves on purpose for a given action (to exercise UI verification). */
export type BrowserFault = (actionId: string, attempt: number, state: AppState) => AppState | null;

/**
 * Headless stand-in for the browser half of the engine (tests + evals): performs requested UI
 * steps with the SAME reducer the real Zustand store uses, renders, and reports the observed
 * snapshot — exactly what use-workflow-runner does in the real UI.
 */
export async function driveWorkflow(
  db: Db,
  actor: Actor,
  workflowId: string,
  start: AppState,
  opts: EngineOptions,
  fault?: BrowserFault,
): Promise<{ state: AppState; wf: WorkflowState }> {
  let ui = start;
  let seen = 0;
  const params = new Map<number, Record<string, unknown>>();
  for (let guard = 0; guard < 80; guard++) {
    const status = await advance(db, workflowId, opts);
    let reported = false;
    for (const e of await listEvents(db, workflowId, seen)) {
      seen = e.seq;
      if (e.type === "plan.generated") for (const s of e.payload.steps) params.set(s.index, s.params);
      if (e.type === "step.result") ui = applyAction(ui, e.payload.actionId, params.get(e.payload.index) ?? {}, e.payload.output);
      if (e.type === "ui.restore") ui = e.payload.state;
      if (e.type === "step.ui_request") {
        ui = fault?.(e.payload.actionId, e.payload.attempt, ui) ?? applyAction(ui, e.payload.actionId, e.payload.params);
        const snap: Snapshot = { ...ui, rendered: renderOf(ui) };
        await reportUiStep(db, actor, workflowId, e.payload.index, snap, opts);
        reported = true;
      }
    }
    if (!reported && status !== "running" && status !== "waiting_for_browser") break;
  }
  const all = await getWorkflowEvents(db, actor, workflowId);
  return { state: ui, wf: all.reduce(applyEvent, emptyState(workflowId)) };
}
