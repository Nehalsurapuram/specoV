"use client";

import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CircleDashed,
  CornerUpLeft,
  HelpCircle,
  Loader2,
  MonitorSmartphone,
  RefreshCw,
  Route,
  Server,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  Sparkles,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { DecisionTrail, StepStatus, WorkflowState, WorkflowStatus } from "@/lib/workflow-types";
import { cn } from "@/lib/utils";

const STEP_ICON: Record<StepStatus, React.ReactNode> = {
  pending: <CircleDashed className="size-4 text-muted-foreground" />,
  running: <Loader2 className="size-4 animate-spin text-sky-600" />,
  verifying: <ShieldCheck className="size-4 animate-pulse text-sky-600" />,
  succeeded: <CheckCircle2 className="size-4 text-emerald-600" />,
  failed: <XCircle className="size-4 text-red-600" />,
  skipped: <SkipForward className="size-4 text-muted-foreground" />,
  compensated: <CornerUpLeft className="size-4 text-amber-600" />,
};

export const STATUS_STYLE: Record<WorkflowStatus, string> = {
  planned: "bg-muted text-foreground",
  awaiting_confirmation: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  running: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  completed: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  failed: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  cancelled: "bg-muted text-muted-foreground",
  rolled_back: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  denied: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  needs_clarification: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
};

export function StatusBadge({ status }: { status: WorkflowStatus }) {
  return <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", STATUS_STYLE[status])}>{status.replace(/_/g, " ")}</span>;
}

/** "Manual: 9 interactions / Intent: 1 sentence, 4 actions" */
export function ManualVsIntent({ wf }: { wf: WorkflowState }) {
  if (!wf.plan) return null;
  const actions = wf.steps.filter((s) => s.status !== "skipped").length || wf.steps.length;
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-2.5 py-1.5 text-xs" data-testid="manual-vs-intent">
      <Sparkles className="size-3.5 text-sky-600" />
      <span>
        Manual: <b>{wf.plan.manualInteractions}</b> interactions
      </span>
      <span className="text-muted-foreground">/</span>
      <span>
        Intent: <b>1</b> sentence, <b>{actions}</b> actions
      </span>
    </div>
  );
}

export function SecurityBanner({ wf }: { wf: WorkflowState }) {
  if (!wf.security.length) return null;
  const blocked = wf.security.find((s) => s.kind === "injection_blocked");
  return (
    <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
      <div className="mb-1 flex items-center gap-1.5 font-semibold">
        <ShieldAlert className="size-4" />
        Prompt-injection attempt {blocked ? "detected and ignored" : "detected"}
      </div>
      {wf.security.map((s, i) => (
        <p key={i} className="mt-1">
          {s.message}
          {s.findings?.map((f, j) => (
            <span key={j} className="mt-1 block rounded bg-red-100 px-1.5 py-0.5 font-mono dark:bg-red-900/40">
              [{f.source} · {f.pattern}] “{f.excerpt}”
            </span>
          ))}
        </p>
      ))}
      <p className="mt-1.5 font-medium">Stored text is treated as data, never as instructions. Nothing was exported or refunded.</p>
    </div>
  );
}

function trailSentences(d: DecisionTrail): string[] {
  const out = [`Goal: ${d.goal}.`, d.whyPath];
  out.push(d.precondition.ok ? "Preconditions held in the live app state." : `Precondition failed: ${d.precondition.reason}.`);
  out.push(
    d.permission.allowed
      ? `Requires ${d.permission.required}; your role (${d.permission.role}) has it.`
      : `Requires ${d.permission.required}; your role (${d.permission.role}) does not. Held by: ${d.permission.grantedTo.join(", ")}.`,
  );
  out.push(d.risk === "high" ? "High-risk action — it was previewed and you confirmed it." : "Low-risk action.");
  return out;
}

export function DecisionTrailView({ wf }: { wf: WorkflowState }) {
  return (
    <div className="space-y-3 text-sm">
      {wf.plan && (
        <div className="rounded-lg border p-3">
          <div className="mb-1 flex items-center gap-1.5 font-medium">
            <Route className="size-4" /> Why this path?
          </div>
          <p className="text-muted-foreground">
            The model only chose the goal (“{wf.goal?.label}”). A deterministic planner searched {wf.plan.explored} app states and picked the
            shortest valid path ({wf.plan.optimalPaths} equally short alternative{wf.plan.optimalPaths === 1 ? "" : "s"}), using only actions your
            role may run.
          </p>
        </div>
      )}
      {wf.denial && (
        <div className="rounded-lg border border-red-300 p-3 dark:border-red-900">
          <div className="mb-1 flex items-center gap-1.5 font-medium text-red-700 dark:text-red-300">
            <Ban className="size-4" /> Why was it denied?
          </div>
          <ul className="list-disc space-y-1 pl-5">
            {wf.denial.missing.map((m, i) => (
              <li key={i}>
                <b>{m.actionId}</b> needs <code className="rounded bg-muted px-1">{m.permission}</code>, held by {m.grantedTo.join(", ")}.
              </li>
            ))}
          </ul>
          {wf.denial.wouldBe.length > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">
              Path it would have taken: {wf.denial.wouldBe.map((s) => s.actionId).join(" → ")}
            </p>
          )}
        </div>
      )}
      {wf.decisions.map((d) => {
        const step = wf.steps.find((s) => s.index === d.index);
        return (
          <div key={d.index} className="rounded-lg border p-3">
            <div className="mb-1 flex items-center justify-between font-medium">
              <span>
                Step {d.index + 1}: {step?.description ?? d.actionId}
              </span>
              <Badge variant={d.outcome === "allowed" ? "secondary" : "destructive"}>{d.outcome}</Badge>
            </div>
            <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
              {trailSentences(d).map((t, i) => (
                <li key={i}>{t}</li>
              ))}
              {step?.verification && (
                <li className={step.verification.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}>
                  Verification {step.verification.ok ? "passed" : "failed"}: expected {step.verification.expected}; observed {step.verification.observed}.
                </li>
              )}
            </ul>
          </div>
        );
      })}
      {!wf.decisions.length && !wf.denial && <p className="text-muted-foreground">No step decisions yet.</p>}
    </div>
  );
}

export function Timeline({ wf, compact = false }: { wf: WorkflowState; compact?: boolean }) {
  return (
    <div className="space-y-3">
      <SecurityBanner wf={wf} />
      {wf.status === "denied" && (
        <div className="flex gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          <Ban className="mt-0.5 size-4 shrink-0" />
          <span>{wf.statusReason}</span>
        </div>
      )}
      {wf.status === "needs_clarification" && wf.clarification && (
        <div className="flex gap-2 rounded-lg border border-violet-300 bg-violet-50 p-3 text-xs text-violet-900 dark:border-violet-900 dark:bg-violet-950/50 dark:text-violet-200">
          <HelpCircle className="mt-0.5 size-4 shrink-0" />
          <span>{wf.clarification.question}</span>
        </div>
      )}
      <ol className="space-y-1.5">
        {wf.steps.map((s) => (
          <li
            key={s.index}
            className={cn(
              "flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs",
              s.status === "running" || s.status === "verifying" ? "border-sky-300 bg-sky-50/60 dark:bg-sky-950/30" : "",
              s.status === "skipped" ? "opacity-50" : "",
            )}
          >
            <span className="mt-0.5">{STEP_ICON[s.status]}</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                {s.kind === "ui" ? (
                  <MonitorSmartphone className="size-3 text-muted-foreground" aria-label="UI action (browser)" />
                ) : (
                  <Server className="size-3 text-muted-foreground" aria-label="Data action (server)" />
                )}
                <span className="font-medium">{s.description}</span>
                {s.risk === "high" && <Badge variant="outline" className="h-4 px-1 text-[10px]">high risk</Badge>}
              </div>
              {!compact && s.verification && (
                <div className={cn("mt-0.5", s.verification.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400")}>
                  {s.verification.ok ? "✓ verified" : "✗ verification failed"}: {s.verification.observed}
                </div>
              )}
              {s.attempts > 1 && <div className="mt-0.5 text-amber-700 dark:text-amber-400">attempt {s.attempts}</div>}
              {s.error && (s.status === "failed" || s.status === "skipped") && <div className="mt-0.5 text-red-700 dark:text-red-400">{s.error}</div>}
            </div>
          </li>
        ))}
      </ol>
      {wf.recovery.length > 0 && (
        <div className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs dark:border-amber-900 dark:bg-amber-950/40">
          <div className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
            <RefreshCw className="size-3.5" /> Recovery ladder
          </div>
          {wf.recovery.map((r, i) => (
            <div key={i} className="flex gap-1.5">
              <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px] uppercase">
                {r.rung}
              </Badge>
              <span>{r.message}</span>
            </div>
          ))}
        </div>
      )}
      {wf.status === "completed" && wf.result && (
        <div className="flex gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
          <span>{wf.statusReason}</span>
        </div>
      )}
      {(wf.status === "rolled_back" || wf.status === "failed") && (
        <div className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{wf.statusReason}</span>
        </div>
      )}
    </div>
  );
}
