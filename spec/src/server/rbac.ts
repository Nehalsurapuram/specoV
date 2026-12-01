import type { Role } from "@/lib/app-state";

export const PERMISSIONS = [
  "product:view",
  "payment:view",
  "payment:events:view",
  "payment:diagnose",
  "report:generate",
  "report:export",
  /** Unredacted customer PII in exports. */
  "pii:view",
  "audit:view",
  "user:manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const SUPPORT: Permission[] = ["product:view", "payment:view", "payment:events:view", "payment:diagnose"];
const FINANCE: Permission[] = [...SUPPORT, "report:generate", "report:export"];
const ADMIN: Permission[] = [...PERMISSIONS];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  support_agent: new Set(SUPPORT),
  finance_analyst: new Set(FINANCE),
  admin: new Set(ADMIN),
};

export interface Actor {
  id: string;
  name: string;
  role: Role;
}

export function hasPermission(actor: Pick<Actor, "role">, permission: Permission): boolean {
  return ROLE_PERMISSIONS[actor.role].has(permission);
}

export function permissionsOf(role: Role): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

/** Roles holding a permission — used to explain denials. */
export function rolesWith(permission: Permission): Role[] {
  return (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) => ROLE_PERMISSIONS[r].has(permission));
}

export interface Decision {
  allowed: boolean;
  permission: Permission;
  role: Role;
  reason: string;
  grantedTo: Role[];
}

export function can(actor: Pick<Actor, "role">, permission: Permission): Decision {
  const allowed = hasPermission(actor, permission);
  return {
    allowed,
    permission,
    role: actor.role,
    grantedTo: rolesWith(permission),
    reason: allowed
      ? `Role "${actor.role}" has "${permission}".`
      : `Role "${actor.role}" lacks "${permission}" (held by: ${rolesWith(permission).join(", ")}).`,
  };
}

export class PermissionError extends Error {
  constructor(public readonly decision: Decision) {
    super(decision.reason);
    this.name = "PermissionError";
  }
}

export function assertCan(actor: Pick<Actor, "role">, permission: Permission): void {
  const d = can(actor, permission);
  if (!d.allowed) throw new PermissionError(d);
}
