"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorNote, useFetch } from "./use-fetch";

interface AuditRow {
  id: number;
  action: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
  actorName: string | null;
}

export function AuditScreen() {
  const { data, error } = useFetch<AuditRow[]>("/api/audit");
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Audit log</h1>
      <ErrorNote error={error} />
      {data && (
        <div className="rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Entity</TableHead>
                <TableHead>Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{new Date(a.createdAt).toLocaleString()}</TableCell>
                  <TableCell className="text-xs">{a.actorName ?? "—"}</TableCell>
                  <TableCell className="font-mono text-xs">{a.action}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {a.entityType}:{a.entityId?.slice(0, 12)}
                  </TableCell>
                  <TableCell className="max-w-80 truncate font-mono text-[11px] text-muted-foreground">{JSON.stringify(a.details)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
