import { afterEach, describe, expect, it } from "vitest";
import { createStubAdapters, type StubMail } from "../src/adapters/stubs";
import type { Infra } from "../src/context";
import { fixedClock } from "../src/core/clock";
import { openDatabase } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";
import { IdentityService } from "../src/modules/m01-identity/service";
import { CatalogService } from "../src/modules/m02-catalog/service";
import { ReceivingService } from "../src/modules/m03-receiving/service";
import { StockLedgerService } from "../src/modules/m04-stock-ledger/service";
import { AdjustmentService } from "../src/modules/m05-adjustments/service";
import { ExpirationService } from "../src/modules/m06-expiration/service";
import { OrderingService } from "../src/modules/m07-ordering/service";
import { ReorderService } from "../src/modules/m08-reorder/service";
import { ForecastingService } from "../src/modules/m09-forecasting/service";
import { PublicCatalogService } from "../src/modules/m10-public-catalog/service";
import { ProximityService } from "../src/modules/m11-proximity/service";
import { DashboardService } from "../src/modules/m12-dashboard/service";
import { AuditService } from "../src/modules/m13-audit-reporting/service";
import { PosAdapterService } from "../src/modules/m14-pos-adapter/service";
import { CustomerService } from "../src/modules/m15-customers/service";
import { count, ctxs, EXAMPLE_MED, onHand, receiveStock, seedInventoryFixtures, SUP_01 } from "./fixtures";
import { seedTestPlanFixtures, T01, TEST_NOW } from "./helpers";

const opened: Infra["db"][] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

function fixture() {
  const db = openDatabase(":memory:");
  opened.push(db);
  runMigrations(db);
  seedTestPlanFixtures(db);
  seedInventoryFixtures(db);
  const infra = { db, clock: fixedClock(TEST_NOW), adapters: createStubAdapters() };
  return { ...infra, audit: new AuditService(infra) };
}

const listing = `sp-PH-A-${EXAMPLE_MED}`;
const orderInput = { supplierId: SUP_01, lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 400 }] };
const event = { externalEventId: "EVT-100", soldAt: TEST_NOW,
  lines: [{ productId: EXAMPLE_MED, quantity: 1, unitPriceCents: 1250, taxCents: 0 }] };

function stock(t: Infra, expiresOn = "2027-01-01") {
  return receiveStock(t.db, "PH-A", [{ lotId: "example-lot", productId: EXAMPLE_MED, quantity: 10, expiresOn }]);
}

describe("I1 audit writer", () => {
  it("runs M13 directly without any calling module", () => {
    const t = fixture();
    t.audit.record({ context: ctxs.managerA, action: "FIXTURE", entityType: "product", entityId: EXAMPLE_MED,
      after: { passwordHash: "redact", quantity: 10 } });
    expect(t.audit.list(ctxs.managerA, { limit: 10 })).toEqual([
      expect.objectContaining({ storeId: "PH-A", entityId: EXAMPLE_MED, after: { quantity: 10 } }),
    ]);
  });
});

describe("I2 identity and catalog", () => {
  it("connects M01 to the real audit writer for rejected and successful sign-ins", async () => {
    const t = fixture();
    const identity = new IdentityService(t, t.audit);
    await expect(identity.beginSignIn({ username: T01.username, password: T01.wrongPassword }, "wrong")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    const challenge = await identity.beginSignIn({ username: T01.username, password: T01.password }, "login");
    expect(identity.verifyCode({ challengeId: challenge.challengeId, code: "123456" }, "verify").actor).toMatchObject({ pharmacyId: "PH-A", role: "TECHNICIAN" });
    expect(count(t.db, "audit_events WHERE action = 'LOGIN_SUCCEEDED'")).toBe(1);
  });

  it("connects M02 to the real audit writer and rejects a duplicate listing", () => {
    const t = fixture();
    const catalog = new CatalogService(t, t.audit);
    const product = { ndc: "0002-8215-02", brandName: null, genericName: "Fixture medication",
      strength: "10 mg", dosageForm: "Tablet", category: "Analgesic", scheduleClass: "NONE" as const, cashPriceCents: 1250 };
    const created = catalog.createProduct(ctxs.managerA, product);
    expect(() => catalog.createProduct(ctxs.managerA, product)).toThrow();
    expect(count(t.db, "audit_events WHERE action = 'PRODUCT_CREATED' AND entity_id = ?", created.id)).toBe(1);
  });
});

describe("I3 stock and ordering", () => {
  it("connects M04 to the catalog records and M13 audit, then prevents overselling", () => {
    const t = fixture();
    stock(t);
    const ledger = new StockLedgerService(t, t.audit);
    const sale = ledger.recordSale(ctxs.posA, event);
    expect(onHand(t.db, "example-lot")).toBe(9);
    expect(count(t.db, "audit_events WHERE action = 'SALE_RECORDED' AND entity_id = ?", sale.salesInvoiceId)).toBe(1);
    expect(() => ledger.recordSale(ctxs.posA, { ...event, externalEventId: "too-many",
      lines: [{ ...event.lines[0]!, quantity: 10 }] })).toThrow();
    expect(onHand(t.db, "example-lot")).toBe(9);
  });

  it("connects M07 to the catalog records, receipt fixtures and M13 audit", () => {
    const t = fixture();
    const ordering = new OrderingService(t, t.audit);
    expect(() => ordering.draftOrder(ctxs.managerA, { ...orderInput, lines: [{ ...orderInput.lines[0]!, productId: "unlisted" }] })).toThrow();
    const order = ordering.draftOrder(ctxs.managerA, orderInput);
    expect(count(t.db, "audit_events WHERE action = 'ORDER_DRAFTED' AND entity_id = ?", order.id)).toBe(1);
    const received = stock(t);
    expect(ordering.getOrder(ctxs.managerA, received.orderId).status).toBe("RECEIVED");
  });
});

describe("I4 expiration prerequisite", () => {
  it("connects M06 to M04 for expiration protection before adding receiving", () => {
    const t = fixture();
    stock(t, "2026-11-28");
    const ledger = new StockLedgerService(t, t.audit);
    const expiration = new ExpirationService(t, ledger);
    expect(expiration.todayForStore("PH-A")).toBe("2026-11-28");
    expect(() => ledger.recordSale(ctxs.posA, event)).toThrow();
    expect(expiration.removeStock(ctxs.managerA, { lotId: "example-lot", quantity: 1, source: "DISPOSAL", reason: "Expired" }))
      .toMatchObject({ lostValueCents: 400 });
    expect(onHand(t.db, "example-lot")).toBe(9);
  });

});

describe("I4 receiving", () => {
  it("adds M03 to real ordering, expiration and audit and checks receipt output", async () => {
    const t = fixture();
    const ordering = new OrderingService(t, t.audit);
    const expiration = new ExpirationService(t, new StockLedgerService(t, t.audit));
    const receiving = new ReceivingService(t, t.audit, ordering, expiration);
    const order = ordering.draftOrder(ctxs.managerA, orderInput);
    ordering.approveOrder(ctxs.managerA, order.id);
    await ordering.sendOrder(ctxs.managerA, order.id);
    const invoice = ordering.recordPurchaseInvoice(ctxs.managerA, order.id, {
      number: "PI-100", currency: "USD", invoiceDate: "2026-11-28", lines: orderInput.lines.map(line => ({ ...line, taxCents: 0 })),
    });
    const input = { purchaseOrderId: order.id, purchaseInvoiceId: invoice.id,
      entries: [{ ndc: "0002-8215-01", lotNumber: "LOT-100", expiresOn: "2027-01-01", physicalQuantity: 10 }] };
    const result = receiving.inspectDelivery(ctxs.techA, input, "receipt-100");
    expect(result).toMatchObject({ result: "CORRECT", grnId: expect.any(String) });
    expect(receiving.inspectDelivery(ctxs.techA, input, "receipt-100")).toEqual(result);
    expect(ordering.getOrder(ctxs.managerA, order.id).status).toBe("RECEIVED");
    expect(t.db.prepare("SELECT on_hand FROM lot_stock WHERE product_id = ?").get(EXAMPLE_MED)).toEqual({ on_hand: 10 });
  });
});

describe("I5 foundation", () => {
  it("checks the M09 baseline before its caller is added", () => {
    const t = fixture();
    expect(new ForecastingService(t).forecast(ctxs.managerA, listing, 7).insufficientData).toBe(true);
  });

  it("connects M10 to M06 for public availability", () => {
    const t = fixture();
    stock(t, "2026-11-28");
    const expiration = new ExpirationService(t, new StockLedgerService(t, t.audit));
    const publicCatalog = new PublicCatalogService(t, expiration);
    expect(publicCatalog.searchProducts({ q: "ExampleMed", storeId: "PH-A" })[0]?.availability).toBe("Out of Stock");
  });
});

describe("I5 dependents", () => {
  it("connects M05 and M14 to M04 and the audit writer", () => {
    const t = fixture();
    stock(t);
    const ledger = new StockLedgerService(t, t.audit);
    const adjustments = new AdjustmentService(t, ledger, t.audit);
    const pos = new PosAdapterService(t, ledger, t.audit);
    expect(pos.synchronize(ctxs.techA, event).status).toBe("ACCEPTED");
    expect(pos.synchronize(ctxs.techA, event).status).toBe("ALREADY_PROCESSED");
    const adjustment = adjustments.requestAdjustment(ctxs.techA, {
      lotId: "example-lot", countedQuantity: 8, reasonCode: "DAMAGED", explanation: "damaged unit",
    })!;
    expect(adjustments.decideAdjustment(ctxs.managerA, adjustment.id, { decision: "APPROVE", expectedVersion: adjustment.version }))
      .toMatchObject({ resultingDocument: { type: "GIN" } });
    expect(onHand(t.db, "example-lot")).toBe(8);
  });

  it("connects M08 to the tested forecasting, ordering and audit services", () => {
    const t = fixture();
    const forecast = new ForecastingService(t);
    const ordering = new OrderingService(t, t.audit);
    const reorder = new ReorderService(t, forecast, ordering, t.audit);
    const proposed = reorder.evaluateReorder(ctxs.managerA, listing)!;
    expect(proposed.suggestedQty).toBeGreaterThan(0);
    expect(reorder.reviewSuggestion(ctxs.managerA, proposed.id, { decision: "ACCEPT" }).draftOrderId).toEqual(expect.any(String));
  });

});

describe("I5 follow-up dashboard, proximity, reports and notices", () => {
  it("connects M12 to expiration and ordering and checks a recommendation produced by M08", () => {
    const t = fixture();
    stock(t, "2026-11-28");
    const expiration = new ExpirationService(t, new StockLedgerService(t, t.audit));
    const ordering = new OrderingService(t, t.audit);
    const order = ordering.draftOrder(ctxs.managerA, orderInput);
    const reorder = new ReorderService(t, new ForecastingService(t), ordering, t.audit);
    const recommendation = reorder.evaluateReorder(ctxs.managerA, listing)!;
    const dashboard = new DashboardService(t, expiration, ordering);
    expect(dashboard.getDashboard(ctxs.managerA)).toMatchObject({
      expiring: [expect.objectContaining({ lotId: "example-lot", bucket: "EXPIRED" })],
      pendingOrders: [{ orderId: order.id, status: "DRAFT" }],
      aiAlerts: [expect.objectContaining({ alertId: recommendation.id, type: "REORDER" })],
    });
  });

  it("connects M11 and M15 to tested M10 availability and reads documents through M13 reports", async () => {
    const t = fixture();
    t.db.prepare("UPDATE stores SET latitude = 40.8649, longitude = -74.1987 WHERE id = 'PH-A'").run();
    const expiration = new ExpirationService(t, new StockLedgerService(t, t.audit));
    const catalog = new PublicCatalogService(t, expiration);
    const proximity = new ProximityService(t, catalog);
    const customers = new CustomerService(t, catalog);
    const email = "customer@example.test";
    const { customerId } = await customers.registerCustomer({ email, password: "A long test password" });
    customers.verify(email, "654321");
    customers.subscribe(customerId, listing);
    expect(await proximity.nearby(EXAMPLE_MED, { zip: "07043" })).toEqual([]);
    stock(t);
    expect(await proximity.nearby(EXAMPLE_MED, { zip: "07043" })).toEqual([expect.objectContaining({ storeId: "PH-A" })]);
    expect(await customers.sendBackInStock()).toEqual({ sent: 1, failed: 0 });
    expect(await customers.sendBackInStock()).toEqual({ sent: 0, failed: 0 });
    expect((t.adapters.mail as StubMail).outbox[1]?.text).toBe("ExampleMed is back in stock at Pharmacy A.");
    expect(t.audit.exportReport(ctxs.managerA, { type: "STOCK_MOVEMENT", from: "2026-11-28", to: "2026-11-28" }))
      .toContain("0002-8215-01,ExampleMed,0,10,0,10");
  });
});
