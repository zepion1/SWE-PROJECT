import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../src/core/errors";
import { openDatabase } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";
import { count, ctxs, EXAMPLE_MED, onHand, OTHER_MED, receiveStock, seedInventoryFixtures } from "./fixtures";
import { bearer, createTestApp, seedTestPlanFixtures, signIn, T01, TEST_NOW } from "./helpers";

type TestApp = ReturnType<typeof createTestApp>;

const LOT = "lot-t04";

/** T04 fixture: a GRN supplies 10 units and a GIN issues 3, so calculated stock is 7. */
function stockOfSeven(t: TestApp): void {
  receiveStock(t.db, "PH-A", [{ lotId: LOT, productId: EXAMPLE_MED, quantity: 10, expiresOn: "2027-06-30" }]);
  t.ctx.ledger.createGIN(ctxs.managerA, { source: "DISPOSAL", lines: [{ lotId: LOT, quantity: 3 }], reason: "damaged in storage" });
}

const sell = (t: TestApp, quantity: number, eventId = `EVT-${quantity}`, productId = EXAMPLE_MED) =>
  t.ctx.ledger.recordSale(ctxs.posA, {
    externalEventId: eventId,
    soldAt: TEST_NOW,
    lines: [{ productId, quantity, unitPriceCents: 1250, taxCents: 0 }],
  });

/** The error code a call throws, or "OK". */
function outcome(fn: () => unknown): string {
  try {
    fn();
    return "OK";
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
}

const saleDocuments = (t: TestApp) => ({
  gins: count(t.db, "gins WHERE source = 'SALE'"),
  invoices: count(t.db, "sales_invoices"),
  events: count(t.db, "sales_events"),
  audits: count(t.db, "audit_events WHERE action = 'SALE_RECORDED'"),
});

describe("T04 M04 Inventory Documents and Sales", () => {
  let t: TestApp;
  beforeEach(() => {
    t = createTestApp({ testPlanFixtures: true });
    seedInventoryFixtures(t.db);
    stockOfSeven(t);
  });

  it("fixture: GRN lines 10 minus GIN lines 3 gives calculated stock 7", () => {
    expect(onHand(t.db, LOT)).toBe(7);
  });

  it("T04 C1: selling 0 fails validation, leaves 7 and creates no GIN or invoice", () => {
    expect(outcome(() => sell(t, 0))).toBe("VALIDATION_ERROR");
    expect(onHand(t.db, LOT)).toBe(7);
    expect(saleDocuments(t)).toEqual({ gins: 0, invoices: 0, events: 0, audits: 0 });
  });

  it("T04 C2: selling 1 creates one GIN and one invoice and leaves 6", () => {
    const sale = sell(t, 1);
    expect(sale).toMatchObject({ totalCents: 1250, replayed: false, allocations: [{ productId: EXAMPLE_MED, lotId: LOT, quantity: 1 }] });
    expect(sale.ginNumber).toMatch(/^GIN-\d{6}$/);
    expect(sale.salesInvoiceNumber).toMatch(/^SI-\d{6}$/);
    expect(onHand(t.db, LOT)).toBe(6);
    expect(saleDocuments(t)).toEqual({ gins: 1, invoices: 1, events: 1, audits: 1 });
    const invoice = t.db.prepare("SELECT invoice_date, total_cents FROM sales_invoices WHERE id = ?").get(sale.salesInvoiceId);
    expect(invoice).toEqual({ invoice_date: "2026-11-28", total_cents: 1250 }); // pharmacy-local date
  });

  it("T04 C3: selling 7 leaves 0", () => {
    sell(t, 7);
    expect(onHand(t.db, LOT)).toBe(0);
    expect(saleDocuments(t).gins).toBe(1);
  });

  it("T04 C4: selling 8 returns INSUFFICIENT_STOCK and leaves 7", () => {
    expect(outcome(() => sell(t, 8))).toBe("INSUFFICIENT_STOCK");
    expect(onHand(t.db, LOT)).toBe(7);
    expect(saleDocuments(t)).toEqual({ gins: 0, invoices: 0, events: 0, audits: 0 });
  });

  it("T04 C6: submitting EVT-100 twice creates one sale effect", () => {
    const first = sell(t, 2, "EVT-100");
    const second = sell(t, 2, "EVT-100");
    expect(second).toEqual({ ...first, replayed: true });
    expect(onHand(t.db, LOT)).toBe(5);
    expect(saleDocuments(t)).toEqual({ gins: 1, invoices: 1, events: 1, audits: 1 });
  });

  it("rejects a replayed event ID from another pharmacy (CONFLICT)", () => {
    sell(t, 1, "EVT-100");
    const fromB = () =>
      t.ctx.ledger.recordSale(ctxs.posB, {
        externalEventId: "EVT-100",
        soldAt: TEST_NOW,
        lines: [{ productId: EXAMPLE_MED, quantity: 1, unitPriceCents: 1250, taxCents: 0 }],
      });
    expect(outcome(fromB)).toBe("CONFLICT");
  });

  it("allocates first-expired-first-out across lots and skips quarantined stock", () => {
    receiveStock(t.db, "PH-A", [
      { lotId: "lot-late", productId: OTHER_MED, quantity: 5, expiresOn: "2027-03-31" },
      { lotId: "lot-early", productId: OTHER_MED, quantity: 3, expiresOn: "2027-01-31" },
      { lotId: "lot-held", productId: OTHER_MED, quantity: 4, expiresOn: "2026-12-31" },
    ]);
    t.db.prepare("UPDATE lots SET status = 'QUARANTINED' WHERE id = 'lot-held'").run();
    const sale = sell(t, 5, "EVT-FEFO", OTHER_MED);
    expect(sale.allocations).toEqual([
      { productId: OTHER_MED, lotId: "lot-early", quantity: 3 },
      { productId: OTHER_MED, lotId: "lot-late", quantity: 2 },
    ]);
    expect([onHand(t.db, "lot-early"), onHand(t.db, "lot-late"), onHand(t.db, "lot-held")]).toEqual([0, 3, 4]);
    expect(outcome(() => sell(t, 4, "EVT-HELD", OTHER_MED))).toBe("INSUFFICIENT_STOCK"); // 3 sellable; 4 quarantined
  });

  it("T06 C5 / D03: expired lots are unsellable from 00:00 local time on their expiration date", () => {
    receiveStock(t.db, "PH-A", [
      { lotId: "lot-27", productId: OTHER_MED, quantity: 2, expiresOn: "2026-11-27" },
      { lotId: "lot-28", productId: OTHER_MED, quantity: 2, expiresOn: "2026-11-28" },
      { lotId: "lot-29", productId: OTHER_MED, quantity: 2, expiresOn: "2026-11-29" },
    ]);
    expect(outcome(() => sell(t, 3, "EVT-EXP", OTHER_MED))).toBe("EXPIRED_LOT"); // stock exists, but only 2 units are unexpired
    expect(outcome(() => sell(t, 7, "EVT-SHORT", OTHER_MED))).toBe("INSUFFICIENT_STOCK"); // more than all lots hold
    const sale = sell(t, 2, "EVT-OK", OTHER_MED);
    expect(sale.allocations).toEqual([{ productId: OTHER_MED, lotId: "lot-29", quantity: 2 }]);
    expect([onHand(t.db, "lot-27"), onHand(t.db, "lot-28")]).toEqual([2, 2]);
  });

  it("rejects the whole sale when any line can't be filled (atomic, multi-line)", () => {
    const sale = () =>
      t.ctx.ledger.recordSale(ctxs.posA, {
        externalEventId: "EVT-MULTI",
        soldAt: TEST_NOW,
        lines: [
          { productId: EXAMPLE_MED, quantity: 2, unitPriceCents: 1250, taxCents: 0 },
          { productId: OTHER_MED, quantity: 1, unitPriceCents: 900, taxCents: 0 },
        ],
      });
    expect(outcome(sale)).toBe("INSUFFICIENT_STOCK"); // no OTHER_MED stock yet
    expect(onHand(t.db, LOT)).toBe(7);
    receiveStock(t.db, "PH-A", [{ lotId: "lot-other", productId: OTHER_MED, quantity: 1, expiresOn: "2027-05-01" }]);
    expect(sale()).toMatchObject({ totalCents: 2 * 1250 + 900, allocations: [{ lotId: LOT, quantity: 2 }, { lotId: "lot-other", quantity: 1 }] });
    expect(count(t.db, "gin_lines gl JOIN gins g ON g.id = gl.gin_id WHERE g.source = 'SALE'")).toBe(2);
  });

  it("counts earlier lines of the same sale when allocating later ones", () => {
    const twoLines = () =>
      t.ctx.ledger.recordSale(ctxs.posA, {
        externalEventId: "EVT-SPLIT",
        soldAt: TEST_NOW,
        lines: [
          { productId: EXAMPLE_MED, quantity: 4, unitPriceCents: 1250, taxCents: 0 },
          { productId: EXAMPLE_MED, quantity: 4, unitPriceCents: 1250, taxCents: 0 },
        ],
      });
    expect(outcome(twoLines)).toBe("INSUFFICIENT_STOCK"); // 8 > 7 even though each line alone fits
    expect(onHand(t.db, LOT)).toBe(7);
  });

  it("D16: a failed audit write rolls the sale back (fail closed)", () => {
    vi.spyOn(t.ctx.audit, "record").mockImplementation(() => {
      throw new Error("audit store unavailable");
    });
    expect(() => sell(t, 1)).toThrow(/audit store unavailable/);
    expect(onHand(t.db, LOT)).toBe(7);
    expect(saleDocuments(t)).toEqual({ gins: 0, invoices: 0, events: 0, audits: 0 });
  });

  it("rejects products that aren't sold at the pharmacy and malformed input", () => {
    t.db.prepare("UPDATE store_products SET active = 0 WHERE id = ?").run(`sp-PH-A-${OTHER_MED}`);
    expect(outcome(() => sell(t, 1, "EVT-UNLISTED", OTHER_MED))).toBe("VALIDATION_ERROR");
    expect(outcome(() => sell(t, 1, "EVT-UNKNOWN", "prod-missing"))).toBe("VALIDATION_ERROR");
    const base = { externalEventId: "EVT-BAD", soldAt: TEST_NOW, lines: [{ productId: EXAMPLE_MED, quantity: 1, unitPriceCents: 1250, taxCents: 0 }] };
    expect(outcome(() => t.ctx.ledger.recordSale(ctxs.posA, { ...base, externalEventId: " " }))).toBe("VALIDATION_ERROR");
    expect(outcome(() => t.ctx.ledger.recordSale(ctxs.posA, { ...base, lines: [] }))).toBe("VALIDATION_ERROR");
    expect(outcome(() => t.ctx.ledger.recordSale(ctxs.posA, { ...base, soldAt: "yesterday" }))).toBe("VALIDATION_ERROR");
    expect(outcome(() => t.ctx.ledger.recordSale(ctxs.posA, { ...base, lines: [{ ...base.lines[0]!, unitPriceCents: -1 }] }))).toBe("VALIDATION_ERROR");
    expect(outcome(() => t.ctx.ledger.recordSale(ctxs.posA, { ...base, lines: [{ ...base.lines[0]!, taxCents: 1.5 }] }))).toBe("VALIDATION_ERROR");
    expect(outcome(() => t.ctx.ledger.recordSale(ctxs.managerA, { ...base }))).toBe("OK"); // context pharmacy, not body
  });

  it("numbers documents sequentially per type", () => {
    const a = sell(t, 1, "EVT-A");
    const b = sell(t, 1, "EVT-B");
    expect([a.salesInvoiceNumber, b.salesInvoiceNumber]).toEqual(["SI-000001", "SI-000002"]);
    expect([a.ginNumber, b.ginNumber]).toEqual(["GIN-000002", "GIN-000003"]); // GIN-000001 is the fixture's disposal
  });
});

describe("T04 C5 / D04: two POS clients sell the only remaining unit at the same time", () => {
  it("commits exactly one sale; final stock is 0", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redhawk-t04-"));
    const dbPath = path.join(dir, "t04.db");
    try {
      const db = openDatabase(dbPath);
      runMigrations(db);
      seedTestPlanFixtures(db);
      seedInventoryFixtures(db);
      receiveStock(db, "PH-A", [{ lotId: "lot-last", productId: EXAMPLE_MED, quantity: 1, expiresOn: "2027-06-30" }]);
      db.close();

      const barrier = new SharedArrayBuffer(4);
      const workers = ["EVT-C5-A", "EVT-C5-B"].map(
        (eventId) =>
          new Worker(new URL("./workers/sale-worker.ts", import.meta.url), {
            execArgv: ["--import", "tsx"],
            workerData: { dbPath, eventId, productId: EXAMPLE_MED, now: TEST_NOW, barrier },
          }),
      );
      const ready = workers.map((w) => new Promise<void>((resolve) => w.on("message", (m) => m.type === "ready" && resolve())));
      const done = workers.map(
        (w) =>
          new Promise<{ ok: boolean; code?: string }>((resolve, reject) => {
            w.on("message", (m) => m.type === "done" && resolve(m));
            w.on("error", reject);
          }),
      );
      await Promise.all(ready);
      const gate = new Int32Array(barrier);
      Atomics.store(gate, 0, 1);
      Atomics.notify(gate, 0);
      const results = await Promise.all(done);
      await Promise.all(workers.map((w) => w.terminate()));

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok).map((r) => r.code)).toEqual(["INSUFFICIENT_STOCK"]);
      const check = openDatabase(dbPath);
      expect(onHand(check, "lot-last")).toBe(0);
      expect(count(check, "gins WHERE source = 'SALE'")).toBe(1);
      check.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("M04 corrections and removals (for M05 and M06)", () => {
  let t: TestApp;
  beforeEach(() => {
    t = createTestApp({ testPlanFixtures: true });
    seedInventoryFixtures(t.db);
    stockOfSeven(t);
  });

  function adjustmentRequest(id: string, counted: number, lotId = LOT, storeId = "PH-A"): void {
    t.db
      .prepare(
        `INSERT INTO adjustment_requests
           (id, store_id, lot_id, calculated_quantity, counted_quantity, reason_code, explanation, requested_by, requested_at)
         VALUES (?, ?, ?, 7, ?, 'COUNT', 'cycle count', 'u-tech-a', ?)`,
      )
      .run(id, storeId, lotId, counted, TEST_NOW);
  }

  it("a count above stock creates a correction GRN (T05 C1 path)", () => {
    adjustmentRequest("adj-up", 9);
    const doc = t.ctx.ledger.createCorrectionNote(ctxs.managerA, { adjustmentRequestId: "adj-up", lotId: LOT, signedDifference: 2, reason: "late shipment" });
    expect(doc).toMatchObject({ documentType: "GRN", number: "GRN-000001" });
    expect(onHand(t.db, LOT)).toBe(9);
    expect(count(t.db, "audit_events WHERE action = 'CORRECTION_GRN_CREATED'")).toBe(1);
  });

  it("a count below stock creates a correction GIN (T05 C3 path), never below zero", () => {
    adjustmentRequest("adj-down", 5);
    const doc = t.ctx.ledger.createCorrectionNote(ctxs.managerA, { adjustmentRequestId: "adj-down", lotId: LOT, signedDifference: -2, reason: "damaged units" });
    expect(doc.documentType).toBe("GIN");
    expect(onHand(t.db, LOT)).toBe(5);
    adjustmentRequest("adj-too-low", 0);
    expect(
      outcome(() => t.ctx.ledger.createCorrectionNote(ctxs.managerA, { adjustmentRequestId: "adj-too-low", lotId: LOT, signedDifference: -6, reason: "x" })),
    ).toBe("INSUFFICIENT_STOCK");
  });

  it("validates the correction against its request", () => {
    adjustmentRequest("adj-1", 9);
    const note = (input: object) =>
      outcome(() => t.ctx.ledger.createCorrectionNote(ctxs.managerA, { adjustmentRequestId: "adj-1", lotId: LOT, signedDifference: 2, reason: "r", ...input }));
    expect(note({ signedDifference: 0 })).toBe("VALIDATION_ERROR"); // equal count: no document (T05 C2)
    expect(note({ reason: "  " })).toBe("VALIDATION_ERROR"); // T05 C4
    expect(note({ adjustmentRequestId: "adj-missing" })).toBe("VALIDATION_ERROR");
    expect(note({ lotId: "lot-missing" })).toBe("NOT_FOUND");
    expect(outcome(() => t.ctx.ledger.createCorrectionNote(ctxs.managerB, { adjustmentRequestId: "adj-1", lotId: LOT, signedDifference: 2, reason: "r" }))).toBe(
      "NOT_FOUND",
    ); // another pharmacy's lot
    expect(onHand(t.db, LOT)).toBe(7);
  });

  it("UC-07: a disposal creates a GIN and records the lost value at the purchase-invoice cost", () => {
    const doc = t.ctx.ledger.createGIN(ctxs.techA, {
      source: "SUPPLIER_RETURN",
      lines: [
        { lotId: LOT, quantity: 1 },
        { lotId: LOT, quantity: 1 },
      ],
      reason: "recalled",
    });
    expect(doc).toMatchObject({ documentType: "GIN", lostValueCents: 2 * 400 });
    expect(onHand(t.db, LOT)).toBe(5);
    expect(count(t.db, "gin_lines WHERE gin_id = ?", doc.documentId)).toBe(1); // lines for one lot are combined
    const audit = t.db.prepare("SELECT after_json FROM audit_events WHERE action = 'STOCK_REMOVED' AND entity_id = ?").get(doc.documentId) as {
      after_json: string;
    };
    expect(JSON.parse(audit.after_json)).toMatchObject({ source: "SUPPLIER_RETURN", lostValueCents: 800 });
  });

  it("UC-07: values a lot without a delivery invoice at the cash price", () => {
    t.db.prepare("INSERT INTO lots (id, store_product_id, supplier_id, lot_number, expires_on) VALUES ('lot-found', ?, 'SUP-01', 'FOUND', '2027-01-01')").run(
      `sp-PH-A-${EXAMPLE_MED}`,
    );
    t.db.prepare("INSERT INTO adjustment_requests (id, store_id, lot_id, calculated_quantity, counted_quantity, reason_code, explanation, requested_by, requested_at) VALUES ('adj-f', 'PH-A', 'lot-found', 0, 1, 'COUNT', 'found', 'u-tech-a', ?)").run(TEST_NOW);
    t.ctx.ledger.createCorrectionNote(ctxs.managerA, { adjustmentRequestId: "adj-f", lotId: "lot-found", signedDifference: 1, reason: "found on shelf" });
    const doc = t.ctx.ledger.createGIN(ctxs.managerA, { source: "DISPOSAL", lines: [{ lotId: "lot-found", quantity: 1 }], reason: "broken seal" });
    expect(doc.lostValueCents).toBe(1250);
  });

  it("UC-07: rejects a removal above lot stock and creates no GIN", () => {
    const before = count(t.db, "gins");
    const remove = (input: object, context = ctxs.techA) =>
      outcome(() => t.ctx.ledger.createGIN(context, { source: "DISPOSAL", lines: [{ lotId: LOT, quantity: 8 }], reason: "expired", ...input }));
    expect(remove({})).toBe("INSUFFICIENT_STOCK");
    expect(remove({ lines: [{ lotId: LOT, quantity: 4 }, { lotId: LOT, quantity: 4 }] })).toBe("INSUFFICIENT_STOCK");
    expect(remove({ lines: [{ lotId: LOT, quantity: 0 }] })).toBe("VALIDATION_ERROR");
    expect(remove({ lines: [] })).toBe("VALIDATION_ERROR");
    expect(remove({ reason: "" })).toBe("VALIDATION_ERROR");
    expect(remove({ source: "SALE" })).toBe("VALIDATION_ERROR");
    expect(remove({ lines: [{ lotId: LOT, quantity: 1 }] }, ctxs.managerB)).toBe("NOT_FOUND");
    expect(count(t.db, "gins")).toBe(before);
    expect(onHand(t.db, LOT)).toBe(7);
  });
});

describe("F7 GET /stores/:storeId/inventory", () => {
  let t: TestApp;
  let tech: string;
  beforeEach(async () => {
    t = createTestApp({ testPlanFixtures: true });
    seedInventoryFixtures(t.db);
    stockOfSeven(t);
    receiveStock(t.db, "PH-A", [{ lotId: "lot-old", productId: OTHER_MED, quantity: 2, expiresOn: "2026-11-28" }]);
    tech = await signIn(t.app, T01.username, T01.password);
  });

  const inventory = (query: Record<string, string> = {}, store = "PH-A") =>
    request(t.app).get(`/api/v1/stores/${store}/inventory`).query(query).set(bearer(tech));

  it("shows calculated stock per lot with derived statuses", async () => {
    const res = await inventory();
    expect(res.status).toBe(200);
    const [example, other] = res.body.data.items;
    expect(example).toMatchObject({ productId: EXAMPLE_MED, name: "ExampleMed (examplezole)", onHand: 7, sellableQty: 7 });
    expect(example.lots).toEqual([expect.objectContaining({ lotId: LOT, onHand: 7, status: "ACTIVE", expiresOn: "2027-06-30" })]);
    expect(other).toMatchObject({ productId: OTHER_MED, onHand: 2, sellableQty: 0 });
    expect(other.lots[0]).toMatchObject({ status: "EXPIRED", expiryBucket: "EXPIRED" });
  });

  it("filters by search text and pages with a cursor", async () => {
    const byNdc = await inventory({ q: "0002-8215" });
    expect(byNdc.body.data.items.map((i: { productId: string }) => i.productId)).toEqual([EXAMPLE_MED]);
    const first = await inventory({ limit: "1" });
    expect(first.body.data.items).toHaveLength(1);
    const second = await inventory({ limit: "1", cursor: first.body.data.nextCursor });
    expect(second.body.data.items[0].productId).toBe(OTHER_MED);
    expect(second.body.data.nextCursor).toBeNull();
  });

  it("hides products stocked only at another pharmacy and can include inactive local products", async () => {
    const catalogOnly = "catalog-only";
    t.db.prepare(
      "INSERT INTO products (id, ndc, generic_name, strength, dosage_form, category) VALUES (?, '0002-9988-01', 'CatalogMed', '5 mg', 'Tablet', 'Analgesic')",
    ).run(catalogOnly);
    t.db.prepare(
      "INSERT INTO store_products (id, store_id, product_id, cash_price_cents) VALUES (?, 'PH-B', ?, 500)",
    ).run(`sp-PH-B-${catalogOnly}`, catalogOnly);
    receiveStock(t.db, "PH-B", [{ lotId: "lot-b-only", productId: catalogOnly, quantity: 3, expiresOn: "2027-06-30" }]);

    expect((await inventory({ productId: catalogOnly })).body.data.items).toEqual([]);
    expect((await inventory({ productId: catalogOnly, includeInactive: "true" })).body.data.items).toEqual([]);

    t.db.prepare("UPDATE store_products SET active = 0 WHERE store_id = 'PH-A' AND product_id = ?").run(EXAMPLE_MED);
    expect((await inventory({ productId: EXAMPLE_MED })).body.data.items).toEqual([]);
    const inactive = await inventory({ includeInactive: "true", productId: EXAMPLE_MED });
    expect(inactive.body.data.items).toMatchObject([{ active: false, onHand: 7, sellableQty: 0 }]);
  });

  it("T04 C8: shows a newly added local product with zero stock", async () => {
    const product = t.ctx.catalog.createProduct(ctxs.managerA, {
      ndc: "0002-8215-02", brandName: null, genericName: "NewMed", strength: "10 mg",
      dosageForm: "Tablet", category: "Analgesic", scheduleClass: "NONE", cashPriceCents: 1250,
    });
    const res = await inventory({ productId: product.id });
    expect(res.status).toBe(200);
    expect(res.body.data.items).toMatchObject([{ productId: product.id, active: true, onHand: 0, sellableQty: 0, lots: [] }]);
  });

  it("lists depleted lots only when asked", async () => {
    t.ctx.ledger.createGIN(ctxs.techA, { source: "DISPOSAL", lines: [{ lotId: LOT, quantity: 7 }], reason: "expired" });
    expect((await inventory({ productId: EXAMPLE_MED })).body.data.items[0].lots).toEqual([]);
    const withEmpty = await inventory({ productId: EXAMPLE_MED, includeEmpty: "true" });
    expect(withEmpty.body.data.items[0].lots[0]).toMatchObject({ status: "DEPLETED", onHand: 0, expiryBucket: null });
  });

  it("refuses another pharmacy's inventory (403) and bad query values (400)", async () => {
    expect((await inventory({}, "PH-B")).status).toBe(403);
    expect((await inventory({ includeEmpty: "yes" })).status).toBe(400);
    expect((await inventory({ limit: "0" })).status).toBe(400);
  });
});

it("T04 C9: lists the pharmacy's posted sales and movements, with linked documents and lot quantities", async () => {
  const t = createTestApp({ testPlanFixtures: true });
  seedInventoryFixtures(t.db);
  stockOfSeven(t);
  receiveStock(t.db, "PH-B", [{ lotId: "different-store-lot", productId: EXAMPLE_MED, quantity: 5, expiresOn: "2027-06-30" }]);
  const sale = sell(t, 2);
  const headers = bearer(await signIn(t.app, T01.username, T01.password));
  const get = (path: string) => request(t.app).get(`/api/v1${path}`).set(headers);
  const sales = await get(`/sales?q=${sale.salesInvoiceNumber}`);
  expect(sales.status).toBe(200);
  expect(sales.body.data.items).toEqual([expect.objectContaining({ id: sale.salesInvoiceId, totalCents: 2500 })]);
  const invoice = await get(`/sales/${sale.salesInvoiceId}`);
  expect(invoice.body.data).toMatchObject({ ginId: sale.ginId, lines: [{ quantity: 2, unitPriceCents: 1250 }] });
  const notes = await get("/inventory-movements");
  expect(notes.body.data.items).toHaveLength(3);
  const grns = await get("/inventory-movements?kind=GRN");
  expect(grns.body.data.items).toHaveLength(1);
  const grn = await get(`/inventory-movements/GRN/${grns.body.data.items[0].id}`);
  expect(grn.body.data).toMatchObject({ kind: "GRN", source: "DELIVERY", lines: [{ quantity: 10, lotNumber: LOT.toUpperCase() }] });
  const gin = await get(`/inventory-movements/GIN/${sale.ginId}`);
  expect(gin.body.data).toMatchObject({ kind: "GIN", source: "SALE", invoiceId: sale.salesInvoiceId, lines: [{ quantity: 2, lotNumber: LOT.toUpperCase() }] });

  const other = bearer(await signIn(t.app, "manager.b", "Manager!234"));
  expect((await request(t.app).get(`/api/v1/sales/${sale.salesInvoiceId}`).set(other)).status).toBe(404);
  expect((await request(t.app).get(`/api/v1/inventory-movements/GIN/${sale.ginId}`).set(other)).status).toBe(404);
  expect(onHand(t.db, LOT)).toBe(5);
  t.db.close();
});
