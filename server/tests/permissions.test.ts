import { describe, expect, it } from "vitest";
import { serviceContext, userContext } from "../src/core/request-context";
import { authorize, isPermitted, type Permission } from "../src/modules/m01-identity/rbac";

const technician = userContext({ userId: "u-tech", role: "TECHNICIAN", pharmacyId: "PH-A", correlationId: "t" });
const manager = userContext({ userId: "u-mgr", role: "PHARMACIST_MANAGER", pharmacyId: "PH-A", correlationId: "t" });
const admin = userContext({ userId: "u-admin", role: "SYSTEM_ADMIN", pharmacyId: null, correlationId: "t" });

/** Design Table 9.1.1, row by row: [operation, permission, technician, manager, admin]. */
const MATRIX: [string, Permission, boolean, boolean, boolean][] = [
  ["Inspect delivery and enter physical quantities", "INSPECT_DELIVERY", true, false, false],
  ["Confirm kept quantities for an incorrect delivery", "CONFIRM_DELIVERY", false, true, false],
  ["Approve adjustments", "APPROVE_ADJUSTMENT", false, true, false],
  ["Approve order", "APPROVE_ORDER", false, true, false],
  ["View detailed lots", "VIEW_LOTS", true, true, false],
  ["Manage users", "MANAGE_USERS", false, false, true],
  ["Manage stores", "MANAGE_STORES", false, false, true],
  ["Review forecasts and recommendations", "REVIEW_FORECASTS", false, true, false],
];

describe("RolePolicy follows Design Table 9.1.1", () => {
  it.each(MATRIX)("%s", (_operation, permission, tech, mgr, adm) => {
    expect(isPermitted(technician, permission)).toBe(tech);
    expect(isPermitted(manager, permission)).toBe(mgr);
    expect(isPermitted(admin, permission)).toBe(adm);
  });

  it("both pharmacy roles record counts and removals; only the manager approves (UC-06, UC-07)", () => {
    for (const context of [technician, manager]) {
      expect(isPermitted(context, "RECORD_COUNT")).toBe(true);
      expect(isPermitted(context, "RECORD_STOCK_REMOVAL")).toBe(true);
    }
    expect(isPermitted(technician, "APPROVE_ADJUSTMENT")).toBe(false);
  });

  it("both pharmacy roles read purchase orders; only the manager drafts, sends and invoices them (UC-01, UC-08)", () => {
    expect(isPermitted(technician, "VIEW_ORDERS")).toBe(true);
    expect(isPermitted(manager, "VIEW_ORDERS")).toBe(true);
    expect(isPermitted(admin, "VIEW_ORDERS")).toBe(false);
    for (const permission of ["DRAFT_ORDER", "SEND_ORDER", "RECORD_PURCHASE_INVOICE", "MANAGE_SUPPLIERS"] as const) {
      expect(isPermitted(technician, permission)).toBe(false);
      expect(isPermitted(manager, permission)).toBe(true);
    }
  });

  it("limits every pharmacy operation to the session's pharmacy", () => {
    expect(authorize(manager, "APPROVE_ADJUSTMENT", "PH-A")).toEqual({ allowed: true });
    expect(authorize(manager, "APPROVE_ADJUSTMENT", "PH-B")).toEqual({ allowed: false, reason: "FORBIDDEN" });
    expect(authorize(admin, "MANAGE_USERS", null).allowed).toBe(true);
    expect(authorize(admin, "VIEW_LOTS", "PH-A").allowed).toBe(false);
  });

  it("gives service contexts only what they need", () => {
    const pos = serviceContext("POS_ADAPTER", "t", "PH-A");
    expect(isPermitted(pos, "RECORD_SALE")).toBe(true);
    expect(isPermitted(pos, "APPROVE_ADJUSTMENT")).toBe(false);
    expect(isPermitted(serviceContext("AUTH", "t"), "VIEW_LOTS")).toBe(false);
  });
});
