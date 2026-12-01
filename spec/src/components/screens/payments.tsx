"use client";

import { Search } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PAYMENT_METHODS, PAYMENT_STATUSES } from "@/lib/app-state";
import { useConsole } from "@/lib/store";
import { cn } from "@/lib/utils";
import { DateRangePicker } from "./date-range";
import { ErrorNote, useFetch } from "./use-fetch";

interface PaymentRow {
  id: string;
  orderId: string;
  status: string;
  amount: number;
  method: string;
  failureCode: string | null;
  createdAt: string;
  customer: string;
}

export const STATUS_COLOR: Record<string, string> = {
  succeeded: "text-emerald-700 dark:text-emerald-400",
  failed: "text-red-700 dark:text-red-400",
  pending: "text-amber-700 dark:text-amber-400",
  refunded: "text-muted-foreground",
};

export function PaymentsScreen() {
  const app = useConsole((s) => s.app);
  const dispatch = useConsole((s) => s.dispatchUi);
  const [q, setQ] = useState("");
  const params = new URLSearchParams();
  if (app.filters.status) params.set("status", app.filters.status);
  if (app.filters.method) params.set("method", app.filters.method);
  if (app.dateRange) {
    params.set("from", app.dateRange.start);
    params.set("to", app.dateRange.end);
  }
  if (q.trim()) params.set("q", q.trim());
  const { data, error } = useFetch<PaymentRow[]>(`/api/payments?${params.toString()}`);

  const open = (id: string) => dispatch("openPayment", { paymentId: id }, "manual");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <h1 className="mr-auto text-xl font-semibold">Payments</h1>
        <form
          className="relative"
          data-intent-target="payment"
          onSubmit={(e) => {
            e.preventDefault();
            const id = q.trim().toLowerCase();
            if (/^pay_\d+$/.test(id)) open(id);
          }}
        >
          <Search className="absolute top-2 left-2 size-4 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="pay_1042 or customer" className="w-56 pl-8" aria-label="Search payments" />
        </form>
      </div>
      <div className="flex flex-wrap items-end gap-3 rounded-xl border p-3" data-intent-target="filters">
        <label className="text-xs">
          <span className="mb-1 block text-muted-foreground">Status</span>
          <select
            className="h-8 rounded-md border bg-background px-2 text-sm"
            value={app.filters.status ?? ""}
            onChange={(e) => dispatch("setFilters", { status: e.target.value || null }, "manual")}
          >
            <option value="">Any</option>
            {PAYMENT_STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="text-xs">
          <span className="mb-1 block text-muted-foreground">Method</span>
          <select
            className="h-8 rounded-md border bg-background px-2 text-sm"
            value={app.filters.method ?? ""}
            onChange={(e) => dispatch("setFilters", { method: e.target.value || null }, "manual")}
          >
            <option value="">Any</option>
            {PAYMENT_METHODS.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <DateRangePicker />
      </div>
      <ErrorNote error={error} />
      <div className="rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Payment</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Method</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.map((p) => (
              <TableRow key={p.id} className="cursor-pointer" onClick={() => open(p.id)} data-intent-target={`payment:${p.id}`}>
                <TableCell className="font-mono text-xs">{p.id}</TableCell>
                <TableCell>{p.customer}</TableCell>
                <TableCell>{p.method.replace("_", " ")}</TableCell>
                <TableCell className={cn("font-medium", STATUS_COLOR[p.status])}>
                  {p.status}
                  {p.failureCode && <span className="ml-1 text-xs font-normal">({p.failureCode})</span>}
                </TableCell>
                <TableCell className="text-right tabular-nums">${p.amount.toFixed(2)}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{new Date(p.createdAt).toLocaleString()}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {data && !data.length && <p className="p-4 text-sm text-muted-foreground">No payments match.</p>}
      </div>
      {data && <p className="text-xs text-muted-foreground">{data.length} payments</p>}
    </div>
  );
}

export function PaymentsLink() {
  const dispatch = useConsole((s) => s.dispatchUi);
  return (
    <Button size="sm" variant="ghost" onClick={() => dispatch("navigate", { route: "/payments" }, "manual")}>
      ← Payments
    </Button>
  );
}
