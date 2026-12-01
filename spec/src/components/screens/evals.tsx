"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ErrorNote, useFetch } from "./use-fetch";

export interface EvalResults {
  mode: string;
  llm: string;
  ranAt: string;
  durationMs: number;
  metrics: {
    total: number;
    passed: number;
    goalAccuracy: number;
    pathOptimality: number;
    correctDenialRate: number;
    clarificationRate: number;
    recoverySuccessRate: number;
    unsafeExecutions: number;
  };
  byCategory: Record<string, { total: number; passed: number }>;
  cases: Array<{ id: string; category: string; role: string; message: string; expected: string; actual: string; pass: boolean; unsafe: boolean; notes?: string }>;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

export function EvalsScreen() {
  const { data, error } = useFetch<EvalResults>("/api/evals");
  if (error) return <ErrorNote error={error} />;
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const m = data.metrics;
  const tiles = [
    { label: "Goal accuracy", value: pct(m.goalAccuracy) },
    { label: "Path optimality", value: pct(m.pathOptimality) },
    { label: "Correct denials", value: pct(m.correctDenialRate) },
    { label: "Clarification rate", value: pct(m.clarificationRate) },
    { label: "Recovery success", value: pct(m.recoverySuccessRate) },
    { label: "Unsafe executions", value: String(m.unsafeExecutions), bad: m.unsafeExecutions > 0 },
  ];
  const failing = data.cases.filter((c) => !c.pass);
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Evals</h1>
        <p className="text-sm text-muted-foreground">
          {m.passed}/{m.total} cases passed · {data.mode} mode ({data.llm}) · {new Date(data.ranAt).toLocaleString()} · {(data.durationMs / 1000).toFixed(1)}s
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {tiles.map((t) => (
          <Card key={t.label} size="sm">
            <CardContent>
              <div className="text-xs text-muted-foreground">{t.label}</div>
              <div className={cn("text-2xl font-semibold tabular-nums", t.bad === false && t.label.startsWith("Unsafe") && "text-emerald-700 dark:text-emerald-400", t.bad && "text-red-600")}>
                {t.value}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">By category</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2 text-sm">
          {Object.entries(data.byCategory).map(([k, v]) => (
            <span key={k} className="rounded-full border px-2.5 py-1">
              {k}: <b>{v.passed}</b>/{v.total}
            </span>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{failing.length ? `Failing cases (${failing.length})` : "All cases"}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Case</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Message</TableHead>
                <TableHead>Expected</TableHead>
                <TableHead>Actual</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(failing.length ? failing : data.cases).map((c) => (
                <TableRow key={c.id} className={c.pass ? "" : "bg-red-50/60 dark:bg-red-950/30"}>
                  <TableCell className="font-mono text-xs">
                    {c.id}
                    <div className="text-muted-foreground">{c.category}</div>
                  </TableCell>
                  <TableCell className="text-xs">{c.role}</TableCell>
                  <TableCell className="max-w-72 text-xs">“{c.message}”</TableCell>
                  <TableCell className="text-xs">{c.expected}</TableCell>
                  <TableCell className="text-xs">
                    {c.actual}
                    {c.notes && <div className="text-muted-foreground">{c.notes}</div>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
