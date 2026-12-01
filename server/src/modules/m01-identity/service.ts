/**
 * M01 Identity and Authorization (F1; UC-02, UC-03; Test Plan T01, D18)
 * Subparts: CredentialValidator, SessionService, RolePolicy (./rbac.ts), access gate (./access-gate.ts)
 *
 * Sign-in (UC-02), in two steps:
 *   1. beginSignIn(username, password): checks the pair, emails a 6-digit code and
 *      returns a challenge ID. A wrong pair gets 401 and no code is sent (T01 C2).
 *   2. verifyCode(challengeId, code): checks the code and creates a session scoped
 *      to the account's pharmacy (T01 C1). A wrong or expired code gets 401 and no
 *      session (T01 C3).
 * Failure messages name the step to retry, never whether another account exists.
 *
 * Defaults chosen in Iteration 2 (open questions in TODO.md):
 * - a sign-in code lives SIGN_IN_CODE_TTL_MS; starting a new sign-in cancels older codes;
 * - wrong passwords and wrong codes both count toward MAX_FAILED_SIGN_INS. At the
 *   limit the account locks until a System Administrator unlocks it;
 * - each staff account has exactly one role and one pharmacy (Design §4.1, UC-03).
 */
import { timingSafeEqual } from "node:crypto";
import type {
  ActorView,
  Role,
  SessionView,
  SignInChallengeView,
  StaffUserStatus,
  StaffUserView,
  StoreView,
} from "@pharma/shared";
import type { AuditPort } from "../../core/audit-port";
import { hashPassword, newToken, sha256, verifyPassword } from "../../core/crypto";
import { errors } from "../../core/errors";
import { newId } from "../../core/ids";
import { serviceContext, userContext, type RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import { isUniqueViolation } from "../../db/connection";
import { isPermitted } from "./rbac";

export const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // one 8-hour shift
export const SIGN_IN_CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_FAILED_SIGN_INS = 5;

/** Lowercase letters, digits, dot, underscore and hyphen; 3–32 characters (e.g. "tech.a"). */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;

const CREDENTIALS_REJECTED = "Username or password is incorrect";
const CODE_REJECTED = "The one-time code is incorrect or has expired. Enter the code again, or sign in again for a new code.";

export interface CreateStaffUserInput {
  username: string;
  email: string;
  displayName: string;
  password: string;
  role: Role;
  /** Required for Technicians and Pharmacist / Managers; null for System Administrators. */
  pharmacyId: string | null;
}

interface UserRow {
  id: string;
  username: string;
  email: string;
  display_name: string;
  password_hash: string;
  status: StaffUserStatus;
  failed_login_count: number;
  created_at: string;
}

interface Assignment {
  role: Role;
  pharmacyId: string | null;
}

let timingHash: string | undefined;
/** A real scrypt hash to verify against when the username is unknown (equalizes response time). */
function timingEqualizerHash(): string {
  timingHash ??= hashPassword("redhawk-timing-equalizer");
  return timingHash;
}

function codeHash(challengeId: string, code: string): string {
  return sha256(`${challengeId}:${code}`);
}

/** "taylor@redhawk.test" -> "t***@redhawk.test" */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

export class IdentityService {
  constructor(
    private readonly infra: Infra,
    private readonly audit: AuditPort,
  ) {}

  // ---- Sign-in (UC-02) -------------------------------------------------------

  /** Design M01: beginSignIn(username, password) -> Challenge. */
  async beginSignIn(input: { username: string; password: string }, correlationId: string): Promise<SignInChallengeView> {
    const { db, clock, adapters } = this.infra;
    const auth = serviceContext("AUTH", correlationId);
    const user = this.findUserByUsername(input.username);
    const passwordOk = verifyPassword(input.password, user?.password_hash ?? timingEqualizerHash());

    if (!user) {
      this.auditAttempt(auth, "LOGIN_FAILED", "unknown", { reason: "UNKNOWN_USERNAME" });
      throw errors.unauthenticated(CREDENTIALS_REJECTED);
    }
    if (user.status !== "ACTIVE") {
      this.auditAttempt(auth, "LOGIN_FAILED", user.id, { reason: `ACCOUNT_${user.status}` });
      throw errors.unauthenticated(CREDENTIALS_REJECTED);
    }
    if (!passwordOk) {
      this.recordFailedAttempt(auth, user, "INVALID_PASSWORD");
      throw errors.unauthenticated(CREDENTIALS_REJECTED);
    }
    if (!this.findAssignment(user.id)) {
      this.auditAttempt(auth, "LOGIN_FAILED", user.id, { reason: "NO_ROLE" });
      throw errors.forbidden("Your account has no role assigned. Contact your System Administrator.");
    }

    const challengeId = newId();
    const code = adapters.oneTimeCodes.generate();
    const now = clock.now();
    const expiresAt = new Date(now.getTime() + SIGN_IN_CODE_TTL_MS).toISOString();
    db.transaction(() => {
      // Only the newest code works.
      db.prepare("UPDATE sign_in_challenges SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL").run(
        now.toISOString(),
        user.id,
      );
      db.prepare(
        "INSERT INTO sign_in_challenges (id, user_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      ).run(challengeId, user.id, codeHash(challengeId, code), now.toISOString(), expiresAt);
    })();

    try {
      await adapters.mail.send({
        to: user.email,
        subject: "Your RedHawk Pharmacy sign-in code",
        text:
          `Your sign-in code is ${code}. It expires in ${SIGN_IN_CODE_TTL_MS / 60_000} minutes.\n` +
          "If you did not try to sign in, contact your System Administrator.",
      });
    } catch {
      // No usable code was delivered, so the challenge must not stay open.
      db.prepare("UPDATE sign_in_challenges SET consumed_at = ? WHERE id = ?").run(clock.now().toISOString(), challengeId);
      this.auditAttempt(auth, "SIGN_IN_CODE_NOT_SENT", user.id, { challengeId });
      throw errors.dependencyUnavailable("Email delivery");
    }

    this.auditAttempt(auth, "SIGN_IN_CODE_SENT", user.id, { challengeId, expiresAt });
    return { challengeId, expiresAt, sentTo: maskEmail(user.email) };
  }

  /** Design M01: verifyCode(challengeId, otp) -> Session. */
  verifyCode(input: { challengeId: string; code: string }, correlationId: string): SessionView {
    const { db, clock } = this.infra;
    const auth = serviceContext("AUTH", correlationId);
    const now = clock.now();
    const challenge = db
      .prepare("SELECT id, user_id, code_hash, expires_at, consumed_at FROM sign_in_challenges WHERE id = ?")
      .get(input.challengeId) as
      | { id: string; user_id: string; code_hash: string; expires_at: string; consumed_at: string | null }
      | undefined;

    if (!challenge || challenge.consumed_at !== null || now.toISOString() >= challenge.expires_at) {
      this.auditAttempt(auth, "LOGIN_FAILED", challenge?.user_id ?? "unknown", { reason: "CODE_EXPIRED_OR_USED" });
      throw errors.unauthenticated(CODE_REJECTED);
    }
    const user = this.getUserRow(challenge.user_id);
    if (user.status !== "ACTIVE") {
      this.auditAttempt(auth, "LOGIN_FAILED", user.id, { reason: `ACCOUNT_${user.status}` });
      throw errors.unauthenticated(CODE_REJECTED);
    }

    const codeOk = timingSafeEqual(
      Buffer.from(codeHash(challenge.id, input.code)),
      Buffer.from(challenge.code_hash),
    );
    if (!codeOk) {
      db.prepare("UPDATE sign_in_challenges SET attempts = attempts + 1 WHERE id = ?").run(challenge.id);
      this.recordFailedAttempt(auth, user, "INVALID_CODE");
      throw errors.unauthenticated(CODE_REJECTED);
    }

    const assignment = this.findAssignment(user.id);
    if (!assignment) throw errors.forbidden("Your account has no role assigned. Contact your System Administrator.");

    const token = newToken();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
    const context = userContext({ userId: user.id, role: assignment.role, pharmacyId: assignment.pharmacyId, correlationId });
    db.transaction(() => {
      db.prepare("UPDATE sign_in_challenges SET consumed_at = ? WHERE id = ?").run(now.toISOString(), challenge.id);
      db.prepare(
        "INSERT INTO sessions (id, user_id, store_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(newId(), user.id, assignment.pharmacyId, sha256(token), now.toISOString(), expiresAt);
      db.prepare("UPDATE users SET failed_login_count = 0 WHERE id = ?").run(user.id);
      this.audit.record({ context, storeId: null, action: "LOGIN_SUCCEEDED", entityType: "user", entityId: user.id });
    })();

    return { token, expiresAt, actor: this.toActorView(user, assignment) };
  }

  /**
   * Design M01: validateSession(token) -> RequestContext. Returns null for an unknown,
   * expired or revoked session; for a user who is no longer ACTIVE; or for a user
   * whose pharmacy changed since sign-in.
   */
  validateSession(token: string, correlationId: string): RequestContext | null {
    const row = this.infra.db
      .prepare(
        `SELECT u.id AS user_id, r.role AS role, r.store_id AS store_id
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN role_assignments r ON r.user_id = u.id
         WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
           AND u.status = 'ACTIVE' AND s.store_id IS r.store_id`,
      )
      .get(sha256(token), this.infra.clock.now().toISOString()) as
      | { user_id: string; role: Role; store_id: string | null }
      | undefined;
    if (!row) return null;
    return userContext({ userId: row.user_id, role: row.role, pharmacyId: row.store_id, correlationId });
  }

  /** Revoke the caller's session token. */
  logout(context: RequestContext, token: string): void {
    const { db, clock } = this.infra;
    db.transaction(() => {
      db.prepare("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL").run(
        clock.now().toISOString(),
        sha256(token),
        context.actorId,
      );
      this.audit.record({ context, storeId: null, action: "LOGOUT", entityType: "user", entityId: context.actorId });
    })();
  }

  me(context: RequestContext): StaffUserView {
    if (context.actorType !== "USER") throw errors.forbidden("Only staff users have a profile");
    return this.getStaffUser(context.actorId);
  }

  /** The caller's pharmacy, or every active pharmacy for a System Administrator. */
  listStores(context: RequestContext): StoreView[] {
    const all = isPermitted(context, "MANAGE_STORES");
    const rows = this.infra.db
      .prepare("SELECT id, name, address, postal_code, timezone FROM stores WHERE active = 1 ORDER BY name")
      .all() as { id: string; name: string; address: string; postal_code: string; timezone: string }[];
    return rows
      .filter((s) => all || s.id === context.pharmacyId)
      .map((s) => ({ id: s.id, name: s.name, address: s.address, postalCode: s.postal_code, timezone: s.timezone }));
  }

  // ---- Staff accounts (UC-03) --------------------------------------------------

  /**
   * Create a staff account with one role assignment. The account, assignment and
   * audit event commit in one transaction. A failed check creates no account.
   */
  createStaffUser(context: RequestContext, input: CreateStaffUserInput): StaffUserView {
    this.requireAdmin(context);
    const { db, clock } = this.infra;
    const username = input.username.trim().toLowerCase();
    const email = input.email.trim().toLowerCase();

    if (!USERNAME_PATTERN.test(username)) {
      throw errors.validation("Username must be 3–32 characters: lowercase letters, digits, '.', '_' or '-'");
    }
    if (input.role === "SYSTEM_ADMIN" && input.pharmacyId !== null) {
      throw errors.validation("A System Administrator is not assigned to a pharmacy; pharmacyId must be null");
    }
    if (input.role !== "SYSTEM_ADMIN") {
      if (input.pharmacyId === null) throw errors.validation(`A ${input.role} must be assigned to a pharmacy`);
      if (!db.prepare("SELECT 1 FROM stores WHERE id = ? AND active = 1").get(input.pharmacyId)) {
        throw errors.validation(`Unknown or inactive pharmacy "${input.pharmacyId}"`);
      }
    }
    if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) {
      throw errors.conflict("Username is already in use");
    }
    if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
      throw errors.conflict("Email address is already in use");
    }

    const userId = newId();
    try {
      db.transaction(() => {
        db.prepare(
          `INSERT INTO users (id, username, email, display_name, password_hash, mfa_enabled, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`,
        ).run(userId, username, email, input.displayName.trim(), hashPassword(input.password), clock.now().toISOString());
        db.prepare("INSERT INTO role_assignments (id, user_id, store_id, role) VALUES (?, ?, ?, ?)").run(
          newId(),
          userId,
          input.pharmacyId,
          input.role,
        );
        this.audit.record({
          context,
          storeId: null,
          action: "USER_CREATED",
          entityType: "user",
          entityId: userId,
          after: { username, email, displayName: input.displayName.trim(), role: input.role, pharmacyId: input.pharmacyId },
        });
      })();
    } catch (err) {
      if (isUniqueViolation(err)) throw errors.conflict("Username or email address is already in use");
      throw err;
    }
    return this.getStaffUser(userId);
  }

  listStaffUsers(context: RequestContext): StaffUserView[] {
    this.requireAdmin(context);
    const ids = this.infra.db.prepare("SELECT id FROM users ORDER BY username").all() as { id: string }[];
    return ids.map(({ id }) => this.getStaffUser(id));
  }

  /** Re-activate a LOCKED account and clear its failed-attempt counter. */
  unlockUser(context: RequestContext, userId: string): StaffUserView {
    this.requireAdmin(context);
    const before = this.getStaffUser(userId);
    if (before.status !== "LOCKED") throw errors.conflict("Only a locked account can be unlocked");
    const { db } = this.infra;
    db.transaction(() => {
      db.prepare("UPDATE users SET status = 'ACTIVE', failed_login_count = 0 WHERE id = ?").run(userId);
      this.audit.record({
        context,
        storeId: null,
        action: "USER_UNLOCKED",
        entityType: "user",
        entityId: userId,
        before: { status: "LOCKED" },
        after: { status: "ACTIVE" },
      });
    })();
    return this.getStaffUser(userId);
  }

  // ---- internals -------------------------------------------------------------

  /** M01's own policy check for admin operations, in addition to the access gate. */
  private requireAdmin(context: RequestContext): void {
    if (!isPermitted(context, "MANAGE_USERS")) throw errors.forbidden();
  }

  private recordFailedAttempt(auth: RequestContext, user: UserRow, reason: string): void {
    const { db, clock } = this.infra;
    const attempts = user.failed_login_count + 1;
    const lock = attempts >= MAX_FAILED_SIGN_INS;
    db.transaction(() => {
      db.prepare("UPDATE users SET failed_login_count = ?, status = ? WHERE id = ?").run(
        attempts,
        lock ? "LOCKED" : user.status,
        user.id,
      );
      if (lock) {
        // A locked account's pending codes stop working too.
        db.prepare("UPDATE sign_in_challenges SET consumed_at = ? WHERE user_id = ? AND consumed_at IS NULL").run(
          clock.now().toISOString(),
          user.id,
        );
      }
      this.auditAttempt(auth, "LOGIN_FAILED", user.id, { reason, failedAttempts: attempts });
      if (lock) this.auditAttempt(auth, "ACCOUNT_LOCKED", user.id, { failedAttempts: attempts });
    })();
  }

  private auditAttempt(auth: RequestContext, action: string, userId: string, after: Record<string, unknown>): void {
    this.audit.record({ context: auth, storeId: null, action, entityType: "user", entityId: userId, after });
  }

  private findUserByUsername(username: string): UserRow | undefined {
    return this.infra.db.prepare("SELECT * FROM users WHERE username = ?").get(username.trim().toLowerCase()) as
      | UserRow
      | undefined;
  }

  private getUserRow(userId: string): UserRow {
    const row = this.infra.db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as UserRow | undefined;
    if (!row) throw errors.notFound("User");
    return row;
  }

  private findAssignment(userId: string): Assignment | null {
    const row = this.infra.db.prepare("SELECT role, store_id FROM role_assignments WHERE user_id = ?").get(userId) as
      | { role: Role; store_id: string | null }
      | undefined;
    return row ? { role: row.role, pharmacyId: row.store_id } : null;
  }

  private getStaffUser(userId: string): StaffUserView {
    const user = this.getUserRow(userId);
    const assignment = this.findAssignment(userId);
    if (!assignment) throw errors.notFound("Role assignment");
    return { ...this.toActorView(user, assignment), status: user.status, createdAt: user.created_at };
  }

  private toActorView(user: UserRow, assignment: Assignment): ActorView {
    return {
      userId: user.id,
      username: user.username,
      email: user.email,
      displayName: user.display_name,
      role: assignment.role,
      pharmacyId: assignment.pharmacyId,
    };
  }
}
