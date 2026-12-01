import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PermissionError } from "@/server/rbac";
import { DomainError, type ServiceContext } from "@/server/services/context";
import * as leave from "@/server/services/leave";
import { notifyManager } from "@/server/services/notifications";
import { listAuditLog } from "@/server/services/audit";
import { createTestDb, EMAILS, TODAY, type TestEnv } from "./helpers";

let env: TestEnv;
beforeEach(async () => {
  env = await createTestDb();
});
afterEach(async () => {
  await env.close();
});

async function ctx(email: string): Promise<ServiceContext> {
  return { db: env.db, actor: await env.actor(email), today: TODAY };
}

const annual = (b: leave.BalanceView[]) => b.find((x) => x.type === "annual")!;

describe("applyLeave", () => {
  it("creates a pending request and reserves balance", async () => {
    const c = await ctx(EMAILS.ethan);
    const before = annual(await leave.getBalance(c)).available;
    const r = await leave.applyLeave(c, { type: "annual", startDate: "2026-12-04", endDate: "2026-12-07" });
    expect(r.days).toBe(2); // Fri + Mon, weekend excluded
    expect(r.status).toBe("pending");
    expect(annual(await leave.getBalance(c)).available).toBe(before - 2);
  });

  it("rejects overlapping dates", async () => {
    const c = await ctx(EMAILS.ethan); // has approved leave 2026-12-09..10
    await expect(leave.applyLeave(c, { type: "annual", startDate: "2026-12-10", endDate: "2026-12-11" })).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("rejects insufficient balance", async () => {
    const c = await ctx(EMAILS.ethan);
    await expect(
      leave.applyLeave(c, { type: "personal", startDate: "2027-01-04", endDate: "2027-01-08" }),
    ).rejects.toMatchObject({ code: "insufficient_balance" });
  });

  it("rejects past dates and weekend-only ranges", async () => {
    const c = await ctx(EMAILS.ethan);
    await expect(leave.applyLeave(c, { type: "annual", startDate: "2026-11-30", endDate: "2026-11-30" })).rejects.toBeInstanceOf(
      DomainError,
    );
    await expect(leave.applyLeave(c, { type: "annual", startDate: "2026-12-05", endDate: "2026-12-06" })).rejects.toThrow(
      /no working days/,
    );
  });
});

describe("approvals", () => {
  it("manager approves own team and balance is consumed", async () => {
    const maya = await ctx(EMAILS.maya);
    const [priyaReq] = (await leave.listPendingApprovals(maya)).filter((r) => r.employeeName === "Priya Patel");
    const r = await leave.approveRequest(maya, { requestId: priyaReq!.id });
    expect(r.status).toBe("approved");
    const priya = await ctx(EMAILS.priya);
    expect(annual(await leave.getBalance(priya)).used).toBe(8 + 3);
  });

  it("manager cannot approve another team's request", async () => {
    const omar = await ctx(EMAILS.omar);
    const maya = await ctx(EMAILS.maya);
    const [priyaReq] = await leave.listPendingApprovals(maya);
    await expect(leave.approveRequest(omar, { requestId: priyaReq!.id })).rejects.toBeInstanceOf(PermissionError);
  });

  it("employee cannot approve or list approvals", async () => {
    const ethan = await ctx(EMAILS.ethan);
    const maya = await ctx(EMAILS.maya);
    const [req] = await leave.listPendingApprovals(maya);
    await expect(leave.approveRequest(ethan, { requestId: req!.id })).rejects.toBeInstanceOf(PermissionError);
    await expect(leave.listPendingApprovals(ethan)).rejects.toBeInstanceOf(PermissionError);
  });

  it("only pending requests can be decided", async () => {
    const maya = await ctx(EMAILS.maya);
    const [req] = await leave.listPendingApprovals(maya);
    await leave.rejectRequest(maya, { requestId: req!.id, reason: "Busy period" });
    await expect(leave.approveRequest(maya, { requestId: req!.id })).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("approveAllPending approves the manager's team only", async () => {
    const maya = await ctx(EMAILS.maya);
    const r = await leave.approveAllPending(maya);
    expect(r.count).toBe(2);
    expect(await leave.listPendingApprovals(maya)).toHaveLength(0);
    const omar = await ctx(EMAILS.omar);
    expect(await leave.listPendingApprovals(omar)).toHaveLength(2);
  });

  it("revertDecision undoes an approval", async () => {
    const maya = await ctx(EMAILS.maya);
    const [req] = await leave.listPendingApprovals(maya);
    await leave.approveRequest(maya, { requestId: req!.id });
    await leave.revertDecision(maya, req!.id);
    expect((await leave.listPendingApprovals(maya)).map((r) => r.id)).toContain(req!.id);
  });
});

describe("cancel / reschedule / notify", () => {
  it("cancelling an approved request releases used days, undo restores them", async () => {
    const c = await ctx(EMAILS.ethan);
    const [req] = await leave.listMyRequests(c, { status: "approved" });
    const used = annual(await leave.getBalance(c)).used;
    const r = await leave.cancelRequest(c, { requestId: req!.id });
    expect(annual(await leave.getBalance(c)).used).toBe(used - 2);
    await leave.undoCancel(c, req!.id, r.previousStatus);
    expect(annual(await leave.getBalance(c)).used).toBe(used);
  });

  it("cannot cancel someone else's request", async () => {
    const c = await ctx(EMAILS.ethan);
    const maya = await ctx(EMAILS.maya);
    const [other] = await leave.listPendingApprovals(maya);
    await expect(leave.cancelRequest(c, { requestId: other!.id })).rejects.toBeInstanceOf(PermissionError);
  });

  it("reschedule moves dates, re-opens approval, and is undoable", async () => {
    const c = await ctx(EMAILS.ethan);
    const [req] = await leave.listMyRequests(c, { status: "approved" });
    const r = await leave.rescheduleLeave(c, { requestId: req!.id, startDate: "2026-12-16", endDate: "2026-12-17" });
    expect(r.status).toBe("pending");
    expect(r.previous.status).toBe("approved");
    await leave.undoReschedule(c, req!.id, r.previous);
    const [back] = await leave.listMyRequests(c, { status: "approved" });
    expect(back!.startDate).toBe(req!.startDate);
    expect(annual(await leave.getBalance(c)).used).toBe(10);
  });

  it("notifies the manager and writes audit logs", async () => {
    const c = await ctx(EMAILS.ethan);
    const r = await notifyManager(c, { message: "hi" });
    expect(r.managerName).toBe("Maya Manager");
    const admin = await ctx(EMAILS.admin);
    const audit = await listAuditLog(admin);
    expect(audit.map((a) => a.action)).toContain("notification.send");
    await expect(listAuditLog(c)).rejects.toBeInstanceOf(PermissionError);
  });
});
