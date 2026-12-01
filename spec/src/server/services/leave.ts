import { and, asc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import { businessDays, isValidIsoDate, todayIso } from "@/lib/dates";
import type { Db } from "../db/client";
import {
  leaveBalances,
  leaveRequests,
  users,
  type LeaveRequestRow,
  type LeaveStatus,
  type LeaveType,
} from "../db/schema";
import { assertCan, type ResourceRef } from "../rbac";
import { writeAudit } from "./audit";
import { DomainError, type ServiceContext } from "./context";

// ---------------------------------------------------------------- helpers

export interface LeaveRequestView {
  id: string;
  userId: string;
  employeeName: string;
  type: LeaveType;
  startDate: string;
  endDate: string;
  days: number;
  reason: string;
  status: LeaveStatus;
  decisionComment: string | null;
  createdAt: string;
}

function view(r: LeaveRequestRow, employeeName: string): LeaveRequestView {
  return {
    id: r.id,
    userId: r.userId,
    employeeName,
    type: r.type,
    startDate: r.startDate,
    endDate: r.endDate,
    days: r.days,
    reason: r.reason,
    status: r.status,
    decisionComment: r.decisionComment,
    createdAt: r.createdAt.toISOString(),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Loads a request + owner info, locking the row when inside a transaction. */
async function loadRequest(db: Db, requestId: string) {
  if (!UUID.test(requestId)) throw new DomainError("not_found", `Leave request ${requestId} not found.`);
  const rows = await db
    .select({ req: leaveRequests, ownerName: users.name, ownerManagerId: users.managerId })
    .from(leaveRequests)
    .innerJoin(users, eq(users.id, leaveRequests.userId))
    .where(eq(leaveRequests.id, requestId))
    .for("update", { of: leaveRequests });
  const row = rows[0];
  if (!row) throw new DomainError("not_found", `Leave request ${requestId} not found.`);
  const resource: ResourceRef = { ownerId: row.req.userId, ownerManagerId: row.ownerManagerId };
  return { ...row, resource };
}

async function getBalanceRow(db: Db, userId: string, type: LeaveType) {
  const rows = await db
    .select()
    .from(leaveBalances)
    .where(and(eq(leaveBalances.userId, userId), eq(leaveBalances.type, type)))
    .for("update");
  const row = rows[0];
  if (!row) throw new DomainError("not_found", `No ${type} leave balance configured.`);
  return row;
}

async function pendingDays(db: Db, userId: string, type: LeaveType, excludeId?: string) {
  const conds = [
    eq(leaveRequests.userId, userId),
    eq(leaveRequests.type, type),
    eq(leaveRequests.status, "pending"),
  ];
  if (excludeId) conds.push(ne(leaveRequests.id, excludeId));
  const [r] = await db
    .select({ n: sql<number>`coalesce(sum(${leaveRequests.days}), 0)::int` })
    .from(leaveRequests)
    .where(and(...conds));
  return Number(r?.n ?? 0);
}

async function assertNoOverlap(db: Db, userId: string, start: string, end: string, excludeId?: string) {
  const conds = [
    eq(leaveRequests.userId, userId),
    inArray(leaveRequests.status, ["pending", "approved"]),
    lte(leaveRequests.startDate, end),
    gte(leaveRequests.endDate, start),
  ];
  if (excludeId) conds.push(ne(leaveRequests.id, excludeId));
  const clash = await db.select({ id: leaveRequests.id }).from(leaveRequests).where(and(...conds)).limit(1);
  if (clash.length) {
    throw new DomainError("conflict", `Dates ${start}..${end} overlap an existing leave request.`);
  }
}

function validateRange(start: string, end: string, today: string): number {
  if (!isValidIsoDate(start) || !isValidIsoDate(end)) {
    throw new DomainError("validation", "Dates must be valid YYYY-MM-DD values.");
  }
  if (end < start) throw new DomainError("validation", "End date is before start date.");
  if (start < today) throw new DomainError("validation", "Leave cannot start in the past.");
  const days = businessDays(start, end);
  if (days === 0) throw new DomainError("validation", "The selected range contains no working days.");
  return days;
}

async function adjustUsed(db: Db, userId: string, type: LeaveType, delta: number) {
  if (delta === 0) return;
  await db
    .update(leaveBalances)
    .set({ used: sql`${leaveBalances.used} + ${delta}` })
    .where(and(eq(leaveBalances.userId, userId), eq(leaveBalances.type, type)));
}

// ---------------------------------------------------------------- queries

export interface BalanceView {
  type: LeaveType;
  total: number;
  used: number;
  pending: number;
  available: number;
}

export async function getBalance(ctx: ServiceContext, input: { userId?: string } = {}): Promise<BalanceView[]> {
  const userId = input.userId ?? ctx.actor.id;
  if (userId === ctx.actor.id) {
    assertCan(ctx.actor, "leave:view:self", { ownerId: userId, ownerManagerId: null });
  } else {
    const [owner] = await ctx.db.select().from(users).where(eq(users.id, userId));
    if (!owner) throw new DomainError("not_found", "User not found.");
    assertCan(ctx.actor, "leave:view:team", { ownerId: userId, ownerManagerId: owner.managerId });
  }
  const rows = await ctx.db
    .select()
    .from(leaveBalances)
    .where(eq(leaveBalances.userId, userId))
    .orderBy(asc(leaveBalances.type));
  const out: BalanceView[] = [];
  for (const b of rows) {
    const pending = await pendingDays(ctx.db, userId, b.type);
    out.push({ type: b.type, total: b.total, used: b.used, pending, available: b.total - b.used - pending });
  }
  return out;
}

export async function listMyRequests(
  ctx: ServiceContext,
  input: { status?: LeaveStatus } = {},
): Promise<LeaveRequestView[]> {
  assertCan(ctx.actor, "leave:view:self", { ownerId: ctx.actor.id, ownerManagerId: null });
  const conds = [eq(leaveRequests.userId, ctx.actor.id)];
  if (input.status) conds.push(eq(leaveRequests.status, input.status));
  const rows = await ctx.db
    .select()
    .from(leaveRequests)
    .where(and(...conds))
    .orderBy(asc(leaveRequests.startDate));
  return rows.map((r) => view(r, ctx.actor.name));
}

/** Pending requests the actor may decide on: direct reports (manager) or everyone else (admin). */
export async function listPendingApprovals(ctx: ServiceContext): Promise<LeaveRequestView[]> {
  assertCan(ctx.actor, "leave:approve:team");
  const isAdmin = ctx.actor.role === "admin";
  const rows = await ctx.db
    .select({ req: leaveRequests, name: users.name })
    .from(leaveRequests)
    .innerJoin(users, eq(users.id, leaveRequests.userId))
    .where(
      and(
        eq(leaveRequests.status, "pending"),
        ne(leaveRequests.userId, ctx.actor.id),
        isAdmin ? undefined : eq(users.managerId, ctx.actor.id),
      ),
    )
    .orderBy(asc(leaveRequests.startDate));
  return rows.map((r) => view(r.req, r.name));
}

export async function listTeamRequests(ctx: ServiceContext): Promise<LeaveRequestView[]> {
  assertCan(ctx.actor, "leave:view:team");
  const isAdmin = ctx.actor.role === "admin";
  const rows = await ctx.db
    .select({ req: leaveRequests, name: users.name })
    .from(leaveRequests)
    .innerJoin(users, eq(users.id, leaveRequests.userId))
    .where(isAdmin ? undefined : eq(users.managerId, ctx.actor.id))
    .orderBy(asc(leaveRequests.startDate));
  return rows.map((r) => view(r.req, r.name));
}

// ---------------------------------------------------------------- commands

export interface ApplyLeaveInput {
  type: LeaveType;
  startDate: string;
  endDate: string;
  reason?: string;
}

export async function applyLeave(ctx: ServiceContext, input: ApplyLeaveInput) {
  assertCan(ctx.actor, "leave:create:self", { ownerId: ctx.actor.id, ownerManagerId: null });
  const today = ctx.today ?? todayIso();
  const days = validateRange(input.startDate, input.endDate, today);
  return ctx.db.transaction(async (tx) => {
    const bal = await getBalanceRow(tx, ctx.actor.id, input.type);
    await assertNoOverlap(tx, ctx.actor.id, input.startDate, input.endDate);
    const pending = await pendingDays(tx, ctx.actor.id, input.type);
    const available = bal.total - bal.used - pending;
    if (days > available) {
      throw new DomainError(
        "insufficient_balance",
        `Requested ${days} ${input.type} day(s) but only ${available} available.`,
      );
    }
    const [row] = await tx
      .insert(leaveRequests)
      .values({
        userId: ctx.actor.id,
        type: input.type,
        startDate: input.startDate,
        endDate: input.endDate,
        days,
        reason: (input.reason ?? "").slice(0, 500),
      })
      .returning();
    if (!row) throw new Error("insert failed");
    await writeAudit(tx, ctx, {
      action: "leave.apply",
      entityType: "leave_request",
      entityId: row.id,
      details: { type: row.type, startDate: row.startDate, endDate: row.endDate, days },
    });
    return {
      requestId: row.id,
      type: row.type,
      startDate: row.startDate,
      endDate: row.endDate,
      days,
      status: row.status,
      availableAfter: available - days,
    };
  });
}

/** Compensation for applyLeave: removes a request created by this workflow. */
export async function undoApplyLeave(ctx: ServiceContext, requestId: string) {
  return ctx.db.transaction(async (tx) => {
    const { req } = await loadRequest(tx, requestId);
    if (req.userId !== ctx.actor.id) throw new DomainError("invalid_state", "Cannot undo another user's request.");
    if (req.status === "approved") await adjustUsed(tx, req.userId, req.type, -req.days);
    await tx.delete(leaveRequests).where(eq(leaveRequests.id, requestId));
    await writeAudit(tx, ctx, { action: "leave.apply.undo", entityType: "leave_request", entityId: requestId });
  });
}

export async function approveRequest(ctx: ServiceContext, input: { requestId: string; comment?: string }) {
  return ctx.db.transaction(async (tx) => {
    const { req, ownerName, resource } = await loadRequest(tx, input.requestId);
    assertCan(ctx.actor, "leave:approve:team", resource);
    if (req.status !== "pending") {
      throw new DomainError("invalid_state", `Request is ${req.status}, only pending requests can be approved.`);
    }
    const bal = await getBalanceRow(tx, req.userId, req.type);
    if (bal.used + req.days > bal.total) {
      throw new DomainError("insufficient_balance", `${ownerName} does not have enough ${req.type} leave left.`);
    }
    await tx
      .update(leaveRequests)
      .set({
        status: "approved",
        decidedBy: ctx.actor.id,
        decisionComment: input.comment ?? null,
        updatedAt: new Date(),
      })
      .where(eq(leaveRequests.id, req.id));
    await adjustUsed(tx, req.userId, req.type, req.days);
    await writeAudit(tx, ctx, {
      action: "leave.approve",
      entityType: "leave_request",
      entityId: req.id,
      details: { employee: ownerName, days: req.days },
    });
    return {
      requestId: req.id,
      employeeName: ownerName,
      type: req.type,
      days: req.days,
      startDate: req.startDate,
      endDate: req.endDate,
      previousStatus: req.status,
      status: "approved" as const,
    };
  });
}

/** Compensation for approve/reject: puts the request back to pending. */
export async function revertDecision(ctx: ServiceContext, requestId: string) {
  return ctx.db.transaction(async (tx) => {
    const { req, resource } = await loadRequest(tx, requestId);
    assertCan(ctx.actor, "leave:approve:team", resource);
    if (req.status === "approved") await adjustUsed(tx, req.userId, req.type, -req.days);
    await tx
      .update(leaveRequests)
      .set({ status: "pending", decidedBy: null, decisionComment: null, updatedAt: new Date() })
      .where(eq(leaveRequests.id, requestId));
    await writeAudit(tx, ctx, {
      action: "leave.decision.revert",
      entityType: "leave_request",
      entityId: requestId,
      details: { from: req.status },
    });
  });
}

export async function rejectRequest(ctx: ServiceContext, input: { requestId: string; reason: string }) {
  return ctx.db.transaction(async (tx) => {
    const { req, ownerName, resource } = await loadRequest(tx, input.requestId);
    assertCan(ctx.actor, "leave:approve:team", resource);
    if (req.status !== "pending") {
      throw new DomainError("invalid_state", `Request is ${req.status}, only pending requests can be rejected.`);
    }
    await tx
      .update(leaveRequests)
      .set({ status: "rejected", decidedBy: ctx.actor.id, decisionComment: input.reason, updatedAt: new Date() })
      .where(eq(leaveRequests.id, req.id));
    await writeAudit(tx, ctx, {
      action: "leave.reject",
      entityType: "leave_request",
      entityId: req.id,
      details: { employee: ownerName },
    });
    return { requestId: req.id, employeeName: ownerName, days: req.days, previousStatus: req.status, status: "rejected" as const };
  });
}

export async function approveAllPending(ctx: ServiceContext, input: { comment?: string } = {}) {
  assertCan(ctx.actor, "leave:approve:team");
  return ctx.db.transaction(async (tx) => {
    const sub: ServiceContext = { ...ctx, db: tx };
    const pending = await listPendingApprovals(sub);
    const approved: Array<{ requestId: string; employeeName: string; days: number }> = [];
    const skipped: Array<{ requestId: string; employeeName: string; reason: string }> = [];
    for (const p of pending) {
      try {
        // Each approval is its own savepoint so one failure doesn't abort the batch.
        const r = await approveRequest(sub, { requestId: p.id, comment: input.comment });
        approved.push({ requestId: r.requestId, employeeName: r.employeeName, days: r.days });
      } catch (err) {
        if (!(err instanceof DomainError)) throw err;
        skipped.push({ requestId: p.id, employeeName: p.employeeName, reason: err.message });
      }
    }
    return { approved, skipped, count: approved.length };
  });
}

export async function cancelRequest(ctx: ServiceContext, input: { requestId: string }) {
  return ctx.db.transaction(async (tx) => {
    const { req, resource } = await loadRequest(tx, input.requestId);
    assertCan(ctx.actor, "leave:update:self", resource);
    if (req.status !== "pending" && req.status !== "approved") {
      throw new DomainError("invalid_state", `Request is already ${req.status}.`);
    }
    if (req.status === "approved") await adjustUsed(tx, req.userId, req.type, -req.days);
    await tx
      .update(leaveRequests)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(eq(leaveRequests.id, req.id));
    await writeAudit(tx, ctx, { action: "leave.cancel", entityType: "leave_request", entityId: req.id });
    return {
      requestId: req.id,
      startDate: req.startDate,
      endDate: req.endDate,
      days: req.days,
      previousStatus: req.status,
      status: "cancelled" as const,
    };
  });
}

export async function undoCancel(ctx: ServiceContext, requestId: string, previousStatus: LeaveStatus) {
  return ctx.db.transaction(async (tx) => {
    const { req, resource } = await loadRequest(tx, requestId);
    assertCan(ctx.actor, "leave:update:self", resource);
    if (req.status !== "cancelled") throw new DomainError("invalid_state", "Request is not cancelled.");
    if (previousStatus === "approved") await adjustUsed(tx, req.userId, req.type, req.days);
    await tx
      .update(leaveRequests)
      .set({ status: previousStatus, updatedAt: new Date() })
      .where(eq(leaveRequests.id, requestId));
    await writeAudit(tx, ctx, { action: "leave.cancel.undo", entityType: "leave_request", entityId: requestId });
  });
}

export interface RescheduleInput {
  requestId: string;
  startDate: string;
  endDate: string;
}

/**
 * Moves a pending/approved request. Approved requests return to pending (they need re-approval)
 * and their days are released back to the balance.
 */
export async function rescheduleLeave(ctx: ServiceContext, input: RescheduleInput) {
  const today = ctx.today ?? todayIso();
  const days = validateRange(input.startDate, input.endDate, today);
  return ctx.db.transaction(async (tx) => {
    const { req, resource } = await loadRequest(tx, input.requestId);
    assertCan(ctx.actor, "leave:update:self", resource);
    if (req.status !== "pending" && req.status !== "approved") {
      throw new DomainError("invalid_state", `Cannot reschedule a ${req.status} request.`);
    }
    await assertNoOverlap(tx, req.userId, input.startDate, input.endDate, req.id);
    const bal = await getBalanceRow(tx, req.userId, req.type);
    const releasedUsed = req.status === "approved" ? req.days : 0;
    const pending = await pendingDays(tx, req.userId, req.type, req.id);
    const available = bal.total - (bal.used - releasedUsed) - pending;
    if (days > available) {
      throw new DomainError("insufficient_balance", `Only ${available} ${req.type} day(s) available.`);
    }
    if (releasedUsed) await adjustUsed(tx, req.userId, req.type, -releasedUsed);
    await tx
      .update(leaveRequests)
      .set({
        startDate: input.startDate,
        endDate: input.endDate,
        days,
        status: "pending",
        decidedBy: null,
        updatedAt: new Date(),
      })
      .where(eq(leaveRequests.id, req.id));
    await writeAudit(tx, ctx, {
      action: "leave.reschedule",
      entityType: "leave_request",
      entityId: req.id,
      details: { from: [req.startDate, req.endDate], to: [input.startDate, input.endDate] },
    });
    return {
      requestId: req.id,
      startDate: input.startDate,
      endDate: input.endDate,
      days,
      status: "pending" as const,
      previous: { startDate: req.startDate, endDate: req.endDate, days: req.days, status: req.status },
    };
  });
}

export async function undoReschedule(
  ctx: ServiceContext,
  requestId: string,
  previous: { startDate: string; endDate: string; days: number; status: LeaveStatus },
) {
  return ctx.db.transaction(async (tx) => {
    const { req, resource } = await loadRequest(tx, requestId);
    assertCan(ctx.actor, "leave:update:self", resource);
    if (req.status === "approved") await adjustUsed(tx, req.userId, req.type, -req.days);
    if (previous.status === "approved") await adjustUsed(tx, req.userId, req.type, previous.days);
    await tx
      .update(leaveRequests)
      .set({
        startDate: previous.startDate,
        endDate: previous.endDate,
        days: previous.days,
        status: previous.status,
        updatedAt: new Date(),
      })
      .where(eq(leaveRequests.id, requestId));
    await writeAudit(tx, ctx, { action: "leave.reschedule.undo", entityType: "leave_request", entityId: requestId });
  });
}
