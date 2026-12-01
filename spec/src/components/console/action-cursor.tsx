"use client";

import { MousePointer2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useConsole } from "@/lib/store";

/** Visible "action cursor": glides to the element each intent step touches and rings it. */
export function ActionCursor() {
  const cursor = useConsole((s) => s.cursor);
  const [box, setBox] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!cursor) {
      setBox(null);
      return;
    }
    const find = () =>
      document.querySelector(`[data-intent-target="${CSS.escape(cursor.target)}"]`) ??
      document.querySelector(`[data-intent-target="${CSS.escape(cursor.target.split(":")[0] ?? "")}"]`);
    let el = find();
    const t = setTimeout(() => {
      el = el ?? find();
      if (el) {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        setBox(el.getBoundingClientRect());
      }
    }, 30);
    const onScroll = () => {
      const e = find();
      if (e) setBox(e.getBoundingClientRect());
    };
    window.addEventListener("scroll", onScroll, true);
    return () => {
      clearTimeout(t);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [cursor]);

  if (!cursor || !box) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[60]" aria-hidden>
      <div
        className="absolute rounded-lg ring-2 ring-sky-500/80 shadow-[0_0_0_6px_rgba(14,165,233,0.15)] transition-all duration-500 ease-out"
        style={{ left: box.left - 4, top: box.top - 4, width: box.width + 8, height: box.height + 8 }}
      />
      <div
        className="absolute flex items-start gap-1 transition-all duration-500 ease-out"
        style={{ left: box.left + Math.min(box.width / 2, 60), top: box.top + box.height / 2 }}
      >
        <MousePointer2 className="size-6 fill-sky-500 text-white drop-shadow" />
        <span className="mt-4 rounded-md bg-sky-600 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-white shadow">
          {cursor.label}
        </span>
      </div>
    </div>
  );
}
