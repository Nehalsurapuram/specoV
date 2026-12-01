import { describe, expect, it } from "vitest";
import { can, hasPermission, PERMISSIONS, rolesWith, type Actor } from "@/server/rbac";

const emp: Actor = { id: "e", role: "employee", name: "E" };
const mgr: Actor = { id: "m", role: "manager", name: "M" };
const otherMgr: Actor = { id: "m2", role: "manager", name: "M2" };
const admin: Actor = { id: "a", role: "admin", name: "A" };

describe("permission map", () => {
  it("employees can only act on themselves", () => {
    expect(hasPermission(emp, "leave:create:self")).toBe(true);
    expect(hasPermission(emp, "leave:approve:team")).toBe(false);
    expect(hasPermission(emp, "audit:view")).toBe(false);
  });
  it("managers add team approval", () => {
    expect(hasPermission(mgr, "leave:approve:team")).toBe(true);
    expect(hasPermission(mgr, "leave:approve:all")).toBe(false);
    expect(hasPermission(mgr, "user:manage")).toBe(false);
  });
  it("admins have every permission", () => {
    for (const p of PERMISSIONS) expect(hasPermission(admin, p)).toBe(true);
  });
  it("explains which roles hold a permission", () => {
    expect(rolesWith("leave:approve:team")).toEqual(["manager", "admin"]);
    expect(rolesWith("audit:view")).toEqual(["admin"]);
  });
});

describe("can()", () => {
  const empOfMgr = { ownerId: "e", ownerManagerId: "m" };

  it("denies employees approval with the missing permission named", () => {
    const d = can(emp, "leave:approve:team", { ownerId: "x", ownerManagerId: "e" });
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("leave:approve:team");
    expect(d.grantedTo).toContain("manager");
  });

  it("manager approves only their own team", () => {
    expect(can(mgr, "leave:approve:team", empOfMgr).allowed).toBe(true);
    const d = can(otherMgr, "leave:approve:team", empOfMgr);
    expect(d.allowed).toBe(false);
    expect(d.reason).toMatch(/not on the actor's team/);
  });

  it("nobody approves their own leave, not even admins", () => {
    expect(can(mgr, "leave:approve:team", { ownerId: "m", ownerManagerId: "m" }).allowed).toBe(false);
    expect(can(admin, "leave:approve:team", { ownerId: "a", ownerManagerId: null }).allowed).toBe(false);
  });

  it("admins approve anyone else via leave:approve:all", () => {
    expect(can(admin, "leave:approve:team", empOfMgr).allowed).toBe(true);
  });

  it("self-scoped permissions require ownership", () => {
    expect(can(emp, "leave:update:self", { ownerId: "e", ownerManagerId: null }).allowed).toBe(true);
    expect(can(emp, "leave:update:self", { ownerId: "zz", ownerManagerId: null }).allowed).toBe(false);
  });
});
