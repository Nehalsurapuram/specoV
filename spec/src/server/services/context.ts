import type { Db } from "../db/client";
import type { Actor } from "../rbac";

export interface ServiceContext {
  db: Db;
  actor: Actor;
  /** Overridable for deterministic tests. */
  today?: string;
  workflowId?: string;
}

export type DomainErrorCode =
  | "validation"
  | "not_found" // needs user input → clarification rung
  | "conflict"
  | "invalid_state"
  | "transient"; // infrastructure (e.g. gateway 5xx) → retry / replan rungs

export class DomainError extends Error {
  constructor(
    public readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}
