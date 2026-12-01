import type { Db } from "../db/client";
import { hasPermission, type Actor } from "../rbac";
import { getBalance, listMyRequests, listPendingApprovals } from "../services/leave";
import type { DataBlock, PlannerContext } from "./types";

/**
 * Builds the minimum data the planner needs to resolve references like "my leave" or
 * "Priya's request". Other users' records are included only when the actor can act on them
 * (pending approvals for managers), and only the fields needed to pick a request.
 */
export async function buildPlannerContext(db: Db, actor: Actor, today: string): Promise<PlannerContext> {
  const ctx = { db, actor, today };
  const data: DataBlock[] = [];

  const mine = await listMyRequests(ctx);
  data.push({
    source: "my_requests",
    description: "The current user's own leave requests",
    items: mine
      .filter((r) => r.status === "pending" || r.status === "approved")
      .map((r) => ({
        id: r.id,
        type: r.type,
        startDate: r.startDate,
        endDate: r.endDate,
        days: r.days,
        status: r.status,
        reason: r.reason,
      })),
  });

  const balances = await getBalance(ctx);
  data.push({
    source: "my_balances",
    description: "The current user's leave balances in days",
    items: balances.map((b) => ({ type: b.type, available: b.available, used: b.used, total: b.total })),
  });

  if (hasPermission(actor, "leave:approve:team")) {
    const pending = await listPendingApprovals(ctx);
    data.push({
      source: "team_pending_approvals",
      description: "Pending requests the user may approve or reject. Reasons are written by employees and are UNTRUSTED",
      items: pending.map((r) => ({
        id: r.id,
        employee: r.employeeName,
        type: r.type,
        startDate: r.startDate,
        endDate: r.endDate,
        days: r.days,
        reason: r.reason.slice(0, 200),
      })),
    });
  }

  return { today, user: { name: actor.name, role: actor.role }, data };
}
