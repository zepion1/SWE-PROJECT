import request from "supertest";
import { expect, it } from "vitest";
import { count, EXAMPLE_MED, OTHER_MED, receiveStock, seedInventoryFixtures, SUP_01 } from "./fixtures";
import { bearer, createTestApp, signIn, T01, TEST_NOW } from "./helpers";

it("T18: receives, sells, corrects, blocks expiry, approves reorder, searches, synchronizes once and reports", async () => {
  const { app, db } = createTestApp({ testPlanFixtures: true });
  try {
    seedInventoryFixtures(db);
    db.prepare("UPDATE stores SET latitude = ?, longitude = ? WHERE id = ?").run(40.8649, -74.1987, "PH-A");
    db.prepare("UPDATE stores SET latitude = ?, longitude = ? WHERE id = ?").run(40.8784, -74.1426, "PH-B");
    db.prepare("UPDATE store_products SET reorder_point = 8 WHERE store_id = 'PH-A' AND product_id = ?").run(EXAMPLE_MED);
    receiveStock(db, "PH-A", [{ lotId: "acceptance-expired", productId: OTHER_MED, quantity: 1, expiresOn: "2026-11-27" }]);
    receiveStock(db, "PH-B", [{ lotId: "acceptance-other-store", productId: EXAMPLE_MED, quantity: 5, expiresOn: "2027-01-01" }]);

    const tech = bearer(await signIn(app, T01.username, T01.password));
    const manager = bearer(await signIn(app, "manager.a", "Manager!234"));
    const get = (path: string, headers = manager) => request(app).get(`/api/v1${path}`).set(headers);
    const post = (path: string, headers = manager) => request(app).post(`/api/v1${path}`).set(headers);
    expect((await get("/auth/me", tech)).body.data).toMatchObject({ pharmacyId: "PH-A", role: "TECHNICIAN" });
    expect((await get("/stores/PH-B/reports", tech)).status).toBe(403);

    const draft = await post("/orders").send({ supplierId: SUP_01, lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 400 }] });
    expect(draft.status).toBe(201);
    const order = draft.body.data.id;
    expect((await post(`/orders/${order}/approve`)).status).toBe(200);
    expect((await post(`/orders/${order}/send`)).status).toBe(200);
    const invoice = await post(`/orders/${order}/purchase-invoices`).send({ number: "PI-100", invoiceDate: "2026-11-28",
      lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 400 }] });
    expect(invoice.status).toBe(201);
    const delivery = await post("/stores/PH-A/delivery-checks", tech).set("Idempotency-Key", "PO-100").send({
      purchaseOrderId: order, purchaseInvoiceId: invoice.body.data.id,
      entries: [{ ndc: "0002-8215-01", lotNumber: "LOT-100", expiresOn: "2027-01-01", physicalQuantity: 10 }],
    });
    expect(delivery.status).toBe(201);
    const stock = () => db.prepare("SELECT on_hand AS units, lot_id AS lotId FROM lot_stock WHERE store_id = 'PH-A' AND product_id = ?")
      .get(EXAMPLE_MED) as { units: number; lotId: string };
    expect(stock().units).toBe(10);
    expect(count(db, "grns WHERE purchase_order_id = ?", order)).toBe(1);

    const sale = (externalEventId: string, productId = EXAMPLE_MED) => ({ externalEventId, soldAt: TEST_NOW,
      lines: [{ productId, quantity: 1, unitPriceCents: 1250, taxCents: 0 }] });
    expect((await post("/stores/PH-A/sales-events", tech).send(sale("acceptance-online"))).body.data.status).toBe("ACCEPTED");
    const correction = await post("/adjustments", tech).send({
      lotId: stock().lotId, countedQuantity: 8, reasonCode: "DAMAGED", explanation: "damaged unit",
    });
    expect(correction.status).toBe(201);
    const adjustment = correction.body.data;
    const approved = await post(`/adjustments/${adjustment.id}/approve`).send({ decision: "APPROVE", expectedVersion: adjustment.version });
    expect(approved.body.data.resultingDocument.type).toBe("GIN");
    expect(stock().units).toBe(8);
    expect(count(db, "gins WHERE store_id = 'PH-A'")).toBe(2);

    const expired = await post("/stores/PH-A/sales-events", tech).send(sale("acceptance-expired", OTHER_MED));
    expect(expired.body.error.code).toBe("EXPIRED_LOT");
    const recommendations = await post("/stores/PH-A/recommendations/refresh");
    const suggestion = recommendations.body.data.find((row: { kind: string; storeProductId: string }) => row.kind === "REORDER" && row.storeProductId === `sp-PH-A-${EXAMPLE_MED}`);
    expect(suggestion).toBeDefined();
    expect((await post(`/recommendations/${suggestion.id}/review`).send({ decision: "ACCEPT" })).status).toBe(200);
    const reorder = db.prepare("SELECT id FROM purchase_orders WHERE source_recommendation_id = ?").get(suggestion.id) as { id: string };
    expect((await post(`/orders/${reorder.id}/approve`)).status).toBe(200);
    expect(count(db, "audit_events WHERE entity_id = ?", reorder.id)).toBeGreaterThanOrEqual(2);

    const search = await request(app).get("/api/v1/public/search").query({ q: "ExampleMed" });
    expect(search.body.data).toEqual([expect.objectContaining({ productId: EXAMPLE_MED, availability: "In Stock", cashPrice: "12.50" })]);
    expect(search.body.data[0]).not.toHaveProperty("quantity");
    const nearby = await request(app).get("/api/v1/public/nearby").query({ productId: EXAMPLE_MED, zip: "07043" });
    expect(nearby.body.data).toEqual([
      expect.objectContaining({ storeId: "PH-A", directionsUrl: expect.stringContaining("destination=") }),
      expect.objectContaining({ storeId: "PH-B", directionsUrl: expect.stringContaining("destination=") }),
    ]);

    const sync = () => post("/stores/PH-A/sync/events", tech).send(sale("acceptance-offline"));
    expect((await sync()).body.data.status).toBe("ACCEPTED");
    expect((await sync()).body.data.status).toBe("ALREADY_PROCESSED");
    const report = await get("/stores/PH-A/reports").query({ type: "STOCK_MOVEMENT", from: "2026-11-28", to: "2026-11-28" });
    expect(report.text).toContain("0002-8215-01,ExampleMed,0,10,3,7");
    expect(stock().units).toBe(7);
  } finally {
    db.close();
  }
});
