import { hashPassword, newToken, sha256, verifyPassword } from "../../core/crypto";
import { errors } from "../../core/errors";
import { newId } from "../../core/ids";
import type { Infra } from "../../context";
import type { PublicCatalogService } from "../m10-public-catalog/service";

export interface SubscriptionView {
  id: string;
  storeProductId: string;
  status: "ACTIVE" | "NOTIFIED" | "UNSUBSCRIBED";
  product: string;
  pharmacy: string;
}

interface NoticeOption {
  storeProductId: string;
  storeId: string;
  productId: string;
  pharmacy: string;
  product: string;
}

const LISTINGS = `
  SELECT sp.id AS storeProductId, sp.store_id AS storeId, p.id AS productId,
    s.name AS pharmacy, COALESCE(p.brand_name, p.generic_name) AS product
  FROM store_products sp JOIN products p ON p.id = sp.product_id JOIN stores s ON s.id = sp.store_id
  WHERE sp.active = 1 AND p.active = 1 AND s.active = 1 AND p.schedule_class <> 'II'
`;
const SUBSCRIPTIONS = `
  SELECT n.id, n.store_product_id AS storeProductId, n.status, s.name AS pharmacy,
    COALESCE(p.brand_name, p.generic_name) AS product
  FROM subscriptions n JOIN store_products sp ON sp.id = n.store_product_id
  JOIN products p ON p.id = sp.product_id JOIN stores s ON s.id = sp.store_id
  WHERE n.customer_id = ?
`;

export class CustomerService {
  constructor(private readonly infra: Infra, private readonly catalog: PublicCatalogService) {}

  async registerCustomer(input: { email: string; password: string }): Promise<{ customerId: string }> {
    const { db, clock, adapters } = this.infra;
    const email = input.email.toLowerCase();
    const token = adapters.customerVerificationCode?.() ?? newToken();
    const hash = sha256(token);
    const now = clock.now();
    const { id, created } = db.transaction(() => {
      const existing = db.prepare("SELECT id, verified_at, status, password_hash FROM customers WHERE email = ?")
        .get(email) as { id: string; verified_at: string | null; status: string; password_hash: string } | undefined;
      if (existing && (existing.verified_at || existing.status !== "ACTIVE" || !verifyPassword(input.password, existing.password_hash))) {
        throw errors.conflict("An account already uses this email");
      }
      const id = existing?.id ?? newId();
      if (!existing) {
        db.prepare("INSERT INTO customers (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)")
          .run(id, email, hashPassword(input.password), now.toISOString());
      }
      db.prepare(`
        INSERT INTO customer_verifications (customer_id, token_hash, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(customer_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at
      `).run(id, hash, new Date(now.getTime() + 30 * 60_000).toISOString());
      return { id, created: !existing };
    }).immediate();
    try {
      await adapters.mail.send({ to: email, subject: "Verify your RedHawk Pharmacy email", text: `Verification code: ${token}` });
    } catch {
      db.transaction(() => {
        const removed = db.prepare("DELETE FROM customer_verifications WHERE customer_id = ? AND token_hash = ?").run(id, hash);
        if (created && removed.changes) db.prepare("DELETE FROM customers WHERE id = ? AND verified_at IS NULL").run(id);
      }).immediate();
      throw errors.dependencyUnavailable("Verification email");
    }
    return { customerId: id };
  }

  verify(email: string, code: string): { verified: true } {
    const { db, clock, adapters } = this.infra;
    // Fixed six-digit codes become invalid when the app switches out of demo mode.
    if (!adapters.customerVerificationCode && /^\d{6}$/.test(code)) {
      throw errors.validation("The verification code is invalid or expired");
    }
    const now = clock.now().toISOString();
    return db.transaction(() => {
      const row = db.prepare(`
        SELECT v.customer_id AS id FROM customer_verifications v JOIN customers c ON c.id = v.customer_id
        WHERE c.email = ? AND c.status = 'ACTIVE' AND v.token_hash = ? AND v.expires_at > ?
      `).get(email, sha256(code), now) as { id: string } | undefined;
      if (!row) throw errors.validation("The verification code is invalid or expired");
      db.prepare("UPDATE customers SET verified_at = ? WHERE id = ?").run(now, row.id);
      db.prepare("DELETE FROM customer_verifications WHERE customer_id = ?").run(row.id);
      return { verified: true as const };
    }).immediate();
  }

  signIn(email: string, password: string): { token: string } {
    const { db, clock } = this.infra;
    const row = db.prepare("SELECT id, password_hash, verified_at FROM customers WHERE email = ? AND status = 'ACTIVE'")
      .get(email) as { id: string; password_hash: string; verified_at: string | null } | undefined;
    if (!row || !verifyPassword(password, row.password_hash)) throw errors.unauthenticated("Email or password is incorrect");
    if (!row.verified_at) throw errors.forbidden("Verify your email before signing in");
    const token = newToken();
    const now = clock.now();
    db.prepare("DELETE FROM customer_sessions WHERE expires_at <= ?").run(now.toISOString());
    db.prepare("INSERT INTO customer_sessions VALUES (?, ?, ?)")
      .run(sha256(token), row.id, new Date(now.getTime() + 8 * 60 * 60_000).toISOString());
    return { token };
  }

  session(token: string): { id: string; email: string } {
    const { db, clock } = this.infra;
    const row = db.prepare(`
      SELECT c.id, c.email FROM customer_sessions s JOIN customers c ON c.id = s.customer_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND c.verified_at IS NOT NULL AND c.status = 'ACTIVE'
    `).get(sha256(token), clock.now().toISOString()) as { id: string; email: string } | undefined;
    if (!row) throw errors.unauthenticated("Customer sign-in required");
    return row;
  }

  signOut(token: string): void {
    this.infra.db.prepare("DELETE FROM customer_sessions WHERE token_hash = ?").run(sha256(token));
  }

  options(productId: string): NoticeOption[] {
    const { db } = this.infra;
    const stocked = new Set(this.catalog.storesWithStock(productId).map(row => row.storeId));
    const listings = db.prepare(LISTINGS + " AND p.id = ? ORDER BY s.name, s.id").all(productId) as NoticeOption[];
    return listings.filter(row => !stocked.has(row.storeId));
  }

  list(customerId: string): SubscriptionView[] {
    return this.infra.db.prepare(SUBSCRIPTIONS + " ORDER BY n.created_at DESC, n.id").all(customerId) as SubscriptionView[];
  }

  subscribe(customerId: string, storeProductId: string): SubscriptionView {
    const { db, clock } = this.infra;
    return db.transaction(() => {
      if (!db.prepare("SELECT id FROM customers WHERE id = ? AND verified_at IS NOT NULL AND status = 'ACTIVE'").get(customerId)) {
        throw errors.forbidden("Verify your email before requesting a notice");
      }
      const previous = this.list(customerId).find(row => row.storeProductId === storeProductId);
      if (previous?.status === "ACTIVE") throw errors.conflict("A notice is already active for this medication and pharmacy");
      const listing = db.prepare(LISTINGS + " AND sp.id = ?").get(storeProductId) as NoticeOption | undefined;
      if (!listing) throw errors.notFound("Medication at this pharmacy");
      if (this.catalog.storesWithStock(listing.productId).some(row => row.storeId === listing.storeId)) {
        throw errors.conflict("This medication is already in stock at this pharmacy");
      }
      const id = previous?.id ?? newId();
      db.prepare(`
        INSERT INTO subscriptions (id, customer_id, store_product_id, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(customer_id, store_product_id) DO UPDATE SET
          status = 'ACTIVE', created_at = excluded.created_at, notified_at = NULL, sending_at = NULL
      `).run(id, customerId, storeProductId, clock.now().toISOString());
      return { id, storeProductId, status: "ACTIVE" as const, product: listing.product, pharmacy: listing.pharmacy };
    }).immediate();
  }

  unsubscribe(customerId: string, subscriptionId: string): SubscriptionView {
    const { db } = this.infra;
    const existing = this.list(customerId).find(row => row.id === subscriptionId);
    if (!existing) throw errors.notFound("Subscription");
    db.prepare("UPDATE subscriptions SET status = 'UNSUBSCRIBED' WHERE id = ? AND status = 'ACTIVE'").run(subscriptionId);
    return { ...existing, status: existing.status === "ACTIVE" ? "UNSUBSCRIBED" : existing.status };
  }

  async sendBackInStock(): Promise<{ sent: number; failed: number }> {
    const { db, clock, adapters } = this.infra;
    const pending = db.prepare(`
      SELECT n.id, c.email, sp.store_id AS storeId, p.id AS productId, s.name AS pharmacy,
        COALESCE(p.brand_name, p.generic_name) AS product
      FROM subscriptions n JOIN customers c ON c.id = n.customer_id
      JOIN store_products sp ON sp.id = n.store_product_id
      JOIN products p ON p.id = sp.product_id JOIN stores s ON s.id = sp.store_id
      WHERE n.status = 'ACTIVE' AND c.status = 'ACTIVE' AND c.verified_at IS NOT NULL
    `).all() as { id: string; email: string; storeId: string; productId: string; pharmacy: string; product: string }[];
    let sent = 0;
    let failed = 0;
    for (const row of pending) {
      if (!this.catalog.storesWithStock(row.productId).some(item => item.storeId === row.storeId)) continue;
      const now = clock.now();
      const claim = now.toISOString();
      const stale = new Date(now.getTime() - 10 * 60_000).toISOString();
      const acquired = db.prepare(`
        UPDATE subscriptions SET sending_at = ?
        WHERE id = ? AND status = 'ACTIVE' AND (sending_at IS NULL OR sending_at < ?)
      `).run(claim, row.id, stale);
      if (!acquired.changes) continue;
      try {
        await adapters.mail.send({ to: row.email, subject: "RedHawk Pharmacy stock notice", text: `${row.product} is back in stock at ${row.pharmacy}.` });
      } catch {
        db.prepare("UPDATE subscriptions SET sending_at = NULL WHERE id = ? AND sending_at = ?").run(row.id, claim);
        failed++;
        continue;
      }
      db.prepare(`
        UPDATE subscriptions SET status = 'NOTIFIED', notified_at = ?, sending_at = NULL
        WHERE id = ? AND status = 'ACTIVE' AND sending_at = ?
      `).run(clock.now().toISOString(), row.id, claim);
      sent++;
    }
    return { sent, failed };
  }
}
