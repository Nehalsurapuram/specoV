import { Suspense } from "react";
import { ConsoleApp } from "@/components/console/console-app";

/**
 * Every console route renders the same client shell; the screen shown is driven by the
 * single AppState store (kept in sync with the URL), so manual clicks and intent
 * workflows move exactly the same UI.
 */
export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading console…</div>}>
      <ConsoleApp />
      {children}
    </Suspense>
  );
}
