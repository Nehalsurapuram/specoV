"use client";

import { GitCompareArrows, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PRODUCT_CATEGORIES } from "@/lib/app-state";
import { useConsole } from "@/lib/store";
import { ErrorNote, useFetch } from "./use-fetch";

interface Product {
  id: string;
  name: string;
  category: string;
  price: number;
  rating: number;
}

export function ProductsScreen() {
  const app = useConsole((s) => s.app);
  const dispatch = useConsole((s) => s.dispatchUi);
  const category = app.filters.category;
  const { data, error } = useFetch<Product[]>(`/api/products${category ? `?category=${category}` : ""}`);
  const selected = new Set(app.selection);

  const toggle = (id: string) => {
    const next = selected.has(id) ? app.selection.filter((x) => x !== id) : [...app.selection, id];
    if (next.length) dispatch("selectRows", { ids: next }, "manual");
    else dispatch("clearSelection", {}, "manual");
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Products</h1>
        <div className="flex gap-1" data-intent-target="filters">
          {[null, ...PRODUCT_CATEGORIES].map((c) => (
            <Button
              key={c ?? "all"}
              size="sm"
              variant={category === c ? "default" : "outline"}
              onClick={() => dispatch("setFilters", { category: c }, "manual")}
            >
              {c ?? "All"}
            </Button>
          ))}
        </div>
        <Button
          size="sm"
          variant="outline"
          data-intent-target="clear-selection"
          disabled={!app.selection.length}
          onClick={() => dispatch("clearSelection", {}, "manual")}
        >
          Clear
        </Button>
        <Button
          size="sm"
          data-intent-target="open-compare"
          disabled={app.selection.length < 2 || app.selection.length > 4}
          onClick={() => dispatch("openCompare", {}, "manual")}
        >
          <GitCompareArrows /> Compare ({app.selection.length})
        </Button>
      </div>
      <ErrorNote error={error} />
      <div className="rounded-xl border" data-intent-target="products-table" data-selected-rows={app.selection.join(",")}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10" />
              <TableHead>ID</TableHead>
              <TableHead>Name</TableHead>
              <TableHead>Category</TableHead>
              <TableHead className="text-right">Price</TableHead>
              <TableHead className="text-right">Rating</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.map((p) => (
              <TableRow key={p.id} data-state={selected.has(p.id) ? "selected" : undefined} className="cursor-pointer" onClick={() => toggle(p.id)}>
                <TableCell>
                  <input type="checkbox" checked={selected.has(p.id)} readOnly aria-label={`Select ${p.name}`} className="size-4 accent-sky-600" />
                </TableCell>
                <TableCell className="font-mono text-xs text-muted-foreground">{p.id}</TableCell>
                <TableCell className="font-medium">{p.name}</TableCell>
                <TableCell>{p.category}</TableCell>
                <TableCell className="text-right tabular-nums">${p.price.toLocaleString()}</TableCell>
                <TableCell className="text-right tabular-nums">
                  <Star className="mr-1 inline size-3 fill-amber-400 text-amber-400" />
                  {p.rating.toFixed(1)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">Select 2–4 products and press Compare — or press Ctrl/⌘+K and say “compare these three”.</p>
    </div>
  );
}
