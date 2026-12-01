import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { workflowEvents } from "../db/schema";
import type { WorkflowEvent } from "@/lib/workflow-types";

/**
 * Appends an event with the next per-workflow sequence number in one statement.
 * The unique (workflow_id, seq) index turns concurrent writers into a retryable conflict.
 */
export async function appendEvent<T extends WorkflowEvent["type"]>(
  db: Db,
  workflowId: string,
  type: T,
  payload: Extract<WorkflowEvent, { type: T }>["payload"],
): Promise<void> {
  const json = JSON.stringify(payload);
  for (let attempt = 0; ; attempt++) {
    try {
      await db.execute(sql`
        insert into workflow_events (workflow_id, seq, type, payload)
        select ${workflowId}, coalesce(max(seq), 0) + 1, ${type}, ${json}::jsonb
        from workflow_events where workflow_id = ${workflowId}`);
      return;
    } catch (err) {
      if (attempt >= 3) throw err;
    }
  }
}

export async function listEvents(db: Db, workflowId: string, afterSeq = 0): Promise<WorkflowEvent[]> {
  const rows = await db
    .select()
    .from(workflowEvents)
    .where(and(eq(workflowEvents.workflowId, workflowId), gt(workflowEvents.seq, afterSeq)))
    .orderBy(asc(workflowEvents.seq));
  return rows.map(
    (r) =>
      ({
        seq: r.seq,
        type: r.type,
        payload: r.payload,
        at: r.createdAt.toISOString(),
      }) as WorkflowEvent,
  );
}
