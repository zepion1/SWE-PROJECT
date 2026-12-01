import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { DEV_SIGN_IN_CODE } from "../src/adapters/stubs";
import { SEED_PASSWORD } from "../src/db/seed";
import { MAX_FAILED_SIGN_INS, SESSION_TTL_MS, SIGN_IN_CODE_TTL_MS } from "../src/modules/m01-identity/service";
import { bearer, createTestApp, signIn, T01, TEST_NOW } from "./helpers";

type TestApp = ReturnType<typeof createTestApp>;

const login = (t: TestApp, username: string, password: string) =>
  request(t.app).post("/api/v1/auth/login").send({ username, password });
const verify = (t: TestApp, challengeId: string, code: string) =>
  request(t.app).post("/api/v1/auth/verify").send({ challengeId, code });
const at = (ms: number) => new Date(Date.parse(TEST_NOW) + ms).toISOString();
const count = (t: TestApp, sql: string, ...args: unknown[]) => (t.db.prepare(sql).get(...args) as { n: number }).n;

/** Test Plan v1.0, T01: M01 Identity and Authorization (credential pair, OTP, role, pharmacy scope). */
describe("T01 M01 Identity and Authorization", () => {
  let t: TestApp;
  beforeEach(() => {
    t = createTestApp({ testPlanFixtures: true });
  });

  it("T01 C1: tech.a / Tech!234, then the emailed code 123456, creates a Technician session scoped to PH-A", async () => {
    const step1 = await login(t, T01.username, T01.password);
    expect(step1.status).toBe(200);
    expect(step1.body.data).toMatchObject({ sentTo: "t***@example.test", expiresAt: at(SIGN_IN_CODE_TTL_MS) });
    // The code reached the registered address before the code field was offered (UC-02 step 2).
    expect(t.mail.outbox).toHaveLength(1);
    expect(t.mail.outbox[0]).toMatchObject({ to: "tech.a@example.test" });
    expect(t.mail.outbox[0]!.text).toContain(DEV_SIGN_IN_CODE);

    const step2 = await verify(t, step1.body.data.challengeId, DEV_SIGN_IN_CODE);
    expect(step2.status).toBe(200);
    expect(step2.body.data.actor).toMatchObject({ username: "tech.a", role: "TECHNICIAN", pharmacyId: "PH-A" });
    expect(step2.body.data.expiresAt).toBe(at(SESSION_TTL_MS));
  });

  it("T01 C2: tech.a / Manager!234 returns 401 before any code is sent", async () => {
    const res = await login(t, T01.username, T01.wrongPassword);
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: "UNAUTHENTICATED", message: "Username or password is incorrect" });
    expect(res.body.data).toBeUndefined();
    expect(t.mail.outbox).toHaveLength(0);
    expect(count(t, "SELECT COUNT(*) AS n FROM sign_in_challenges")).toBe(0);
  });

  it("T01 C3: valid credentials with code 123455 return 401 and create no session", async () => {
    const step1 = await login(t, T01.username, T01.password);
    const res = await verify(t, step1.body.data.challengeId, "123455");
    expect(res.status).toBe(401);
    expect(res.body.error.message).toMatch(/one-time code is incorrect/);
    expect(count(t, "SELECT COUNT(*) AS n FROM sessions")).toBe(0);
  });

  it("T01 C4: a PH-A session requesting PH-B inventory returns 403 and discloses no PH-B data", async () => {
    const token = await signIn(t.app, T01.username, T01.password);
    const res = await request(t.app).get("/api/v1/stores/PH-B/inventory").set(bearer(token));
    expect(res.status).toBe(403);
    expect(Object.keys(res.body).sort()).toEqual(["error", "requestId"]);
    expect(JSON.stringify(res.body)).not.toContain("PH-B");
  });
});

describe("M01 sign-in rules (UC-02)", () => {
  let t: TestApp;
  beforeEach(() => {
    t = createTestApp({ testPlanFixtures: true });
  });

  it("accepts the code until it expires after 10 minutes", async () => {
    const first = await login(t, T01.username, T01.password);
    t.clock.set(at(SIGN_IN_CODE_TTL_MS - 1000));
    expect((await verify(t, first.body.data.challengeId, DEV_SIGN_IN_CODE)).status).toBe(200);

    t.clock.set(TEST_NOW);
    const second = await login(t, T01.username, T01.password);
    t.clock.set(at(SIGN_IN_CODE_TTL_MS));
    expect((await verify(t, second.body.data.challengeId, DEV_SIGN_IN_CODE)).status).toBe(401);
  });

  it("a code works once, and a new sign-in cancels the previous code", async () => {
    const first = await login(t, T01.username, T01.password);
    const second = await login(t, T01.username, T01.password);
    expect((await verify(t, first.body.data.challengeId, DEV_SIGN_IN_CODE)).status).toBe(401);
    expect((await verify(t, second.body.data.challengeId, DEV_SIGN_IN_CODE)).status).toBe(200);
    expect((await verify(t, second.body.data.challengeId, DEV_SIGN_IN_CODE)).status).toBe(401);
  });

  it("returns 503 and leaves no usable code when the email can't be sent", async () => {
    t.mail.failNext = true;
    const res = await login(t, T01.username, T01.password);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("DEPENDENCY_UNAVAILABLE");
    expect(count(t, "SELECT COUNT(*) AS n FROM sign_in_challenges WHERE consumed_at IS NULL")).toBe(0);
    expect(count(t, "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'SIGN_IN_CODE_NOT_SENT'")).toBe(1);
  });

  it(`locks the account after ${MAX_FAILED_SIGN_INS} failed passwords or codes; an admin unlocks it`, async () => {
    for (let i = 0; i < 3; i++) await login(t, T01.username, "wrong-password");
    const pending = await login(t, T01.username, T01.password);
    await verify(t, pending.body.data.challengeId, "000000");
    const last = await login(t, T01.username, T01.password);
    await verify(t, last.body.data.challengeId, "000001"); // 5th failure

    const row = t.db.prepare("SELECT status FROM users WHERE username = 'tech.a'").get() as { status: string };
    expect(row.status).toBe("LOCKED");
    expect((await login(t, T01.username, T01.password)).status).toBe(401); // same message; nothing revealed
    expect((await verify(t, last.body.data.challengeId, DEV_SIGN_IN_CODE)).status).toBe(401); // pending code cancelled

    t.db
      .prepare("INSERT INTO users (id, username, email, display_name, password_hash) VALUES ('u-admin', 'admin.t', 'admin.t@example.test', 'Admin', (SELECT password_hash FROM users WHERE username = 'manager.a'))")
      .run();
    t.db.prepare("INSERT INTO role_assignments (id, user_id, store_id, role) VALUES ('ra-admin', 'u-admin', NULL, 'SYSTEM_ADMIN')").run();
    const admin = await signIn(t.app, "admin.t", "Manager!234");
    const unlock = await request(t.app).post("/api/v1/admin/users/u-tech-a/unlock").set(bearer(admin));
    expect(unlock.body.data.status).toBe("ACTIVE");
    await expect(signIn(t.app, T01.username, T01.password)).resolves.toEqual(expect.any(String));
  });

  it("gives an unknown username the same 401 as a wrong password, and sends nothing", async () => {
    const unknown = await login(t, "nobody", T01.password);
    const wrong = await login(t, T01.username, "nope");
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
    expect(t.mail.outbox).toHaveLength(0);
  });

  it("stores and audits no code, password or session token in clear text", async () => {
    const token = await signIn(t.app, T01.username, T01.password);
    const challenge = t.db.prepare("SELECT code_hash FROM sign_in_challenges").get() as { code_hash: string };
    expect(challenge.code_hash).not.toContain(DEV_SIGN_IN_CODE);
    const session = t.db.prepare("SELECT token_hash FROM sessions").get() as { token_hash: string };
    expect(session.token_hash).not.toBe(token);
    const audit = JSON.stringify(t.db.prepare("SELECT * FROM audit_events").all());
    expect(audit).not.toContain(DEV_SIGN_IN_CODE);
    expect(audit).not.toContain(T01.password);
    expect(audit).toContain("LOGIN_SUCCEEDED");
  });

  it("rejects missing fields and a malformed code with VALIDATION_ERROR", async () => {
    expect((await request(t.app).post("/api/v1/auth/login").send({ username: "tech.a" })).status).toBe(400);
    expect((await verify(t, "anything", "12345")).status).toBe(400);
  });

  it("denies an account without a role after the password check, without sending a code", async () => {
    t.db.prepare("DELETE FROM role_assignments WHERE user_id = 'u-tech-a'").run();
    const res = await login(t, T01.username, T01.password);
    expect(res.status).toBe(403);
    expect(t.mail.outbox).toHaveLength(0);
  });
});

describe("M01 sessions", () => {
  let t: TestApp;
  beforeEach(() => {
    t = createTestApp({ seed: true });
  });

  it("GET /auth/me returns the signed-in account with its role and pharmacy", async () => {
    const token = await signIn(t.app, "tech");
    const res = await request(t.app).get("/api/v1/auth/me").set(bearer(token));
    expect(res.body.data).toMatchObject({ username: "tech", role: "TECHNICIAN", pharmacyId: "store-montclair" });
  });

  it("expires sessions after 8 hours", async () => {
    const token = await signIn(t.app, "tech");
    t.clock.set(at(SESSION_TTL_MS + 1000));
    expect((await request(t.app).get("/api/v1/auth/me").set(bearer(token))).status).toBe(401);
  });

  it("logout revokes the token", async () => {
    const token = await signIn(t.app, "tech");
    expect((await request(t.app).post("/api/v1/auth/logout").set(bearer(token))).status).toBe(200);
    expect((await request(t.app).get("/api/v1/auth/me").set(bearer(token))).status).toBe(401);
  });

  it("ends the session when the account is locked or moved to another pharmacy", async () => {
    const locked = await signIn(t.app, "tech");
    t.db.prepare("UPDATE users SET status = 'LOCKED' WHERE id = 'user-tech'").run();
    expect((await request(t.app).get("/api/v1/auth/me").set(bearer(locked))).status).toBe(401);

    const moved = await signIn(t.app, "tech.clifton");
    t.db.prepare("UPDATE role_assignments SET store_id = 'store-newark' WHERE user_id = 'user-tech-clifton'").run();
    expect((await request(t.app).get("/api/v1/auth/me").set(bearer(moved))).status).toBe(401);
  });

  it("GET /stores lists only the session's pharmacy; the System Administrator sees all", async () => {
    const ids = async (username: string) => {
      const res = await request(t.app).get("/api/v1/stores").set(bearer(await signIn(t.app, username)));
      return res.body.data.map((s: { id: string }) => s.id);
    };
    expect(await ids("tech.clifton")).toEqual(["store-clifton"]);
    expect(await ids("admin")).toHaveLength(3);
  });
});

describe("UC-03 staff accounts", () => {
  let t: TestApp;
  let admin: string;
  const newTech = {
    username: "Nico.Newtech",
    email: "nico@redhawk.test",
    displayName: "Nico Newtech",
    password: "a-long-temporary-password",
    role: "TECHNICIAN",
    pharmacyId: "store-montclair",
  };
  const create = (body: object, token = admin) => request(t.app).post("/api/v1/admin/users").set(bearer(token)).send(body);

  beforeEach(async () => {
    t = createTestApp({ seed: true });
    admin = await signIn(t.app, "admin");
  });

  it("creates a Technician who can sign in and only use Technician operations", async () => {
    const res = await create(newTech);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ username: "nico.newtech", role: "TECHNICIAN", pharmacyId: "store-montclair", status: "ACTIVE" });

    const audit = t.db.prepare("SELECT actor_id, after_json FROM audit_events WHERE action = 'USER_CREATED'").get() as {
      actor_id: string;
      after_json: string;
    };
    expect(audit.actor_id).toBe("user-admin");
    expect(audit.after_json).not.toMatch(/password/i);

    const tech = await signIn(t.app, "nico.newtech", newTech.password);
    expect((await request(t.app).get("/api/v1/products").set(bearer(tech))).status).toBe(200);
    expect((await request(t.app).post("/api/v1/products").set(bearer(tech)).send({})).status).toBe(403);
    expect((await request(t.app).get("/api/v1/admin/users").set(bearer(tech))).status).toBe(403);
  });

  it.each([
    ["a used username", { username: "manager" }, 409],
    ["a used email", { email: "manager@redhawk.test" }, 409],
    ["an invalid username", { username: "no spaces!" }, 400],
    ["an invalid email", { email: "not-an-email" }, 400],
    ["a Technician without a pharmacy", { pharmacyId: null }, 400],
    ["a System Administrator with a pharmacy", { role: "SYSTEM_ADMIN" }, 400],
    ["an unknown pharmacy", { pharmacyId: "store-nowhere" }, 400],
    ["an unknown role", { role: "OWNER" }, 400],
    ["a short password", { password: "short" }, 400],
  ])("rejects %s and creates no account", async (_label, override, status) => {
    const before = (t.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
    expect((await create({ ...newTech, ...override })).status).toBe(status);
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n).toBe(before);
  });

  it("lets only the System Administrator manage accounts", async () => {
    const manager = await signIn(t.app, "manager");
    expect((await create(newTech, manager)).status).toBe(403);
  });

  it("lists accounts without password hashes", async () => {
    const res = await request(t.app).get("/api/v1/admin/users").set(bearer(admin));
    expect(res.body.data.map((u: { username: string }) => u.username)).toEqual(["admin", "manager", "tech", "tech.clifton"]);
    expect(JSON.stringify(res.body)).not.toMatch(/scrypt|password/i);
  });
});

describe("seeded accounts", () => {
  it("all share the dev password", async () => {
    const t = createTestApp({ seed: true });
    for (const u of ["admin", "manager", "tech", "tech.clifton"]) {
      await expect(signIn(t.app, u, SEED_PASSWORD)).resolves.toEqual(expect.any(String));
    }
  });
});
