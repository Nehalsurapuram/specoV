import type { Role } from "./db/schema";

/**
 * Permission strings use `resource:action:scope`.
 * Scopes: self (own records), team (direct reports), all (everyone).
 */
export const PERMISSIONS = [
  "leave:create:self",
  "leave:view:self",
  "leave:update:self",
  "leave:view:team",
  "leave:approve:team",
  "leave:view:all",
  "leave:approve:all",
  "notify:manager:self",
  "audit:view",
  "user:manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const EMPLOYEE: Permission[] = [
  "leave:create:self",
  "leave:view:self",
  "leave:update:self",
  "notify:manager:self",
];
const MANAGER: Permission[] = [...EMPLOYEE, "leave:view:team", "leave:approve:team"];
const ADMIN: Permission[] = [...PERMISSIONS];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  employee: new Set(EMPLOYEE),
  manager: new Set(MANAGER),
  admin: new Set(ADMIN),
};

export interface Actor {
  id: string;
  role: Role;
  name: string;
}

/** The record a permission is being exercised on. */
export interface ResourceRef {
  ownerId: string;
  ownerManagerId: string | null;
}

export function hasPermission(actor: Pick<Actor, "role">, permission: Permission): boolean {
  return ROLE_PERMISSIONS[actor.role].has(permission);
}

/** Roles that hold a permission, used to explain denials. */
export function rolesWith(permission: Permission): Role[] {
  return (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) => ROLE_PERMISSIONS[r].has(permission));
}

export interface Decision {
  allowed: boolean;
  permission: Permission;
  role: Role;
  reason: string;
  /** For denials: roles that would have been granted this permission. */
  grantedTo: Role[];
}

/**
 * Role check plus (optional) resource-scope check.
 * - `*:self` requires actor to own the resource.
 * - `leave:approve:team` / `leave:view:team` require the actor to be the owner's manager
 *   (admins pass via the `:all` variant). Nobody may approve their own leave.
 */
export function can(actor: Actor, permission: Permission, resource?: ResourceRef): Decision {
  const base = { permission, role: actor.role, grantedTo: rolesWith(permission) };
  if (!hasPermission(actor, permission)) {
    return {
      ...base,
      allowed: false,
      reason: `Role "${actor.role}" lacks permission "${permission}".`,
    };
  }
  if (!resource) return { ...base, allowed: true, reason: `Role "${actor.role}" has "${permission}".` };

  if (permission.endsWith(":self")) {
    const ok = resource.ownerId === actor.id;
    return {
      ...base,
      allowed: ok,
      reason: ok ? "Actor owns the record." : "Record belongs to another user.",
    };
  }
  if (permission === "leave:approve:team" || permission === "leave:view:team") {
    if (permission === "leave:approve:team" && resource.ownerId === actor.id) {
      return { ...base, allowed: false, reason: "Nobody can approve or reject their own leave." };
    }
    const allScope: Permission = permission === "leave:approve:team" ? "leave:approve:all" : "leave:view:all";
    if (hasPermission(actor, allScope)) {
      return { ...base, allowed: true, reason: `Role "${actor.role}" has "${allScope}".` };
    }
    const ok = resource.ownerManagerId === actor.id;
    return {
      ...base,
      allowed: ok,
      reason: ok ? "Requester reports to the actor." : "Requester is not on the actor's team.",
    };
  }
  return { ...base, allowed: true, reason: `Role "${actor.role}" has "${permission}".` };
}

export class PermissionError extends Error {
  constructor(public readonly decision: Decision) {
    super(decision.reason);
    this.name = "PermissionError";
  }
}

export function assertCan(actor: Actor, permission: Permission, resource?: ResourceRef): void {
  const d = can(actor, permission, resource);
  if (!d.allowed) throw new PermissionError(d);
}
