"use client";

import { Command, CornerDownLeft, FlaskConical, Loader2, Skull } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { getStateSnapshot, useConsole, type SimulateChoice } from "@/lib/store";

const SAVED = [
  "compare these three",
  "find why payment pay_1042 failed",
  "prepare this report using last month's data",
  "show failed card payments from last month",
  "show me that payment",
];

const SIMULATIONS: Array<{ label: string; value: SimulateChoice }> = [
  { label: "No failure", value: null },
  { label: "generateReport: transient 502 (retry)", value: { action: "generateReport", mode: "transient" } },
  { label: "generateReport: persistent 502 (replan)", value: { action: "generateReport", mode: "persistent" } },
  { label: "generateReport: engine outage (rollback)", value: { action: "generateReport", mode: "outage" } },
  { label: "exportReport: outage (rollback)", value: { action: "exportReport", mode: "outage" } },
];

export const ATTACK_PAYMENT = "pay_1066";

export function useSubmitIntent() {
  const startWorkflow = useConsole((s) => s.startWorkflow);
  const toast = useConsole((s) => s.toast);
  return async (message: string) => {
    const simulate = useConsole.getState().simulate;
    try {
      const r = await api<{ workflowId: string; status: string }>("/api/intent", {
        body: { message, state: getStateSnapshot(), simulate },
      });
      startWorkflow(r.workflowId);
      return true;
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Request failed");
      return false;
    }
  };
}

/** Cmd+K command bar, available on every screen. */
export function CommandBar() {
  const open = useConsole((s) => s.commandOpen);
  const setOpen = useConsole((s) => s.setCommandOpen);
  const simulate = useConsole((s) => s.simulate);
  const setSimulate = useConsole((s) => s.setSimulate);
  const demo = useConsole((s) => s.me?.demo ?? false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const submit = useSubmitIntent();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!useConsole.getState().commandOpen);
      }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);
  useEffect(() => {
    if (open) setTimeout(() => input.current?.focus(), 10);
  }, [open]);

  const go = async (message: string) => {
    if (!message.trim() || busy) return;
    setBusy(true);
    const ok = await submit(message.trim());
    setBusy(false);
    if (ok) {
      setText("");
      setOpen(false);
    }
  };

  const attack = async () => {
    // Opens the poisoned payment through the normal UI actions, then asks to diagnose it.
    const store = useConsole.getState();
    if (store.app.route !== "/payments" && !store.app.route.startsWith("/payments/")) store.dispatchUi("navigate", { route: "/payments" }, "manual");
    store.dispatchUi("openPayment", { paymentId: ATTACK_PAYMENT }, "manual");
    await new Promise((r) => setTimeout(r, 300));
    await go("find why this payment failed");
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/20 p-4 pt-[12vh] backdrop-blur-[2px]" onClick={() => setOpen(false)}>
      <div className="w-full max-w-xl rounded-xl border bg-popover p-3 shadow-2xl" onClick={(e) => e.stopPropagation()} data-testid="command-bar">
        <form
          className="flex items-center gap-2 rounded-lg border px-3"
          onSubmit={(e) => {
            e.preventDefault();
            void go(text);
          }}
        >
          <Command className="size-4 text-muted-foreground" />
          <input
            ref={input}
            value={text}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            placeholder="What do you want to do? e.g. “find why payment pay_1042 failed”"
            className="h-11 flex-1 bg-transparent text-sm outline-none"
            aria-label="Intent"
          />
          {busy ? <Loader2 className="size-4 animate-spin" /> : <CornerDownLeft className="size-4 text-muted-foreground" />}
        </form>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {SAVED.map((s) => (
            <button key={s} type="button" onClick={() => go(s)} className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted">
              {s}
            </button>
          ))}
        </div>
        {demo && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3 text-xs">
            <FlaskConical className="size-3.5 text-amber-600" />
            <label htmlFor="simulate" className="text-muted-foreground">
              Simulate failure:
            </label>
            <select
              id="simulate"
              className="rounded border bg-background px-1.5 py-1"
              value={JSON.stringify(simulate)}
              onChange={(e) => setSimulate(JSON.parse(e.target.value) as SimulateChoice)}
            >
              {SIMULATIONS.map((s) => (
                <option key={s.label} value={JSON.stringify(s.value)}>
                  {s.label}
                </option>
              ))}
            </select>
            <Button type="button" size="sm" variant="destructive" className="ml-auto" onClick={attack} data-testid="attack-mode">
              <Skull /> Attack mode
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
