import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["support_agent", "finance_analyst", "admin"]);
export const paymentStatusEnum = pgEnum("payment_status", ["succeeded", "failed", "pending", "refunded"]);
export const orderStatusEnum = pgEnum("order_status", ["paid", "pending", "failed", "refunded", "shipped"]);
export const reportStatusEnum = pgEnum("report_status", ["generated", "exported", "voided"]);
export const workflowStatusEnum = pgEnum("workflow_status", [
  "planned",
  "awaiting_confirmation",
  "running",
  "completed",
  "failed",
  "cancelled",
  "rolled_back",
  "denied",
  "needs_clarification",
]);
export const stepStatusEnum = pgEnum("step_status", [
  "pending",
  "running",
  "verifying",
  "succeeded",
  "failed",
  "skipped",
  "compensated",
]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: roleEnum("role").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const products = pgTable("products", {
  id: text("id").primaryKey(), // prd_01
  name: text("name").notNull(),
  category: text("category").notNull(),
  price: doublePrecision("price").notNull(),
  rating: doublePrecision("rating").notNull(),
  specs: jsonb("specs").$type<Record<string, string | number>>().notNull(),
});

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(), // ord_5001
    customer: text("customer").notNull(),
    customerEmail: text("customer_email").notNull(),
    status: orderStatusEnum("status").notNull(),
    total: doublePrecision("total").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("orders_created").on(t.createdAt)],
);

export const payments = pgTable(
  "payments",
  {
    id: text("id").primaryKey(), // pay_1042
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: paymentStatusEnum("status").notNull(),
    amount: doublePrecision("amount").notNull(),
    method: text("method").notNull(), // card | wallet | bank_transfer
    failureCode: text("failure_code"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("payments_created").on(t.createdAt), index("payments_status").on(t.status)],
);

export const paymentEvents = pgTable(
  "payment_events",
  {
    id: serial("id").primaryKey(),
    paymentId: text("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    message: text("message").notNull(),
    payload: jsonb("payload").$type<Record<string, string | number | boolean | null>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("payment_events_payment_seq").on(t.paymentId, t.seq)],
);

export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  type: text("type").notNull(),
  rangeStart: text("range_start").notNull(),
  rangeEnd: text("range_end").notNull(),
  status: reportStatusEnum("status").notNull().default("generated"),
  engine: text("engine").notNull().default("standard"),
  rowCount: integer("row_count").notNull(),
  summary: jsonb("summary").$type<Record<string, number>>().notNull(),
  csv: text("csv"),
  csvSha256: text("csv_sha256"),
  redactedColumns: jsonb("redacted_columns").$type<string[]>(),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  exportedAt: timestamp("exported_at", { withTimezone: true }),
});

export const workflows = pgTable(
  "workflows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    intentText: text("intent_text").notNull(),
    goal: jsonb("goal"),
    status: workflowStatusEnum("status").notNull().default("planned"),
    /** Current plan (steps may be appended on replan). */
    plan: jsonb("plan").notNull(),
    planHash: text("plan_hash").notNull(),
    /** UI snapshot when the workflow started (restored on rollback). */
    startState: jsonb("start_state").notNull(),
    /** Latest known UI state (initial snapshot, then browser reports + data effects). */
    currentState: jsonb("current_state").notNull(),
    impact: jsonb("impact"),
    result: jsonb("result"),
    /** Demo-only failure injection. */
    simulate: jsonb("simulate"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("workflows_user").on(t.userId), index("workflows_created").on(t.createdAt)],
);

export const workflowSteps = pgTable(
  "workflow_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    index: integer("index").notNull(),
    actionId: text("action_id").notNull(),
    kind: text("kind").notNull(), // ui | data
    input: jsonb("input").notNull(),
    output: jsonb("output"),
    verification: jsonb("verification"),
    status: stepStatusEnum("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("workflow_steps_wf_index").on(t.workflowId, t.index)],
);

export const workflowEvents = pgTable(
  "workflow_events",
  {
    id: serial("id").primaryKey(),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("workflow_events_wf_seq").on(t.workflowId, t.seq)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: serial("id").primaryKey(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    details: jsonb("details").notNull(),
    workflowId: uuid("workflow_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_logs_created").on(t.createdAt)],
);

export type Role = (typeof roleEnum.enumValues)[number];
export type WorkflowStatus = (typeof workflowStatusEnum.enumValues)[number];
export type StepStatus = (typeof stepStatusEnum.enumValues)[number];
export type UserRow = typeof users.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type PaymentEventRow = typeof paymentEvents.$inferSelect;
export type ReportRow = typeof reports.$inferSelect;
export type WorkflowRow = typeof workflows.$inferSelect;
export type WorkflowStepRow = typeof workflowSteps.$inferSelect;
