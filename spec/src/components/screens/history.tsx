"use client";

import { CheckCircle2, CircleDashed, PlayCircle, XCircle } from "lucide-react";
import Link from "next/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConsole } from "@/lib/store";
import type { WorkflowStatus } from "@/lib/workflow-types";
import { StatusBadge } from "../console/timeline";
import { ErrorNote, useFetch } from "./use-fetch";

export interface HistoryRow {
  id: string;
  intent: string;
  status: WorkflowStatus;
  goal: string;
  userName: string;
  role: string;
  createdAt: string;
  finishedAt: string | null;
  steps: Array<{ index: number; actionId: string; status: string; attempts: number; verified: boolean | null }>;
}

/** Action History: every intent, its goal, steps, verification results, outcome and timestamps. */
export function HistoryScreen() {
  const me = useConsole((s) => s.me);
  const activeId = useConsole((s) => s.activeId);
  const { data, error } = useFetch<HistoryRow[]>(`/api/workflows?v=${activeId ?? ""}`);
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Action history</h1>
        <p className="text-sm text-muted-foreground">{me?.permissions.includes("audit:view") ? "All users (admin view)." : "Your workflows."}</p>
      </div>
      <ErrorNote error={error} />
      <div className="rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>User</TableHead>
              <TableHead>Intent → goal</TableHead>
              <TableHead>Steps (verification)</TableHead>
              <TableHead>Outcome</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.map((w) => (
              <TableRow key={w.id}>
                <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                  {new Date(w.createdAt).toLocaleString()}
                  {w.finishedAt && <div>took {((Date.parse(w.finishedAt) - Date.parse(w.createdAt)) / 1000).toFixed(1)}s</div>}
                </TableCell>
                <TableCell className="text-xs">
                  {w.userName}
                  <div className="text-muted-foreground">{w.role}</div>
                </TableCell>
                <TableCell className="max-w-64">
                  <div className="truncate">“{w.intent}”</div>
                  <div className="truncate text-xs text-muted-foreground">{w.goal || "—"}</div>
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {w.steps.map((s) => (
                      <span key={s.index} className="inline-flex items-center gap-0.5 rounded border px-1 text-[10px]" title={`${s.status}, attempts ${s.attempts}`}>
                        {s.verified === true ? (
                          <CheckCircle2 className="size-3 text-emerald-600" />
                        ) : s.verified === false || s.status === "failed" ? (
                          <XCircle className="size-3 text-red-600" />
                        ) : (
                          <CircleDashed className="size-3 text-muted-foreground" />
                        )}
                        {s.actionId}
                      </span>
                    ))}
                  </div>
                </TableCell>
                <TableCell>
                  <StatusBadge status={w.status} />
                </TableCell>
                <TableCell>
                  <Link href={`/replay?id=${w.id}`} className="inline-flex items-center gap-1 text-xs font-medium underline">
                    <PlayCircle className="size-3.5" /> Replay
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {data && !data.length && <p className="p-4 text-sm text-muted-foreground">No workflows yet. Press Ctrl/⌘+K.</p>}
      </div>
    </div>
  );
}
