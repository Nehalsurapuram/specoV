import { z } from "zod";
import { formatRange, ISO_DATE } from "@/lib/dates";
import type { Permission } from "../rbac";
import { listAuditLog } from "../services/audit";
import type { ServiceContext } from "../services/context";
import * as leave from "../services/leave";
import { notifyManager, undoNotify } from "../services/notifications";

export type Risk = "low" | "high";

/** Type-erased tool, as stored in the registry. */
export interface Tool {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  requiredPermission: Permission;
  risk: Risk;
  reversible: boolean;
  /** Reads never change state, so they're never compensated and need no justification. */
  readOnly: boolean;
  /**
   * Prompt-injection guard: a state-changing step only runs if the user's OWN message
   * plausibly asked for it. Stored data can never satisfy this check.
   */
  justifiedBy: (userMessage: string) => boolean;
  execute(ctx: ServiceContext, input: unknown): Promise<unknown>;
  undo?: (ctx: ServiceContext, input: unknown, output: unknown) => Promise<void>;
  summarize(output: unknown): string;
}

interface ToolSpec<S extends z.ZodType, O> {
  name: string;
  description: string;
  inputSchema: S;
  requiredPermission: Permission;
  risk: Risk;
  readOnly?: boolean;
  justifiedBy?: (userMessage: string) => boolean;
  execute(ctx: ServiceContext, input: z.infer<S>): Promise<O>;
  undo?: (ctx: ServiceContext, input: z.infer<S>, output: O) => Promise<void>;
  summarize(output: O): string;
}

function defineTool<S extends z.ZodType, O>(spec: ToolSpec<S, O>): Tool {
  const { undo } = spec;
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    requiredPermission: spec.requiredPermission,
    risk: spec.risk,
    readOnly: spec.readOnly ?? false,
    reversible: (spec.readOnly ?? false) || Boolean(undo),
    justifiedBy: spec.justifiedBy ?? (() => true),
    execute: (ctx, input) => spec.execute(ctx, spec.inputSchema.parse(input)),
    // Outputs are persisted as JSON by the engine and handed back verbatim, so the cast is sound.
    undo: undo ? (ctx, input, output) => undo(ctx, spec.inputSchema.parse(input), output as O) : undefined,
    summarize: (output) => spec.summarize(output as O),
  };
}

const words = (re: RegExp) => (msg: string) => re.test(msg);

const isoDate = z.string().regex(ISO_DATE, "Use YYYY-MM-DD").describe("Calendar date, YYYY-MM-DD");
const requestId = z.uuid().describe("Leave request id taken from the provided data blocks");
const leaveType = z.enum(["annual", "sick", "personal"]);

export const tools: Tool[] = [
  defineTool({
    name: "apply_leave",
    description:
      "Submit a new leave request for the current user. Use for 'take X off', 'book leave', 'I'm sick tomorrow'. Weekends are not counted.",
    inputSchema: z.strictObject({
      type: leaveType.default("annual").describe("annual (default), sick or personal"),
      startDate: isoDate,
      endDate: isoDate.describe("Inclusive end date; equal to startDate for a single day"),
      reason: z.string().max(300).optional(),
    }),
    requiredPermission: "leave:create:self",
    risk: "low",
    justifiedBy: words(/\b(take|book|apply|request|off|leave|vacation|holiday|sick|pto|day)\b/i),
    execute: (ctx, i) => leave.applyLeave(ctx, i),
    undo: (ctx, _i, o) => leave.undoApplyLeave(ctx, o.requestId),
    summarize: (o) => `Requested ${o.days} ${o.type} day(s), ${formatRange(o.startDate, o.endDate)} (pending approval).`,
  }),
  defineTool({
    name: "get_balance",
    description: "Show the current user's leave balances (total, used, pending, available) per leave type.",
    inputSchema: z.strictObject({}),
    requiredPermission: "leave:view:self",
    risk: "low",
    readOnly: true,
    execute: (ctx) => leave.getBalance(ctx),
    summarize: (o) => o.map((b) => `${b.type}: ${b.available} available`).join(", "),
  }),
  defineTool({
    name: "list_my_requests",
    description: "List the current user's own leave requests, optionally filtered by status.",
    inputSchema: z.strictObject({
      status: z.enum(["pending", "approved", "rejected", "cancelled"]).optional(),
    }),
    requiredPermission: "leave:view:self",
    risk: "low",
    readOnly: true,
    execute: (ctx, i) => leave.listMyRequests(ctx, i),
    summarize: (o) => `${o.length} request(s) found.`,
  }),
  defineTool({
    name: "list_pending_approvals",
    description: "List pending leave requests from the manager's team that await a decision.",
    inputSchema: z.strictObject({}),
    requiredPermission: "leave:approve:team",
    risk: "low",
    readOnly: true,
    execute: (ctx) => leave.listPendingApprovals(ctx),
    summarize: (o) =>
      o.length
        ? `${o.length} pending: ${o.map((r) => `${r.employeeName} (${r.days}d)`).join(", ")}.`
        : "No pending approvals.",
  }),
  defineTool({
    name: "approve_request",
    description: "Approve ONE pending leave request from a direct report, by request id.",
    inputSchema: z.strictObject({ requestId, comment: z.string().max(300).optional() }),
    requiredPermission: "leave:approve:team",
    risk: "high",
    justifiedBy: words(/\b(approve|accept|greenlight|sign off on)\b/i),
    execute: (ctx, i) => leave.approveRequest(ctx, i),
    undo: (ctx, _i, o) => leave.revertDecision(ctx, o.requestId),
    summarize: (o) => `Approved ${o.employeeName}'s ${o.days}-day leave (${formatRange(o.startDate, o.endDate)}).`,
  }),
  defineTool({
    name: "reject_request",
    description: "Reject ONE pending leave request from a direct report, with a reason.",
    inputSchema: z.strictObject({ requestId, reason: z.string().min(1).max(300) }),
    requiredPermission: "leave:approve:team",
    risk: "high",
    justifiedBy: words(/\b(reject|decline|deny|refuse)\b/i),
    execute: (ctx, i) => leave.rejectRequest(ctx, i),
    undo: (ctx, _i, o) => leave.revertDecision(ctx, o.requestId),
    summarize: (o) => `Rejected ${o.employeeName}'s leave request.`,
  }),
  defineTool({
    name: "approve_all_pending",
    description: "Bulk-approve every pending leave request on the manager's team.",
    inputSchema: z.strictObject({ comment: z.string().max(300).optional() }),
    requiredPermission: "leave:approve:team",
    risk: "high",
    justifiedBy: (m) => /\b(approve|accept)\b/i.test(m) && /\b(all|every|everything|bulk|each)\b/i.test(m),
    execute: (ctx, i) => leave.approveAllPending(ctx, i),
    undo: async (ctx, _i, o) => {
      for (const a of [...o.approved].reverse()) await leave.revertDecision(ctx, a.requestId);
    },
    summarize: (o) =>
      `Approved ${o.count} request(s)` + (o.skipped.length ? `, skipped ${o.skipped.length}.` : "."),
  }),
  defineTool({
    name: "cancel_request",
    description: "Cancel one of the current user's own pending or approved leave requests.",
    inputSchema: z.strictObject({ requestId }),
    requiredPermission: "leave:update:self",
    risk: "low",
    justifiedBy: words(/\b(cancel|withdraw|drop|scrap)\b/i),
    execute: (ctx, i) => leave.cancelRequest(ctx, i),
    undo: (ctx, _i, o) => leave.undoCancel(ctx, o.requestId, o.previousStatus),
    summarize: (o) => `Cancelled leave ${formatRange(o.startDate, o.endDate)}.`,
  }),
  defineTool({
    name: "reschedule_leave",
    description:
      "Move one of the current user's own leave requests to new dates. Approved leave goes back to pending for re-approval.",
    inputSchema: z.strictObject({ requestId, startDate: isoDate, endDate: isoDate }),
    requiredPermission: "leave:update:self",
    risk: "low",
    justifiedBy: words(/\b(move|reschedule|shift|change|postpone|push|switch)\b/i),
    execute: (ctx, i) => leave.rescheduleLeave(ctx, i),
    undo: (ctx, _i, o) => leave.undoReschedule(ctx, o.requestId, o.previous),
    summarize: (o) =>
      `Moved leave from ${formatRange(o.previous.startDate, o.previous.endDate)} to ${formatRange(o.startDate, o.endDate)}.`,
  }),
  defineTool({
    name: "notify_manager",
    description:
      "Send a short message to the current user's manager. relatedRequestId may reference an earlier step's output, e.g. \"$steps.0.output.requestId\".",
    inputSchema: z.strictObject({
      message: z.string().min(1).max(500),
      relatedRequestId: requestId.optional(),
    }),
    requiredPermission: "notify:manager:self",
    risk: "low",
    justifiedBy: (m) => /\b(manager|boss|lead)\b/i.test(m) && /\b(tell|notify|inform|message|ping|let|email|update)\b/i.test(m),
    execute: (ctx, i) => notifyManager(ctx, i),
    undo: (ctx, _i, o) => undoNotify(ctx, o.notificationId),
    summarize: (o) => `Notified ${o.managerName}.`,
  }),
  defineTool({
    name: "view_audit_log",
    description: "Show recent audit log entries (admins only).",
    inputSchema: z.strictObject({ limit: z.number().int().min(1).max(200).optional() }),
    requiredPermission: "audit:view",
    risk: "low",
    readOnly: true,
    execute: (ctx, i) => listAuditLog(ctx, i),
    summarize: (o) => `${o.length} audit entries.`,
  }),
];

const byName = new Map(tools.map((t) => [t.name, t]));

export function getTool(name: string): Tool | undefined {
  return byName.get(name);
}

export const TOOL_NAMES = tools.map((t) => t.name);

export interface LLMToolDefinition {
  name: string;
  description: string;
  input_schema: { type: "object"; [k: string]: unknown };
}

/** JSON Schema (derived from Zod) in the Claude tool-calling format. */
export function toLLMTool(tool: Tool): LLMToolDefinition {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(tool.inputSchema, { io: "input" }) as Record<
    string,
    unknown
  >;
  const risk = tool.risk === "high" ? " [HIGH RISK: the user will be asked to confirm]" : "";
  return {
    name: tool.name,
    description: tool.description + risk,
    input_schema: { ...schema, type: "object" },
  };
}

export function registryToLLMTools(subset: Tool[] = tools): LLMToolDefinition[] {
  return subset.map(toLLMTool);
}
