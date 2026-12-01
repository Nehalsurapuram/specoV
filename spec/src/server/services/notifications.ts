import { desc, eq } from "drizzle-orm";
import { notifications, users } from "../db/schema";
import { assertCan } from "../rbac";
import { writeAudit } from "./audit";
import { DomainError, type ServiceContext } from "./context";

export async function notifyManager(
  ctx: ServiceContext,
  input: { message: string; relatedRequestId?: string | null },
) {
  assertCan(ctx.actor, "notify:manager:self");
  return ctx.db.transaction(async (tx) => {
    const [me] = await tx.select().from(users).where(eq(users.id, ctx.actor.id));
    if (!me?.managerId) throw new DomainError("invalid_state", "You don't have a manager on record.");
    const [manager] = await tx.select().from(users).where(eq(users.id, me.managerId));
    if (!manager) throw new DomainError("not_found", "Manager not found.");
    const [row] = await tx
      .insert(notifications)
      .values({
        recipientId: manager.id,
        senderId: ctx.actor.id,
        message: input.message.slice(0, 500),
        relatedRequestId: input.relatedRequestId ?? null,
      })
      .returning();
    if (!row) throw new Error("insert failed");
    await writeAudit(tx, ctx, {
      action: "notification.send",
      entityType: "notification",
      entityId: row.id,
      details: { to: manager.name },
    });
    return { notificationId: row.id, managerName: manager.name, message: row.message };
  });
}

export async function undoNotify(ctx: ServiceContext, notificationId: string) {
  return ctx.db.transaction(async (tx) => {
    await tx.delete(notifications).where(eq(notifications.id, notificationId));
    await writeAudit(tx, ctx, {
      action: "notification.retract",
      entityType: "notification",
      entityId: notificationId,
    });
  });
}

export async function listMyNotifications(ctx: ServiceContext) {
  const rows = await ctx.db
    .select({
      id: notifications.id,
      message: notifications.message,
      createdAt: notifications.createdAt,
      senderName: users.name,
    })
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.senderId))
    .where(eq(notifications.recipientId, ctx.actor.id))
    .orderBy(desc(notifications.createdAt))
    .limit(50);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}
