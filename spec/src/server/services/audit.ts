import { desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { auditLogs, users } from "../db/schema";
import { assertCan } from "../rbac";
import type { ServiceContext } from "./context";

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | null;
  details?: Record<string, unknown>;
}

export async function writeAudit(db: Db, ctx: ServiceContext, entry: AuditEntry): Promise<void> {
  await db.insert(auditLogs).values({
    actorId: ctx.actor.id,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    details: entry.details ?? {},
    workflowId: ctx.workflowId ?? null,
  });
}

export async function listAuditLog(ctx: ServiceContext, input: { limit?: number } = {}) {
  assertCan(ctx.actor, "audit:view");
  const rows = await ctx.db
    .select({
      id: auditLogs.id,
      action: auditLogs.action,
      entityType: auditLogs.entityType,
      entityId: auditLogs.entityId,
      details: auditLogs.details,
      workflowId: auditLogs.workflowId,
      createdAt: auditLogs.createdAt,
      actorName: users.name,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorId))
    .orderBy(desc(auditLogs.id))
    .limit(Math.min(input.limit ?? 50, 200));
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}
