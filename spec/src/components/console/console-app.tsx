"use client";

import { Command, LogOut, Workflow } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { signOut } from "next-auth/react";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { toUrl } from "@/lib/app-state";
import { stateFromUrl, useConsole, type Me } from "@/lib/store";
import { cn } from "@/lib/utils";
import { AuditScreen } from "../screens/audit";
import { CompareScreen } from "../screens/compare";
import { EvalsScreen } from "../screens/evals";
import { HistoryScreen } from "../screens/history";
import { PaymentDetailScreen } from "../screens/payment-detail";
import { PaymentsScreen } from "../screens/payments";
import { ProductsScreen } from "../screens/products";
import { ReplayScreen } from "../screens/replay";
import { ReportsScreen } from "../screens/reports";
import { ActionCursor } from "./action-cursor";
import { CommandBar } from "./command-bar";
import { ConfirmDialog } from "./confirm-dialog";
import { useWorkflowRunner } from "./use-workflow-runner";
import { WorkflowPanel } from "./workflow-panel";

const APP_ROUTE = /^\/(products|compare|payments|reports)(\/pay_\d+)?$/;
const isAppRoute = (p: string) => APP_ROUTE.test(p);

const NAV: Array<{ label: string; route: "/products" | "/payments" | "/reports" }> = [
  { label: "Products", route: "/products" },
  { label: "Payments", route: "/payments" },
  { label: "Reports", route: "/reports" },
];
const META_NAV = [
  { label: "History", href: "/history" },
  { label: "Replay", href: "/replay" },
  { label: "Evals", href: "/evals" },
];

/** Keeps the single AppState store and the URL in sync, in both directions. */
function useRouteSync() {
  const router = useRouter();
  const pathname = usePathname();
  const app = useConsole((s) => s.app);
  const syncFromUrl = useConsole((s) => s.syncFromUrl);
  const lastUrl = useRef<string | null>(null);

  // URL → store (deep links, links, back/forward)
  useEffect(() => {
    const apply = () => {
      const path = window.location.pathname;
      if (!isAppRoute(path)) return;
      const here = path + window.location.search;
      if (here === toUrl(useConsole.getState().app)) return;
      syncFromUrl(stateFromUrl(path, window.location.search));
      lastUrl.current = toUrl(useConsole.getState().app);
    };
    apply();
    window.addEventListener("popstate", apply);
    return () => window.removeEventListener("popstate", apply);
  }, [pathname, syncFromUrl]);

  // store → URL (manual clicks and intent steps both change the store)
  useEffect(() => {
    const url = toUrl(app);
    if (lastUrl.current === null) {
      lastUrl.current = url;
      return;
    }
    if (url === lastUrl.current) return;
    lastUrl.current = url;
    if (window.location.pathname + window.location.search !== url) {
      if (window.location.pathname === app.route) router.replace(url, { scroll: false });
      else router.push(url, { scroll: false });
    }
  }, [app, router]);
}

function Screen({ pathname }: { pathname: string }) {
  const route = useConsole((s) => s.app.route);
  if (!isAppRoute(pathname)) {
    if (pathname.startsWith("/history")) return <HistoryScreen />;
    if (pathname.startsWith("/replay")) return <ReplayScreen />;
    if (pathname.startsWith("/evals")) return <EvalsScreen />;
    if (pathname.startsWith("/audit")) return <AuditScreen />;
  }
  if (route === "/compare") return <CompareScreen />;
  if (route === "/payments") return <PaymentsScreen />;
  if (route.startsWith("/payments/")) return <PaymentDetailScreen />;
  if (route === "/reports") return <ReportsScreen />;
  return <ProductsScreen />;
}

export function ConsoleApp() {
  const pathname = usePathname();
  const router = useRouter();
  const me = useConsole((s) => s.me);
  const setMe = useConsole((s) => s.setMe);
  const route = useConsole((s) => s.app.route);
  const dispatch = useConsole((s) => s.dispatchUi);
  const setCommandOpen = useConsole((s) => s.setCommandOpen);
  const toasts = useConsole((s) => s.toasts);
  const activeWf = useConsole((s) => (s.activeId ? s.workflows[s.activeId] : undefined));
  useRouteSync();
  useWorkflowRunner();

  useEffect(() => {
    api<Me>("/api/me").then(setMe).catch(() => setMe(null));
  }, [setMe]);

  const onNav = (target: (typeof NAV)[number]["route"]) => {
    const st = useConsole.getState().app;
    if (st.route === target || (target === "/payments" && st.route === "/payments")) router.push(toUrl(st));
    else dispatch("navigate", { route: target }, "manual");
  };
  const activeApp = isAppRoute(pathname);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b bg-background/90 px-4 backdrop-blur">
        <Link href="/products" className="flex items-center gap-1.5 font-semibold">
          <Workflow className="size-5 text-sky-600" /> WebIntentOS
        </Link>
        <nav className="flex items-center gap-0.5">
          {NAV.map((n) => (
            <Button
              key={n.route}
              size="sm"
              variant="ghost"
              data-intent-target={`nav:${n.route}`}
              className={cn(activeApp && (route === n.route || route.startsWith(`${n.route}/`) || (n.route === "/products" && route === "/compare")) && "bg-muted")}
              onClick={() => onNav(n.route)}
            >
              {n.label}
            </Button>
          ))}
          <span className="mx-1 h-4 w-px bg-border" />
          {META_NAV.map((n) => (
            <Link key={n.href} href={n.href} className={cn("rounded-md px-2.5 py-1 text-sm hover:bg-muted", pathname.startsWith(n.href) && "bg-muted")}>
              {n.label}
            </Link>
          ))}
          {me?.permissions.includes("audit:view") && (
            <Link href="/audit" className={cn("rounded-md px-2.5 py-1 text-sm hover:bg-muted", pathname.startsWith("/audit") && "bg-muted")}>
              Audit
            </Link>
          )}
        </nav>
        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          className="ml-auto flex h-8 w-72 items-center gap-2 rounded-lg border bg-muted/40 px-3 text-sm text-muted-foreground hover:bg-muted"
          data-testid="open-command-bar"
        >
          <Command className="size-3.5" /> Tell it what you want…
          <kbd className="ml-auto rounded border bg-background px-1 text-[10px]">Ctrl K</kbd>
        </button>
        {me && (
          <div className="flex items-center gap-2 text-xs">
            <div className="text-right leading-tight">
              <div className="font-medium">{me.name}</div>
              <div className="text-muted-foreground">
                {me.role} · {me.llm === "mock" ? "mock LLM" : "Claude"}
              </div>
            </div>
            <Button size="icon-sm" variant="ghost" aria-label="Sign out" onClick={() => signOut({ redirectTo: "/login" })}>
              <LogOut />
            </Button>
          </div>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <main className="min-w-0 flex-1 p-6">
          <Screen pathname={pathname} />
        </main>
        <WorkflowPanel />
      </div>
      <CommandBar />
      <ConfirmDialog wf={activeWf} />
      <ActionCursor />
      <div className="fixed right-4 bottom-4 z-[70] space-y-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={cn(
              "max-w-sm rounded-lg border px-3 py-2 text-sm shadow-lg",
              t.kind === "error" ? "border-red-300 bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-200" : "bg-popover",
            )}
          >
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
