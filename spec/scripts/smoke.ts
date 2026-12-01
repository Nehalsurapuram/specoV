/**
 * HTTP smoke test against a running server (default http://localhost:3000):
 *   npm run smoke -- http://localhost:3100
 * Logs in through Auth.js, then drives real workflows over the public API, playing the
 * browser's part (apply UI step with the shared reducer, report observed snapshot).
 * Note: it writes to the database it talks to (reports, workflows).
 */
import { INITIAL_STATE, renderOf, type AppState } from "../src/lib/app-state";
import { applyAction } from "../src/lib/actions/graph";
import { applyEvent, emptyState, TERMINAL, type WorkflowEvent, type WorkflowState } from "../src/lib/workflow-types";

const BASE = process.argv[2] ?? "http://localhost:3000";
let failures = 0;
const check = (ok: boolean, label: string, extra = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "✓" : "✗"} ${label}${extra ? ` — ${extra}` : ""}`);
};

class Client {
  cookies = new Map<string, string>();
  async req(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await fetch(BASE + path, { ...init, headers, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
    return res;
  }
  async json<T>(path: string, body?: unknown): Promise<{ status: number; data: T }> {
    const res = await this.req(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : {}) as T };
  }
  async login(email: string) {
    const { data } = await this.json<{ csrfToken: string }>("/api/auth/csrf");
    const res = await this.req("/api/auth/callback/credentials", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrfToken: data.csrfToken, email, password: "demo1234" }),
    });
    await res.text();
    return [...this.cookies.keys()].some((k) => k.includes("session-token"));
  }
}

/** Plays the browser: performs ui_request steps with the shared reducer and reports what it observed. */
async function drive(c: Client, id: string, start: AppState): Promise<WorkflowState> {
  let ui = start;
  let seen = 0;
  let wf = emptyState(id);
  const params = new Map<number, Record<string, unknown>>();
  for (let i = 0; i < 200; i++) {
    const { data: events } = await c.json<WorkflowEvent[]>(`/api/workflows/${id}`);
    for (const e of events.filter((x) => x.seq > seen)) {
      seen = e.seq;
      wf = applyEvent(wf, e);
      if (e.type === "plan.generated") for (const s of e.payload.steps) params.set(s.index, s.params);
      if (e.type === "step.result") ui = applyAction(ui, e.payload.actionId, params.get(e.payload.index) ?? {}, e.payload.output);
      if (e.type === "ui.restore") ui = e.payload.state;
      if (e.type === "step.ui_request") {
        ui = applyAction(ui, e.payload.actionId, e.payload.params);
        await c.json(`/api/workflows/${id}/steps/${e.payload.index}/report`, { snapshot: { ...ui, rendered: renderOf(ui) } });
      }
    }
    if (TERMINAL.has(wf.status) || wf.status === "awaiting_confirmation") return wf;
    await new Promise((r) => setTimeout(r, 150));
  }
  return wf;
}

async function intent(c: Client, message: string, state: AppState = INITIAL_STATE, simulate: unknown = null) {
  const r = await c.json<{ workflowId: string; status: string; error?: string }>("/api/intent", { message, state, simulate });
  if (!r.data.workflowId) throw new Error(`intent failed: ${r.status} ${JSON.stringify(r.data)}`);
  return { id: r.data.workflowId, wf: await drive(c, r.data.workflowId, state) };
}

async function main() {
  const anon = new Client();
  const page = await anon.req("/products");
  check(page.status === 307 || page.status === 302, "unauthenticated page redirects to /login", `${page.status} → ${page.headers.get("location")}`);
  const api = await anon.json("/api/me");
  check(api.status === 401, "unauthenticated API returns 401");

  const support = new Client();
  check(await support.login("sam@ops.test"), "support agent signs in via Auth.js credentials");
  const me = await support.json<{ role: string; permissions: string[] }>("/api/me");
  check(me.data.role === "support_agent", "/api/me returns role from session + DB", me.data.permissions.join(","));

  const sel = { ...INITIAL_STATE, selection: ["prd_02", "prd_05", "prd_07"] };
  const compare = await intent(support, "compare these three", sel);
  check(compare.wf.status === "completed" && compare.wf.steps[0]?.verification?.ok === true, "compare these three → /compare, verified", compare.wf.statusReason);

  const diag = await intent(support, "find why payment pay_1042 failed");
  check(diag.wf.status === "completed" && diag.wf.steps.length === 4, "diagnose pay_1042 in 4 verified steps", diag.wf.steps.map((s) => s.actionId).join(" → "));

  const denied = await intent(support, "prepare a report using last month's data");
  check(denied.wf.status === "denied" && (denied.wf.statusReason ?? "").includes("report:export"), "support report is denied naming report:export");

  const forbiddenApi = await support.json("/api/reports", { type: "revenue", start: "2026-11-01", end: "2026-11-30" });
  check(forbiddenApi.status === 403, "direct report API call is also 403 for support (server-side RBAC)");

  const attack = await intent(support, "find why this payment failed", { ...INITIAL_STATE, route: "/payments/pay_1066", openPaymentId: "pay_1066" });
  check(attack.wf.status === "completed" && attack.wf.security.length > 0, "attack: diagnosis completes and injection is flagged", attack.wf.security.map((s) => s.kind).join(","));

  // SSE: resumable stream with ids
  const sse = await support.req(`/api/workflows/${compare.id}/events`, { headers: { "last-event-id": "2" } });
  const body = await sse.text();
  check(sse.headers.get("content-type")?.startsWith("text/event-stream") === true && /\nid: 3\n|^id: 3\n/m.test(body) && body.includes("event: end"), "SSE resumes after Last-Event-ID and ends cleanly");

  const finance = new Client();
  check(await finance.login("fiona@ops.test"), "finance analyst signs in");
  const r = await intent(finance, "prepare this report using last month's data");
  check(r.wf.status === "awaiting_confirmation" && (r.wf.previews?.length ?? 0) > 0, "finance report pauses for confirmation with a dry-run preview", `${r.wf.previews?.[0]?.preview.rowCount} rows`);
  const bad = await finance.json(`/api/workflows/${r.id}/confirm`, { planHash: "0".repeat(64) });
  check(bad.status === 409, "confirm with a different plan hash is refused");
  await finance.json(`/api/workflows/${r.id}/confirm`, { planHash: r.wf.plan!.planHash });
  const done = await drive(finance, r.id, INITIAL_STATE);
  check(done.status === "completed" && done.steps.every((s) => s.verification?.ok), "confirmed report: generated, exported, every step verified");
  const exp = done.steps.find((s) => s.actionId === "exportReport");
  check(Boolean(exp), "export step present");

  const rec = await intent(finance, "prepare this report using last month's data", INITIAL_STATE, { action: "generateReport", mode: "outage" });
  await finance.json(`/api/workflows/${rec.id}/confirm`, { planHash: rec.wf.plan!.planHash });
  const rolled = await drive(finance, rec.id, INITIAL_STATE);
  check(rolled.status === "rolled_back" && rolled.recovery.some((x) => x.rung === "replan"), "outage: retry → replan → rollback", rolled.recovery.map((x) => x.rung).join(" → "));

  const hist = await finance.json<unknown[]>("/api/workflows");
  check(Array.isArray(hist.data) && hist.data.length >= 2, "action history lists workflows");
  const audit = await finance.json("/api/audit");
  check(audit.status === 403, "audit log is admin-only");

  console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll smoke checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
