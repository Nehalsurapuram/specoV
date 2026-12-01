"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DateRange } from "@/lib/app-state";
import { lastMonth, todayIso } from "@/lib/dates";
import { useConsole } from "@/lib/store";

/** Two date inputs that commit through the same setDateRange action the engine uses. */
export function DateRangePicker() {
  const range = useConsole((s) => s.app.dateRange);
  // Remount the inputs whenever the committed range changes (e.g. an intent step set it).
  return <DateRangeInputs key={`${range?.start ?? ""}|${range?.end ?? ""}`} range={range} />;
}

function DateRangeInputs({ range }: { range: DateRange | null }) {
  const dispatch = useConsole((s) => s.dispatchUi);
  const [start, setStart] = useState(range?.start ?? "");
  const [end, setEnd] = useState(range?.end ?? "");

  const apply = (s: string, e: string) => {
    if (s && e) dispatch("setDateRange", { start: s, end: e }, "manual");
  };

  return (
    <div className="flex flex-wrap items-end gap-2" data-intent-target="date-range">
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">From</span>
        <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} onBlur={() => apply(start, end)} className="h-8 w-36" />
      </label>
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">To</span>
        <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} onBlur={() => apply(start, end)} className="h-8 w-36" />
      </label>
      <Button size="sm" variant="outline" onClick={() => apply(start, end)} disabled={!start || !end}>
        Apply
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          const r = lastMonth(todayIso());
          apply(r.start, r.end);
        }}
      >
        Last month
      </Button>
    </div>
  );
}
