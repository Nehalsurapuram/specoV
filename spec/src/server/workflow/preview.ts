import { eq } from "drizzle-orm";
import { formatRange } from "@/lib/dates";
import type { Impact } from "@/lib/workflow-types";
import type { Db } from "../db/client";
import { leaveBalances, leaveRequests, notifications, users } from "../db/schema";
import type { Actor } from "../rbac";
import { getTool } from "../tools/registry";
import { resolveRefs } from "./refs";

interface Snapshot {
  balances: Map<string, { employee: string; type: string; available: number }>;
  requests: Map<string, { employee: string; start: string; end: string; status: string }>;
  notifications: Map<string, { to: string; message: string }>;
}

async function snapshot(db: Db): Promise<Snapshot> {
  const reqs = await db
    .select({ r: leaveRequests, name: users.name })
    .from(leaveRequests)
    .innerJoin(users, eq(users.id, leaveRequests.userId));
  const pending = new Map<string, number>();
  for (const { r } of reqs) {
    if (r.status === "pending") {
      const k = `${r.userId}:${r.type}`;
      pending.set(k, (pending.get(k) ?? 0) + r.days);
    }
  }
  const bals = await db
    .select({ b: leaveBalances, name: users.name })
    .from(leaveBalances)
    .innerJoin(users, eq(users.id, leaveBalances.userId));
  const notes = await db
    .select({ n: notifications, name: users.name })
    .from(notifications)
    .innerJoin(users, eq(users.id, notifications.recipientId));
  return {
    balances: new Map(
      bals.map(({ b, name }) => {
        const k = `${b.userId}:${b.type}`;
        return [k, { employee: name, type: b.type, available: b.total - b.used - (pending.get(k) ?? 0) }];
      }),
    ),
    requests: new Map(
      reqs.map(({ r, name }) => [r.id, { employee: name, start: r.startDate, end: r.endDate, status: r.status }]),
    ),
    notifications: new Map(notes.map(({ n, name }) => [n.id, { to: name, message: n.message }])),
  };
}

function diff(before: Snapshot, after: Snapshot): Omit<Impact, "steps"> {
  const balances: Impact["balances"] = [];
  for (const [k, a] of after.balances) {
    const b = before.balances.get(k);
    if (b && b.available !== a.available) {
      balances.push({ employee: a.employee, type: a.type, before: b.available, after: a.available });
    }
  }
  const requests: Impact["requests"] = [];
  for (const [id, a] of after.requests) {
    const b = before.requests.get(id);
    if (!b) requests.push({ employee: a.employee, dates: formatRange(a.start, a.end), from: null, to: a.status });
    else if (b.status !== a.status || b.start !== a.start || b.end !== a.end) {
      const moved = b.start !== a.start || b.end !== a.end;
      requests.push({
        employee: a.employee,
        dates: moved ? `${formatRange(b.start, b.end)} → ${formatRange(a.start, a.end)}` : formatRange(a.start, a.end),
        from: b.status,
        to: a.status,
      });
    }
  }
  for (const [id, b] of before.requests) {
    if (!after.requests.has(id)) requests.push({ employee: b.employee, dates: formatRange(b.start, b.end), from: b.status, to: null });
  }
  const notes: Impact["notifications"] = [];
  for (const [id, n] of after.notifications) if (!before.notifications.has(id)) notes.push(n);
  return { balances, requests, notifications: notes };
}

class Rollback extends Error {}

/**
 * Executes the plan inside a transaction that is ALWAYS rolled back, and diffs the
 * before/after state. Nothing is written. Uses the same tools/services as real execution,
 * so the preview can't drift from what confirm will do.
 */
export async function dryRun(
  db: Db,
  actor: Actor,
  steps: ReadonlyArray<{ index: number; tool: string; args: unknown }>,
  today: string,
): Promise<Impact> {
  let impact: Impact | null = null;
  try {
    await db.transaction(async (tx) => {
      const before = await snapshot(tx);
      const outputs = new Map<number, unknown>();
      const results: Impact["steps"] = [];
      for (const step of steps) {
        const tool = getTool(step.tool);
        if (!tool) continue;
        try {
          const args = resolveRefs(step.args, outputs);
          // Savepoint per step so a failing step doesn't poison the snapshot query.
          const out = await tx.transaction((sp) => tool.execute({ db: sp, actor, today }, args));
          outputs.set(step.index, out);
          results.push({ index: step.index, tool: step.tool, summary: tool.summarize(out) });
        } catch (err) {
          results.push({ index: step.index, tool: step.tool, error: err instanceof Error ? err.message : String(err) });
          break;
        }
      }
      impact = { ...diff(before, await snapshot(tx)), steps: results };
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  if (!impact) throw new Error("dry run produced no impact");
  return impact;
}
