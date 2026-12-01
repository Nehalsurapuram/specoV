"use client";

import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConsole } from "@/lib/store";
import { cn } from "@/lib/utils";
import { ErrorNote, useFetch } from "./use-fetch";

interface Matrix {
  products: Array<{ id: string; name: string; category: string; price: number; rating: number }>;
  rows: Array<{ spec: string; values: Array<string | number | null>; best: number | null }>;
}

export function CompareScreen() {
  const ids = useConsole((s) => s.app.compareIds);
  const dispatch = useConsole((s) => s.dispatchUi);
  const { data, error } = useFetch<Matrix>(ids.length >= 2 ? `/api/compare?ids=${ids.join(",")}` : null);

  return (
    <div className="space-y-4" data-compare-ids={ids.join(",")} data-intent-target="compare-view">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => dispatch("navigate", { route: "/products" }, "manual")}>
          <ArrowLeft /> Products
        </Button>
        <h1 className="text-xl font-semibold">Compare {ids.length} products</h1>
      </div>
      {ids.length < 2 && <p className="text-sm text-muted-foreground">Select 2–4 products on the Products page first.</p>}
      <ErrorNote error={error} />
      {data && (
        <div className="overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Spec</TableHead>
                {data.products.map((p) => (
                  <TableHead key={p.id}>
                    <div className="font-semibold text-foreground">{p.name}</div>
                    <div className="font-mono text-[10px] text-muted-foreground">{p.id}</div>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((r) => (
                <TableRow key={r.spec}>
                  <TableCell className="font-medium">{r.spec.replace(/_/g, " ")}</TableCell>
                  {r.values.map((v, i) => (
                    <TableCell key={i} className={cn("tabular-nums", r.best === i && "bg-emerald-50 font-semibold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300")}>
                      {v === null ? "—" : r.spec === "price" ? `$${Number(v).toLocaleString()}` : String(v)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
