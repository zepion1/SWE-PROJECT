import { describe, expect, it } from "vitest";
import { userContext } from "../src/core/request-context";
import { AuditService, redact } from "../src/modules/m13-audit-reporting/service";
import { createStubAdapters } from "../src/adapters/stubs";
import { fixedClock } from "../src/core/clock";
import { openDatabase } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";
import { TEST_NOW } from "./helpers";

describe("M13 audit writer (Audit Port, F3)", () => {

  it("records the actor, pharmacy, correlation ID, time and before/after values, without sensitive keys", () => {
    const db = openDatabase(":memory:");
    try {
      runMigrations(db);
      const audit = new AuditService({ db, clock: fixedClock(TEST_NOW), adapters: createStubAdapters() });
      const context = userContext({ userId: "user-manager", role: "PHARMACIST_MANAGER", pharmacyId: "store-montclair", correlationId: "req-7" });
      audit.record({
        context,
        action: "TEST",
        entityType: "lot",
        entityId: "lot-amox-1",
        before: { onHand: 1 },
        after: { onHand: 2, nested: { passwordHash: "x", codeHash: "y", ok: true } },
      });
      const row = db.prepare("SELECT * FROM audit_events WHERE action = 'TEST'").get() as Record<string, string>;
      expect(row).toMatchObject({ actor_type: "USER", actor_id: "user-manager", store_id: "store-montclair", request_id: "req-7" });
      expect(row.at).toBe(TEST_NOW);
      expect(JSON.parse(row.after_json!)).toEqual({ onHand: 2, nested: { ok: true } });
    } finally {
      db.close();
    }
  });

  it("redacts password, secret, token and code keys at any depth", () => {
    expect(redact({ a: 1, token: "t", list: [{ otp: "1", b: 2 }], userPassword: "p", code_hash: "h" })).toEqual({
      a: 1,
      list: [{ b: 2 }],
    });
  });
});
