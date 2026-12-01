import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { userContext } from "../src/core/request-context";
import { redact } from "../src/modules/m13-audit-reporting/service";
import { bearer, createTestApp, signIn, TEST_NOW } from "./helpers";

describe("M13 audit writer (Audit Port) and audit log (F3)", () => {
  let t: ReturnType<typeof createTestApp>;
  beforeEach(() => {
    t = createTestApp({ seed: true });
  });

  it("records the actor, pharmacy, correlation ID, time and before/after values, without sensitive keys", () => {
    const context = userContext({ userId: "user-manager", role: "PHARMACIST_MANAGER", pharmacyId: "store-montclair", correlationId: "req-7" });
    t.ctx.audit.record({
      context,
      action: "TEST",
      entityType: "lot",
      entityId: "lot-amox-1",
      before: { onHand: 1 },
      after: { onHand: 2, nested: { passwordHash: "x", codeHash: "y", ok: true } },
    });
    const row = t.db.prepare("SELECT * FROM audit_events WHERE action = 'TEST'").get() as Record<string, string>;
    expect(row).toMatchObject({ actor_type: "USER", actor_id: "user-manager", store_id: "store-montclair", request_id: "req-7" });
    expect(row.at).toBe(TEST_NOW);
    expect(JSON.parse(row.after_json!)).toEqual({ onHand: 2, nested: { ok: true } });
  });

  it("redacts password, secret, token and code keys at any depth", () => {
    expect(redact({ a: 1, token: "t", list: [{ otp: "1", b: 2 }], userPassword: "p", code_hash: "h" })).toEqual({
      a: 1,
      list: [{ b: 2 }],
    });
  });

  it("lets the System Administrator read the audit log, newest first, with filters", async () => {
    const admin = await signIn(t.app, "admin");
    await signIn(t.app, "tech");

    const res = await request(t.app).get("/api/v1/audit").query({ entityId: "user-tech" }).set(bearer(admin));
    expect(res.status).toBe(200);
    expect(res.body.data.map((e: { action: string }) => e.action)).toEqual(["LOGIN_SUCCEEDED", "SIGN_IN_CODE_SENT"]);

    const one = await request(t.app).get("/api/v1/audit").query({ limit: 1 }).set(bearer(admin));
    expect(one.body.data).toHaveLength(1);
  });

  it("denies the audit log to other roles", async () => {
    const manager = await signIn(t.app, "manager");
    expect((await request(t.app).get("/api/v1/audit").set(bearer(manager))).status).toBe(403);
  });
});
