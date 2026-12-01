import { describe, expect, it } from "vitest";
import { can, hasPermission, PERMISSIONS, permissionsOf, rolesWith } from "@/server/rbac";

describe("permission map", () => {
  it("support agents get view + diagnose only", () => {
    expect(permissionsOf("support_agent").sort()).toEqual(
      ["payment:diagnose", "payment:events:view", "payment:view", "product:view"].sort(),
    );
  });

  it("support agent is denied report:export (and report:generate)", () => {
    const d = can({ role: "support_agent" }, "report:export");
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("report:export");
    expect(d.grantedTo).toEqual(["finance_analyst", "admin"]);
    expect(hasPermission({ role: "support_agent" }, "report:generate")).toBe(false);
  });

  it("finance analysts add report generation and export, but not PII or user management", () => {
    expect(hasPermission({ role: "finance_analyst" }, "report:generate")).toBe(true);
    expect(hasPermission({ role: "finance_analyst" }, "report:export")).toBe(true);
    expect(hasPermission({ role: "finance_analyst" }, "pii:view")).toBe(false);
    expect(hasPermission({ role: "finance_analyst" }, "user:manage")).toBe(false);
  });

  it("admins have everything", () => {
    for (const p of PERMISSIONS) expect(hasPermission({ role: "admin" }, p)).toBe(true);
  });

  it("explains which roles hold a permission", () => {
    expect(rolesWith("payment:diagnose")).toEqual(["support_agent", "finance_analyst", "admin"]);
    expect(rolesWith("user:manage")).toEqual(["admin"]);
  });
});
