import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bearer, createTestApp, signIn } from "./helpers";

describe("M13 audit log authorization (F3)", () => {
  let t: ReturnType<typeof createTestApp>;
  beforeEach(() => {
    t = createTestApp({ seed: true });
  });
  afterEach(() => t.db.close());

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
