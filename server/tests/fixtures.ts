import { matchPurchaseReceipts } from "../src/db/purchase-invoice-matching";
/**
 * Inventory fixtures for the Test Plan stage I3 tests (T04, T07) on pharmacies PH-A
 * and PH-B (seedTestPlanFixtures). Stock is received the way the design requires:
 * purchase order -> purchase invoice -> CORRECT delivery check -> DELIVERY GRN. M03
 * (Iteration 4) will create the delivery check and GRN; until then these helpers
 * insert them directly.
 */
import type { Db } from "../src/db/connection";
import { serviceContext, userContext } from "../src/core/request-context";
import { TEST_NOW } from "./helpers";

export const SUP_01 = "SUP-01";
/** T02/T10 product: ExampleMed 10 mg, cash price $12.50 at both pharmacies. */
export const EXAMPLE_MED = "prod-examplemed";
export const OTHER_MED = "prod-othermed";

export const ctxs = {
  techA: userContext({ userId: "u-tech-a", role: "TECHNICIAN", pharmacyId: "PH-A", correlationId: "test" }),
  managerA: userContext({ userId: "u-manager-a", role: "PHARMACIST_MANAGER", pharmacyId: "PH-A", correlationId: "test" }),
  managerB: userContext({ userId: "u-manager-b", role: "PHARMACIST_MANAGER", pharmacyId: "PH-B", correlationId: "test" }),
  posA: serviceContext("POS_ADAPTER", "test", "PH-A"),
  posB: serviceContext("POS_ADAPTER", "test", "PH-B"),
};

/** Supplier SUP-01 and two products listed at PH-A and PH-B. Call after seedTestPlanFixtures. */
export function seedInventoryFixtures(db: Db): void {
  db.prepare(
    `INSERT INTO suppliers (id, name, contact_email, contact_phone, lead_days, minimum_order_cents)
     VALUES (?, 'Supplier One', 'orders@sup01.example', '555-0101', 3, 0)`,
  ).run(SUP_01);
  const product = db.prepare(
    `INSERT INTO products (id, ndc, brand_name, generic_name, strength, dosage_form, category) VALUES (?, ?, ?, ?, '10 mg', 'Tablet', 'Analgesic')`,
  );
  product.run(EXAMPLE_MED, "0002-8215-01", "ExampleMed", "examplezole");
  product.run(OTHER_MED, "0002-9999-01", null, "othermedine");
  const listing = db.prepare(
    "INSERT INTO store_products (id, store_id, product_id, cash_price_cents, reorder_point, low_stock_threshold) VALUES (?, ?, ?, 1250, 5, 5)",
  );
  for (const store of ["PH-A", "PH-B"]) {
    for (const productId of [EXAMPLE_MED, OTHER_MED]) listing.run(`sp-${store}-${productId}`, store, productId);
  }
  const price = db.prepare("INSERT INTO supplier_products (id, supplier_id, product_id, unit_cost_cents) VALUES (?, ?, ?, ?)");
  price.run("spr-1", SUP_01, EXAMPLE_MED, 400);
  price.run("spr-2", SUP_01, OTHER_MED, 300);
}

export interface FixtureLot {
  lotId: string;
  productId: string;
  quantity: number;
  /** YYYY-MM-DD */
  expiresOn: string;
  lotNumber?: string;
}

let sequence = 0;

/**
 * A CORRECT delivery check and its DELIVERY GRN for an existing order and invoice
 * (what M03 will do in Iteration 4). Creates the lots if needed.
 */
export function receiveDelivery(
  db: Db,
  input: { storeId: string; orderId: string; invoiceId: string; supplierId?: string; checkedBy?: string; lots: FixtureLot[] },
): string {
  const n = ++sequence;
  const checkId = `dc-fixture-${n}`;
  const grnId = `grn-fixture-${n}`;
  const checkedBy = input.checkedBy ?? (input.storeId === "PH-A" ? "u-tech-a" : "u-manager-b");
  db.transaction(() => {
    db.prepare(
      `INSERT INTO delivery_checks (id, store_id, purchase_order_id, purchase_invoice_id, result, checked_by, checked_at)
       VALUES (?, ?, ?, ?, 'CORRECT', ?, ?)`,
    ).run(checkId, input.storeId, input.orderId, input.invoiceId, checkedBy, TEST_NOW);
    db.prepare(
      `INSERT INTO grns (id, number, store_id, source, purchase_order_id, purchase_invoice_id, delivery_check_id, created_by, created_at)
       VALUES (?, ?, ?, 'DELIVERY', ?, ?, ?, ?, ?)`,
    ).run(grnId, `GRN-FIXTURE-${n}`, input.storeId, input.orderId, input.invoiceId, checkId, checkedBy, TEST_NOW);
    input.lots.forEach((lot, i) => {
      const lotNumber = lot.lotNumber ?? lot.lotId.toUpperCase();
      const ndc = (db.prepare("SELECT ndc FROM products WHERE id = ?").get(lot.productId) as { ndc: string }).ndc;
      db.prepare(
        `INSERT INTO delivery_check_lines (id, delivery_check_id, ndc, product_id, lot_number, expiration_date, physical_quantity)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(`${checkId}-${i}`, checkId, ndc, lot.productId, lotNumber, lot.expiresOn, lot.quantity);
      db.prepare(
        `INSERT OR IGNORE INTO lots (id, store_product_id, supplier_id, lot_number, expires_on) VALUES (?, ?, ?, ?, ?)`,
      ).run(lot.lotId, `sp-${input.storeId}-${lot.productId}`, input.supplierId ?? SUP_01, lotNumber, lot.expiresOn);
      db.prepare("INSERT INTO grn_lines (id, grn_id, product_id, lot_id, expiration_date, quantity) VALUES (?, ?, ?, ?, ?, ?)").run(
        `${grnId}-${i}`,
        grnId,
        lot.productId,
        lot.lotId,
        lot.expiresOn,
        lot.quantity,
      );
    });
    matchPurchaseReceipts(db, input.orderId);
  })();
  return grnId;
}

/**
 * Stock received end to end: a SENT purchase order and its invoice at the supplier's
 * price (unitCostCents, default $4.00), then receiveDelivery.
 */
export function receiveStock(db: Db, storeId: string, lots: (FixtureLot & { unitCostCents?: number })[]): { orderId: string; invoiceId: string } {
  const n = ++sequence;
  const orderId = `po-fixture-${n}`;
  const invoiceId = `pi-fixture-${n}`;
  const perProduct = new Map<string, { quantity: number; cost: number }>();
  for (const lot of lots) {
    const entry = perProduct.get(lot.productId) ?? { quantity: 0, cost: lot.unitCostCents ?? 400 };
    entry.quantity += lot.quantity;
    perProduct.set(lot.productId, entry);
  }
  const subtotal = [...perProduct.values()].reduce((sum, l) => sum + l.quantity * l.cost, 0);
  db.transaction(() => {
    db.prepare(
      `INSERT INTO purchase_orders (id, number, store_id, supplier_id, status, created_at, approved_at, sent_at)
       VALUES (?, ?, ?, ?, 'SENT', ?, ?, ?)`,
    ).run(orderId, `PO-FIXTURE-${n}`, storeId, SUP_01, TEST_NOW, TEST_NOW, TEST_NOW);
    db.prepare(
      `INSERT INTO purchase_invoices (id, number, supplier_id, purchase_order_id, invoice_date, subtotal_cents, tax_cents, total_cents, created_by)
       VALUES (?, ?, ?, ?, '2026-11-27', ?, 0, ?, 'fixture')`,
    ).run(invoiceId, `PI-FIXTURE-${n}`, SUP_01, orderId, subtotal, subtotal);
    [...perProduct].forEach(([productId, { quantity, cost }], i) => {
      db.prepare("INSERT INTO purchase_order_lines (id, order_id, product_id, qty, unit_price_cents) VALUES (?, ?, ?, ?, ?)").run(
        `${orderId}-${i}`,
        orderId,
        productId,
        quantity,
        cost,
      );
      db.prepare(
        `INSERT INTO purchase_invoice_lines (id, purchase_invoice_id, product_id, quantity, unit_price_cents, tax_cents, line_total_cents)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
      ).run(`${invoiceId}-${i}`, invoiceId, productId, quantity, cost, quantity * cost);
    });
  })();
  receiveDelivery(db, { storeId, orderId, invoiceId, lots });
  return { orderId, invoiceId };
}

export const onHand = (db: Db, lotId: string): number =>
  (db.prepare("SELECT on_hand FROM lot_stock WHERE lot_id = ?").get(lotId) as { on_hand: number } | undefined)?.on_hand ?? 0;

export const count = (db: Db, sql: string, ...params: unknown[]): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...params) as { n: number }).n;
