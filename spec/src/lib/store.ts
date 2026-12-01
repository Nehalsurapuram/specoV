"use client";

import { create } from "zustand";
import { getAction } from "./actions/graph";
import { INITIAL_STATE, type AppState, type Role, type Snapshot } from "./app-state";
import { applyEvent, emptyState, type WorkflowEvent, type WorkflowState } from "./workflow-types";

export interface Me {
  id: string;
  name: string;
  role: Role;
  permissions: string[];
  llm: "mock" | "anthropic";
  demo: boolean;
}

export type SimulateChoice = { action: "generateReport" | "exportReport" | "runDiagnosis"; mode: "transient" | "persistent" | "outage" } | null;

export interface Cursor {
  target: string;
  label: string;
  key: number;
}

export interface DiagnosisView {
  paymentId: string;
  rootCause: string;
  code: string;
  explanation: string;
  recommendation: string;
  evidence: Array<{ seq: number; type: string; message: string }>;
  security: Array<{ seq: number; pattern: string }>;
}

export interface Toast {
  id: number;
  kind: "info" | "error";
  text: string;
}

interface ConsoleStore {
  app: AppState;
  me: Me | null;
  cursor: Cursor | null;
  workflows: Record<string, WorkflowState>;
  activeId: string | null;
  simulate: SimulateChoice;
  toasts: Toast[];
  commandOpen: boolean;
  /** Latest diagnosis per payment (from manual runs or workflow step results). */
  diagnosisCache: Record<string, DiagnosisView>;

  /** THE way UI state changes — used by manual clicks and by the intent engine alike. */
  dispatchUi(actionId: string, params: unknown, source: "manual" | "intent"): { ok: boolean; reason?: string };
  /** Applies a data action's effect once the server returned its output. */
  applyData(actionId: string, params: unknown, output: unknown): void;
  restore(state: AppState): void;
  /** Browser navigation (back/forward/deep link) → store. */
  syncFromUrl(partial: Partial<AppState>): void;
  closePanel(): void;
  setMe(me: Me | null): void;
  setCursor(c: Omit<Cursor, "key"> | null): void;
  startWorkflow(id: string): void;
  addEvents(id: string, events: WorkflowEvent[]): void;
  setSimulate(s: SimulateChoice): void;
  toast(kind: Toast["kind"], text: string): void;
  dismissToast(id: number): void;
  setCommandOpen(open: boolean): void;
  cacheDiagnosis(d: DiagnosisView): void;
}

let toastId = 0;
let cursorKey = 0;

export const useConsole = create<ConsoleStore>((set, get) => ({
  app: INITIAL_STATE,
  me: null,
  cursor: null,
  workflows: {},
  activeId: null,
  simulate: null,
  toasts: [],
  commandOpen: false,
  diagnosisCache: {},

  dispatchUi(actionId, params, source) {
    const action = getAction(actionId);
    if (!action || action.kind !== "ui") return { ok: false, reason: `Unknown UI action ${actionId}` };
    const app = get().app;
    const pre = action.pre(app, params);
    if (pre !== null) {
      if (source === "manual") get().toast("info", pre);
      return { ok: false, reason: pre };
    }
    set({ app: action.effect(app, params) });
    return { ok: true };
  },
  applyData(actionId, params, output) {
    const action = getAction(actionId);
    if (!action) return;
    set({ app: action.effect(get().app, params, output) });
  },
  restore(state) {
    set({ app: state });
  },
  syncFromUrl(partial) {
    set({ app: { ...get().app, ...partial } });
  },
  closePanel() {
    set({ app: { ...get().app, openPanel: null } });
  },
  setMe(me) {
    set({ me });
  },
  setCursor(c) {
    set({ cursor: c ? { ...c, key: ++cursorKey } : null });
  },
  startWorkflow(id) {
    set({ activeId: id, workflows: { ...get().workflows, [id]: get().workflows[id] ?? emptyState(id) } });
  },
  addEvents(id, events) {
    const cur = get().workflows[id] ?? emptyState(id);
    set({ workflows: { ...get().workflows, [id]: events.reduce(applyEvent, cur) } });
  },
  setSimulate(s) {
    set({ simulate: s });
  },
  toast(kind, text) {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { id, kind, text }].slice(-4) });
    setTimeout(() => get().dismissToast(id), 5000);
  },
  dismissToast(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
  setCommandOpen(open) {
    set({ commandOpen: open });
  },
  cacheDiagnosis(d) {
    set({ diagnosisCache: { ...get().diagnosisCache, [d.paymentId]: d } });
  },
}));

/**
 * What the user is ACTUALLY looking at: store state plus what the URL and DOM show.
 * Sent to the server so it can verify UI steps against observed reality.
 */
export function getStateSnapshot(): Snapshot {
  const app = useConsole.getState().app;
  const attr = (name: string) => document.querySelector(`[${name}]`)?.getAttribute(name) ?? null;
  const list = (v: string | null) => (v ? v.split(",").filter(Boolean) : []);
  const panel = attr("data-open-panel");
  return {
    ...app,
    rendered: {
      pathname: window.location.pathname,
      compareIds: window.location.pathname === "/compare" ? list(attr("data-compare-ids")) : undefined,
      selectedRows: window.location.pathname === "/products" ? list(attr("data-selected-rows")) : undefined,
      panel: window.location.pathname.startsWith("/payments/") ? (panel === "none" ? null : panel) : undefined,
    },
  };
}

/** URL → partial AppState (deep links, back/forward). */
export function stateFromUrl(pathname: string, search: string): Partial<AppState> {
  const q = new URLSearchParams(search);
  const from = q.get("from");
  const to = q.get("to");
  const range = from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) ? { start: from, end: to } : undefined;
  const m = /^\/payments\/(pay_\d+)$/.exec(pathname);
  const partial: Partial<AppState> = { route: pathname };
  if (m) {
    partial.openPaymentId = m[1]!;
    const panel = q.get("panel");
    partial.openPanel = panel === "events" || panel === "diagnosis" ? panel : null;
  } else {
    partial.openPaymentId = null;
    partial.openPanel = null;
  }
  if (pathname === "/compare") {
    const ids = (q.get("ids") ?? "").split(",").filter((x) => /^prd_\d+$/.test(x));
    if (ids.length) partial.compareIds = ids;
  }
  if (pathname === "/payments") {
    partial.filters = { category: null, status: q.get("status"), method: q.get("method") };
    if (range) partial.dateRange = range;
  }
  if (pathname === "/products" && q.get("category")) {
    partial.filters = { category: q.get("category"), status: null, method: null };
  }
  if (pathname === "/reports" && range) partial.dateRange = range;
  return partial;
}
