import type { Express } from "express";
import request from "supertest";
import { createApp } from "../src/app";
import { createStubAdapters, DEV_SIGN_IN_CODE, type StubMail } from "../src/adapters/stubs";
import { fixedClock } from "../src/core/clock";
import { hashPassword } from "../src/core/crypto";
import { createContext } from "../src/context";
import { openDatabase, type Db } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";
import { SEED_PASSWORD, seedDemoData } from "../src/db/seed";

export const TEST_NOW = "2026-11-28T17:00:00.000Z"; // noon in America/New_York (Test Plan T06 control)

/** Fresh in-memory database and app per test: each test starts from a known state. */
export function createTestApp(options: { seed?: boolean; testPlanFixtures?: boolean } = {}) {
  const clock = fixedClock(TEST_NOW);
  const db = openDatabase(":memory:");
  runMigrations(db);
  if (options.seed) seedDemoData(db, clock);
  if (options.testPlanFixtures) seedTestPlanFixtures(db);
  const adapters = createStubAdapters();
  const ctx = createContext({ db, clock, adapters });
  return { app: createApp(ctx), ctx, db, clock, adapters, mail: adapters.mail as StubMail };
}

/**
 * Test Plan v1.0 fixtures (T01, T12): pharmacies PH-A and PH-B; Technician tech.a
 * with password Tech!234 at PH-A; Pharmacist / Managers manager.a and manager.b.
 * Inserted directly, so the 12-character policy for admin-created accounts doesn't apply.
 */
export const T01 = { username: "tech.a", password: "Tech!234", wrongPassword: "Manager!234" } as const;

export function seedTestPlanFixtures(db: Db): void {
  const store = db.prepare("INSERT INTO stores (id, name, address, postal_code, timezone) VALUES (?, ?, ?, ?, 'America/New_York')");
  store.run("PH-A", "Pharmacy A", "10 A Street", "10001");
  store.run("PH-B", "Pharmacy B", "20 B Street", "10002");
  const user = db.prepare(
    "INSERT INTO users (id, username, email, display_name, password_hash) VALUES (?, ?, ?, ?, ?)",
  );
  const role = db.prepare("INSERT INTO role_assignments (id, user_id, store_id, role) VALUES (?, ?, ?, ?)");
  for (const [id, username, password, storeId, r] of [
    ["u-tech-a", "tech.a", T01.password, "PH-A", "TECHNICIAN"],
    ["u-manager-a", "manager.a", "Manager!234", "PH-A", "PHARMACIST_MANAGER"],
    ["u-manager-b", "manager.b", "Manager!234", "PH-B", "PHARMACIST_MANAGER"],
  ] as const) {
    user.run(id, username, `${username}@example.test`, username, hashPassword(password));
    role.run(`ra-${id}`, id, storeId, r);
  }
}

/** Both sign-in steps (UC-02). Returns the bearer token. */
export async function signIn(app: Express, username: string, password = SEED_PASSWORD): Promise<string> {
  const login = await request(app).post("/api/v1/auth/login").send({ username, password });
  if (login.status !== 200) throw new Error(`login failed for ${username}: ${login.status} ${JSON.stringify(login.body)}`);
  const verify = await request(app)
    .post("/api/v1/auth/verify")
    .send({ challengeId: login.body.data.challengeId, code: DEV_SIGN_IN_CODE });
  if (verify.status !== 200) throw new Error(`verify failed for ${username}: ${verify.status} ${JSON.stringify(verify.body)}`);
  return verify.body.data.token as string;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
