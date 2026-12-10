import request from "supertest";
import { describe, expect, it } from "vitest";
import { count, ctxs, EXAMPLE_MED, receiveStock, seedInventoryFixtures } from "./fixtures";
import { bearer, createTestApp, signIn, TEST_NOW } from "./helpers";

describe("T13 reports and audit", () => {
  it("C1–C5: links success to documents, reconciles totals, scopes reports and escapes formula-like names", async () => {
    const { app, db } = createTestApp({ testPlanFixtures: true });
    try {
      seedInventoryFixtures(db);
      receiveStock(db, "PH-A", [{ lotId: "report-lot", productId: EXAMPLE_MED, quantity: 10, expiresOn: "2027-01-01" }]);
      const headers = bearer(await signIn(app, "manager.a", "Manager!234"));
      const sell = (externalEventId: string, quantity: number) => request(app).post("/api/v1/stores/PH-A/sales-events")
        .set(headers).send({ externalEventId, soldAt: TEST_NOW,
          lines: [{ productId: EXAMPLE_MED, quantity, unitPriceCents: 1250, taxCents: 0 }] });
      const successfulAudits = () => count(db, "audit_events WHERE entity_id IN (SELECT id FROM sales_invoices)");
      expect((await sell("report-sale", 3)).status).toBe(200);
      expect(successfulAudits()).toBe(1);
      expect((await sell("report-rejected", 8)).status).toBe(409);
      db.exec("CREATE TRIGGER test_audit_failure BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'forced test rollback'); END");
      expect((await sell("report-rollback", 1)).status).toBe(500);
      expect(successfulAudits()).toBe(1);
      expect(count(db, "gins")).toBe(1);
      const report = (store: string, type: string, from = "2026-11-28") => request(app).get(`/api/v1/stores/${store}/reports`)
        .set(headers).query({ type, from, to: "2026-11-28" });
      const result = await report("PH-A", "STOCK_MOVEMENT");
      expect(result.status).toBe(200);
      expect(result.headers["content-disposition"]).toContain(".csv");
      expect(result.text).toContain("0002-8215-01,ExampleMed,0,10,3,7");
      expect((await report("PH-B", "STOCK_MOVEMENT")).status).toBe(403);
      expect((await report("PH-A", "STOCK_MOVEMENT", "2026-11-29")).status).toBe(400);
      db.prepare("UPDATE products SET brand_name = '=1+1' WHERE id = ?").run(EXAMPLE_MED);
      expect((await report("PH-A", "INVENTORY_VALUE")).text).toContain("0002-8215-01,'=1+1,0,7,12.50,87.50");
      expect((await report("PH-A", "EXPIRATION_LOSS")).text).toContain("Loss (USD)");
      expect((await report("PH-A", "FORECAST_ACCURACY")).text).toContain("Absolute error");
    } finally {
      db.close();
    }
  });
});

it("reports recorded expiration loss and compares only completed forecasts with actual sales", async () => {
  const { ctx, app, db, clock } = createTestApp({ testPlanFixtures: true });
  try {
    seedInventoryFixtures(db);
    receiveStock(db, "PH-A", [
      { lotId: "expired-report-lot", productId: EXAMPLE_MED, quantity: 5, expiresOn: "2026-11-27" },
      { lotId: "fresh-report-lot", productId: EXAMPLE_MED, quantity: 10, expiresOn: "2027-01-01" },
    ]);
    let headers = bearer(await signIn(app, "manager.a", "Manager!234"));
    const report = (type: string, to = "2026-11-28") => request(app).get("/api/v1/stores/PH-A/reports")
      .set(headers).query({ type, from: "2026-11-01", to });
    const loss = ctx.ledger.createGIN(ctxs.managerA, {
      source: "SUPPLIER_RETURN", reason: "Expired and fresh stock returned together",
      lines: [{ lotId: "expired-report-lot", quantity: 2 }, { lotId: "fresh-report-lot", quantity: 1 }],
    });
    expect(loss.lostValueCents).toBe(1200);
    expect((await report("EXPIRATION_LOSS")).text).toContain(
      `2026-11-28,${loss.number},SUPPLIER_RETURN,Expired and fresh stock returned together,8.00`,
    );

    const recorded = await request(app).post("/api/v1/stores/PH-A/sales-events").set(headers).send({
      externalEventId: "accuracy-sale", soldAt: TEST_NOW,
      lines: [{ productId: EXAMPLE_MED, quantity: 2, unitPriceCents: 1250, taxCents: 0 }],
    });
    expect(recorded.status).toBe(200);
    const addForecast = db.prepare(`
      INSERT INTO forecasts (id, store_product_id, horizon_days, predicted_units, model_version, generated_at)
      VALUES (?, ?, 7, 3, 'baseline-0', ?)
    `);
    addForecast.run("forecast-completed", `sp-PH-A-${EXAMPLE_MED}`, "2026-11-21T17:00:00.000Z");
    addForecast.run("forecast-open", `sp-PH-A-${EXAMPLE_MED}`, TEST_NOW);
    clock.set("2026-11-29T17:00:00.000Z");
    headers = bearer(await signIn(app, "manager.a", "Manager!234"));
    const accuracy = (await report("FORECAST_ACCURACY", "2026-12-05")).text;
    expect(accuracy).toContain("ExampleMed,2026-11-21,2026-11-28,baseline-0,3,2,1,50.00");
    expect(accuracy).not.toContain("2026-12-05");
  } finally {
    db.close();
  }
});
