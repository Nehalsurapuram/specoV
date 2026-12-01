import { and, asc, desc, eq, gte, ilike, lt, or } from "drizzle-orm";
import { addDays } from "@/lib/dates";
import { orders, paymentEvents, payments } from "../db/schema";
import { assertCan } from "../rbac";
import { DomainError, type ServiceContext } from "./context";

export interface PaymentFilters {
  status?: string | null;
  method?: string | null;
  start?: string | null;
  end?: string | null;
  q?: string | null;
}

export async function listPayments(ctx: ServiceContext, f: PaymentFilters = {}, limit = 200) {
  assertCan(ctx.actor, "payment:view");
  const conds = [];
  if (f.status) conds.push(eq(payments.status, f.status as "failed"));
  if (f.method) conds.push(eq(payments.method, f.method));
  if (f.start) conds.push(gte(payments.createdAt, new Date(`${f.start}T00:00:00Z`)));
  if (f.end) conds.push(lt(payments.createdAt, new Date(`${addDays(f.end, 1)}T00:00:00Z`)));
  if (f.q) {
    const q = `%${f.q.replace(/[%_]/g, "")}%`;
    conds.push(or(ilike(payments.id, q), ilike(orders.customer, q))!);
  }
  const rows = await ctx.db
    .select({
      id: payments.id,
      orderId: payments.orderId,
      status: payments.status,
      amount: payments.amount,
      method: payments.method,
      failureCode: payments.failureCode,
      createdAt: payments.createdAt,
      customer: orders.customer,
    })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(payments.createdAt))
    .limit(Math.min(limit, 500));
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

export async function getPayment(ctx: ServiceContext, id: string) {
  assertCan(ctx.actor, "payment:view");
  const [row] = await ctx.db
    .select({ p: payments, o: orders })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(eq(payments.id, id));
  if (!row) throw new DomainError("not_found", `Payment ${id} not found.`);
  return {
    id: row.p.id,
    status: row.p.status,
    amount: row.p.amount,
    method: row.p.method,
    failureCode: row.p.failureCode,
    createdAt: row.p.createdAt.toISOString(),
    order: { id: row.o.id, customer: row.o.customer, status: row.o.status, total: row.o.total },
  };
}

export async function getPaymentEvents(ctx: ServiceContext, id: string) {
  assertCan(ctx.actor, "payment:events:view");
  const rows = await ctx.db
    .select()
    .from(paymentEvents)
    .where(eq(paymentEvents.paymentId, id))
    .orderBy(asc(paymentEvents.seq));
  if (!rows.length) {
    const [p] = await ctx.db.select({ id: payments.id }).from(payments).where(eq(payments.id, id));
    if (!p) throw new DomainError("not_found", `Payment ${id} not found.`);
  }
  return rows.map((e) => ({
    seq: e.seq,
    type: e.type,
    message: e.message,
    payload: e.payload,
    createdAt: e.createdAt.toISOString(),
  }));
}
