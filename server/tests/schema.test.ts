import { beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { createTestApp } from "./helpers";

type TestApp = ReturnType<typeof createTestApp>;
const onHand = (t: TestApp, lotId: string) =>
  (t.db.prepare("SELECT on_hand FROM lot_stock WHERE lot_id = ?").get(lotId) as { on_hand: number } | undefined)?.on_hand;

/** Insert a GIN with one line, as M04 will (Iteration 3). */
function issue(t: TestApp, id: string, lotId: string, productId: string, quantity: number, source = "DISPOSAL") {
  t.db.transaction(() => {
    t.db
      .prepare(
        "INSERT INTO gins (id, number, store_id, source, reason, created_by, created_at) VALUES (?, ?, 'store-montclair', ?, 'test', 'user-tech', '2026-11-28T17:00:00Z')",
      )
      .run(id, id.toUpperCase(), source);
    t.db
      .prepare("INSERT INTO gin_lines (id, gin_id, product_id, lot_id, quantity) VALUES (?, ?, ?, ?, ?)")
      .run(`${id}-1`, id, productId, lotId, quantity);
  })();
}

/** Migration 002: the data model of Design §5, with its invariants enforced by the database. */
describe("schema: calculated stock and immutable documents", () => {
  let t: TestApp;
  beforeEach(() => {
    t = createTestApp({ seed: true });
  });

  it("applies migrations once", () => {
    expect(runMigrations(t.db)).toEqual([]);
    const names = t.db.prepare("SELECT name FROM schema_migrations ORDER BY name").all() as { name: string }[];
    expect(names.map((n) => n.name)).toEqual(["001_initial.sql", "002_document_model.sql", "003_receiving.sql", "004_purchase_order_tax.sql", "005_partial_purchase_invoices.sql", "006_inventory_workflows.sql", "007_reorder_target.sql", "008_inventory_warning_day.sql", "009_customer_accounts.sql", "010_public_search_index.sql"]);
  });

  it("calculates seeded stock only from GRN lines (F7)", () => {
    expect(onHand(t, "lot-amox-1")).toBe(40);
    expect(onHand(t, "lot-lisin-low")).toBe(5);
    expect(onHand(t, "lot-oxy-1")).toBe(25);
    expect(onHand(t, "lot-clifton-amox")).toBe(3);
    const boundaries = t.db.prepare("SELECT COUNT(*) AS n FROM lot_stock WHERE lot_id LIKE 'lot-atorva-%' AND on_hand = 10").get();
    expect(boundaries).toEqual({ n: 8 });
  });

  it("T13 C3 arithmetic: GRN lines 10 minus GIN lines 3 gives 7", () => {
    const lot = "lot-atorva-30";
    issue(t, "gin-a", lot, "prod-atorva-gen", 1);
    issue(t, "gin-b", lot, "prod-atorva-gen", 2, "SUPPLIER_RETURN");
    expect(onHand(t, lot)).toBe(7);
  });

  it("never lets calculated stock go negative (Design §5.3)", () => {
    expect(() => issue(t, "gin-too-many", "lot-lisin-low", "prod-lisin", 6)).toThrow(/INSUFFICIENT_STOCK/);
    expect(onHand(t, "lot-lisin-low")).toBe(5); // the whole transaction rolled back
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM gins WHERE id = 'gin-too-many'").get()).toEqual({ n: 0 });
    issue(t, "gin-all", "lot-lisin-low", "prod-lisin", 5);
    expect(onHand(t, "lot-lisin-low")).toBe(0);
  });

  it("keeps GRNs, GINs and their lines immutable (Design §4.1)", () => {
    issue(t, "gin-x", "lot-amox-1", "prod-amox", 1);
    for (const sql of [
      "UPDATE grns SET number = 'X' WHERE id = 'grn-seed-montclair-acme'",
      "DELETE FROM grns WHERE id = 'grn-seed-montclair-acme'",
      "UPDATE grn_lines SET quantity = 99 WHERE grn_id = 'grn-seed-montclair-acme'",
      "DELETE FROM grn_lines WHERE grn_id = 'grn-seed-montclair-acme'",
      "UPDATE gins SET reason = 'x' WHERE id = 'gin-x'",
      "DELETE FROM gin_lines WHERE gin_id = 'gin-x'",
    ]) {
      expect(() => t.db.prepare(sql).run(), sql).toThrow(/immutable/);
    }
  });

  it("requires a document line to match its lot's product, pharmacy and expiration date", () => {
    expect(() => issue(t, "gin-wrong-product", "lot-amox-1", "prod-oxy", 1)).toThrow(/does not match its lot/);
    expect(() =>
      t.db
        .prepare(
          "INSERT INTO grn_lines (id, grn_id, product_id, lot_id, expiration_date, quantity) VALUES ('bad', 'grn-seed-montclair-north', 'prod-amox', 'lot-amox-1', '2099-01-01', 1)",
        )
        .run(),
    ).toThrow(/does not match its lot/);
  });

  it("ties each document to its source (Design §5.3)", () => {
    const gin = (id: string, source: string, invoice: string | null, reason: string | null) => () =>
      t.db
        .prepare(
          "INSERT INTO gins (id, number, store_id, source, sales_invoice_id, reason, created_by, created_at) VALUES (?, ?, 'store-montclair', ?, ?, ?, 'u', 't')",
        )
        .run(id, id, source, invoice, reason);
    expect(gin("g1", "SALE", null, null)).toThrow(/CHECK/); // a sale GIN needs its sales invoice
    expect(gin("g2", "DISPOSAL", null, "  ")).toThrow(/CHECK/); // a non-sale GIN needs a reason
    expect(gin("g3", "CORRECTION", null, "count")).toThrow(/CHECK/); // a correction needs its request

    const grn = () =>
      t.db
        .prepare(
          "INSERT INTO grns (id, number, store_id, source, created_by, created_at) VALUES ('r1', 'R1', 'store-montclair', 'DELIVERY', 'u', 't')",
        )
        .run();
    expect(grn).toThrow(/CHECK/); // a delivery GRN needs its order, invoice and delivery check
  });

  it("rejects self-approval and equal counts on adjustment requests (Design M05, UC-06)", () => {
    const insert = (id: string, counted: number, reviewedBy: string | null) => () =>
      t.db
        .prepare(
          `INSERT INTO adjustment_requests
             (id, store_id, lot_id, calculated_quantity, counted_quantity, reason_code, explanation, requested_by, requested_at, reviewed_by)
           VALUES (?, 'store-montclair', 'lot-amox-1', 40, ?, 'DAMAGED', 'two damaged', 'user-manager', 't', ?)`,
        )
        .run(id, counted, reviewedBy);
    expect(insert("a1", 40, null)).toThrow(/CHECK/);
    expect(insert("a2", 38, "user-manager")).toThrow(/CHECK/);
    expect(insert("a3", 38, null)).not.toThrow();
  });

  it("rejects a duplicate supplier invoice number and inconsistent totals", () => {
    const invoice = (id: string, number: string, subtotal: number, total: number) => () =>
      t.db
        .prepare(
          "INSERT INTO purchase_invoices (id, number, supplier_id, purchase_order_id, invoice_date, subtotal_cents, tax_cents, total_cents, created_by) VALUES (?, ?, 'sup-acme', 'po-seed-montclair-acme', '2026-11-28', ?, 0, ?, 'u')",
        )
        .run(id, number, subtotal, total);
    expect(invoice("x1", "PI-SEED-1", 100, 100)).toThrow(/UNIQUE/);
    expect(invoice("x2", "PI-NEW", 100, 90)).toThrow(/CHECK/);
  });

  it("keeps catalog and other constraints: leading-zero NDC, unique NDC, horizons, daily alerts, POS event IDs", () => {
    expect((t.db.prepare("SELECT ndc FROM products WHERE id = 'prod-amox'").get() as { ndc: string }).ndc).toBe("09999-0201-50");
    expect(() =>
      t.db
        .prepare("INSERT INTO products (id, ndc, generic_name, strength, dosage_form, category) VALUES ('d', '09999-0201-50', 'X', '1 mg', 'Tablet', 'O')")
        .run(),
    ).toThrow(/UNIQUE/);
    expect(() =>
      t.db
        .prepare("INSERT INTO forecasts (id, store_product_id, horizon_days, predicted_units, model_version) VALUES ('f', 'sp-montclair-amox', 14, 1, 'b')")
        .run(),
    ).toThrow(/CHECK/);
    const alert = t.db.prepare(
      "INSERT INTO alerts (id, store_id, alert_type, resource_id, message, alert_date) VALUES (?, 'store-montclair', 'EXPIRED', 'lot-atorva-m1', 'Expired', '2026-11-28')",
    );
    alert.run("al-1");
    expect(() => alert.run("al-2")).toThrow(/UNIQUE/);
    const sale = t.db.prepare(
      "INSERT INTO sales_events (id, external_event_id, store_id, sold_at, status, result_json, received_at) VALUES (?, 'EVT-100', 'store-montclair', 't', 'ACCEPTED', '{}', 't')",
    );
    sale.run("se-1");
    expect(() => sale.run("se-2")).toThrow(/UNIQUE/);
  });

  it("keeps the audit trail append-only", () => {
    t.db
      .prepare("INSERT INTO audit_events (id, actor_type, actor_id, action, entity_type, entity_id) VALUES ('ae', 'USER', 'u', 'T', 'lot', 'l')")
      .run();
    expect(() => t.db.prepare("DELETE FROM audit_events WHERE id = 'ae'").run()).toThrow(/append-only/);
  });

  it("allows one role assignment per account (Design §4.1)", () => {
    expect(() =>
      t.db.prepare("INSERT INTO role_assignments (id, user_id, store_id, role) VALUES ('x', 'user-tech', 'store-clifton', 'TECHNICIAN')").run(),
    ).toThrow(/UNIQUE/);
  });
});
