"use client";

import { useEffect, useRef } from "react";
import { api } from "@/lib/api";
import { getAction } from "@/lib/actions/graph";
import { getStateSnapshot, useConsole, type DiagnosisView } from "@/lib/store";
import type { WorkflowEvent } from "@/lib/workflow-types";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

/**
 * Subscribes to the active workflow's SSE stream and plays the browser's part:
 * - step.ui_request → move the action cursor to the target, dispatch the SAME store action a
 *   manual click would, let React render, then report the observed snapshot for verification
 * - step.result → apply the data action's effect to the UI (e.g. show the diagnosis)
 * - ui.restore → roll the UI back to the snapshot taken when the workflow started
 */
export function useWorkflowRunner() {
  const activeId = useConsole((s) => s.activeId);
  const handled = useRef(new Set<string>());
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!activeId) return;
    const id = activeId;
    const es = new EventSource(`/api/workflows/${id}/events`);
    const store = useConsole.getState;

    const performUi = async (e: Extract<WorkflowEvent, { type: "step.ui_request" }>) => {
      const action = getAction(e.payload.actionId);
      store().setCursor({ target: e.payload.target, label: action?.describe(e.payload.params) ?? e.payload.actionId });
      await wait(650); // let the cursor travel so the movement is visible
      store().dispatchUi(e.payload.actionId, e.payload.params, "intent");
      await frames();
      await wait(250); // allow route change + render
      try {
        await api(`/api/workflows/${id}/steps/${e.payload.index}/report`, { body: { snapshot: getStateSnapshot() } });
      } catch (err) {
        store().toast("error", err instanceof Error ? err.message : "Failed to report step");
      }
    };

    es.onmessage = (msg) => {
      const e = JSON.parse(msg.data) as WorkflowEvent;
      store().addEvents(id, [e]);
      if (e.type === "step.ui_request") {
        const key = `${e.payload.index}:${e.payload.attempt}`;
        if (handled.current.has(key)) return;
        handled.current.add(key);
        queue.current = queue.current.then(() => performUi(e));
      } else if (e.type === "step.result") {
        const key = `result:${e.seq}`;
        if (handled.current.has(key)) return;
        handled.current.add(key);
        const step = store().workflows[id]?.steps.find((s) => s.index === e.payload.index);
        queue.current = queue.current.then(async () => {
          store().setCursor({ target: getAction(e.payload.actionId)?.target(step?.params ?? {}) ?? "", label: e.payload.summary });
          await wait(300);
          if (e.payload.actionId === "runDiagnosis") store().cacheDiagnosis(e.payload.output as DiagnosisView);
          store().applyData(e.payload.actionId, step?.params ?? {}, e.payload.output);
        });
      } else if (e.type === "ui.restore") {
        queue.current = queue.current.then(async () => store().restore(e.payload.state));
      } else if (e.type === "workflow.status" && e.payload.to !== "running") {
        queue.current = queue.current.then(async () => store().setCursor(null));
      }
    };
    es.addEventListener("end", () => {
      es.close();
      queue.current = queue.current.then(async () => store().setCursor(null));
    });
    // "reconnect": the server closed near maxDuration; EventSource reconnects with Last-Event-ID.
    return () => es.close();
  }, [activeId]);
}
