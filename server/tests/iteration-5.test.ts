import request from "supertest";
import { describe, expect, it } from "vitest";
import { addDays } from "../src/core/clock";
import { count, ctxs, EXAMPLE_MED, OTHER_MED, receiveStock, seedInventoryFixtures, SUP_01 } from "./fixtures";
import { bearer, createTestApp, signIn, TEST_NOW } from "./helpers";

const listing = `sp-PH-A-${EXAMPLE_MED}`;

function setup(quantity = 0) {
  const t = createTestApp({ testPlanFixtures: true });
  seedInventoryFixtures(t.db);
  t.db.prepare("UPDATE store_products SET reorder_target = 12 WHERE id = ?").run(listing);
  if (quantity) receiveStock(t.db, "PH-A", [{
    lotId: "a-lot", productId: EXAMPLE_MED, quantity, expiresOn: "2026-12-12",
  }]);
  return t;
}

describe("T09 forecasting", () => {
  function history() {
    const t = setup(60);
    for (let offset = -29; offset <= 0; offset++) {
      t.ctx.ledger.recordSale(ctxs.posA, {
        externalEventId: `forecast-${offset}`,
        soldAt: `${addDays(TEST_NOW.slice(0, 10), offset)}T15:00:00.000Z`,
        lines: [{ productId: EXAMPLE_MED, quantity: 2, unitPriceCents: 1250, taxCents: 0 }],
      });
    }
    return t;
  }

  it("C1 and C4: forecasts seven days and repeats the same value and metadata", () => {
    const { ctx } = history();
    const first = ctx.forecasting.forecast(ctxs.managerA, listing, 7);
    expect(first).toMatchObject({ horizonDays: 7, predictedUnits: 14, insufficientData: false, generatedAt: TEST_NOW });
    expect(ctx.forecasting.forecast(ctxs.managerA, listing, 7)).toEqual(first);
  });

  it("C2: forecasts the 30- and 90-day horizons", () => {
    const { ctx } = history();
    for (const days of [30, 90] as const) {
      expect(ctx.forecasting.forecast(ctxs.managerA, listing, days)).toMatchObject({ horizonDays: days, predictedUnits: days * 2 });
    }
  });

  it("C3: rejects a 14-day horizon", async () => {
    const { app } = setup();
    const token = await signIn(app, "manager.a", "Manager!234");
    const response = await request(app).get(`/api/v1/forecast/${listing}?days=14`).set(bearer(token));
    expect(response.status).toBe(400);
  });

  it("C5: uses a labeled fallback for a product without history", () => {
    const { ctx } = setup();
    expect(ctx.forecasting.forecast(ctxs.managerA, `sp-PH-A-${OTHER_MED}`, 7))
      .toMatchObject({ insufficientData: true, predictedUnits: 0, modelVersion: "baseline-0" });
  });
});

describe("T08 reorder recommendations", () => {
  it.each([[4, 8], [5, 7], [6, null]])("C1–C3: stock %i suggests %s units", (stock, qty) => {
    const { ctx, db } = setup(stock);
    const result = ctx.reorder.evaluateReorder(ctxs.managerA, listing);
    if (qty === null) expect(result).toBeNull();
    else expect(result).toMatchObject({ status: "PROPOSED", suggestedQty: qty });
    expect(count(db, "recommendations")).toBe(qty === null ? 0 : 1);
  });

  it("C4: repeat evaluation keeps one active suggestion", () => {
    const { ctx, db } = setup(4);
    const first = ctx.reorder.evaluateReorder(ctxs.managerA, listing);
    expect(ctx.reorder.evaluateReorder(ctxs.managerA, listing)).toEqual(first);
    expect(count(db, "recommendations WHERE status = 'PROPOSED'")).toBe(1);
  });

  it.each([
    [{ decision: "ACCEPT" }, 8], [{ decision: "EDIT", qty: 10 }, 10], [{ decision: "REJECT" }, null],
  ] as const)("C5: review %j creates a draft only when accepted", (decision, qty) => {
    const { ctx, db } = setup(4);
    const proposed = ctx.reorder.evaluateReorder(ctxs.managerA, listing)!;
    const reviewed = ctx.reorder.reviewSuggestion(ctxs.managerA, proposed.id, decision);
    const draft = db.prepare(`
      SELECT o.status, l.qty FROM purchase_orders o JOIN purchase_order_lines l ON l.order_id = o.id
      WHERE o.source_recommendation_id = ?
    `).get(proposed.id);
    if (qty === null) {
      expect(draft).toBeUndefined();
      expect(reviewed.draftOrderId).toBeNull();
    } else {
      expect(draft).toEqual({ status: "DRAFT", qty });
      expect(reviewed.draftOrderId).toEqual(expect.any(String));
    }
    expect(count(db, "grns")).toBe(1);
    expect(count(db, "gins")).toBe(0);
  });
});

describe("T08 unusual inventory activity", () => {
  it("C7: uses the pharmacy-local day, requires more than three times the prior average, and counts replays once", () => {
    const { ctx, db, clock } = setup(60);
    const now = "2026-11-30T02:00:00.000Z"; // November 29 in New York.
    clock.set(now);
    const sale = (externalEventId: string, quantity: number) => ctx.ledger.recordSale(ctxs.posA, {
      externalEventId, soldAt: now,
      lines: [{ productId: EXAMPLE_MED, quantity, unitPriceCents: 1250, taxCents: 0 }],
    });
    const currentWarning = () => db.prepare(`
      SELECT reason FROM recommendations WHERE store_product_id = ? AND activity_date = '2026-11-29'
    `).all(listing);
    sale("movement-boundary", 6);
    ctx.reorder.evaluateInventoryActivity(ctxs.managerA, listing);
    expect(currentWarning()).toEqual([]);

    sale("movement-above-boundary", 1);
    sale("movement-above-boundary", 1);
    ctx.reorder.evaluateInventoryActivity(ctxs.managerA, listing);
    ctx.reorder.evaluateInventoryActivity(ctxs.managerA, listing);
    expect(currentWarning()).toEqual([{
      reason: "7 units received or issued on 2026-11-29 · Prior 30-day average: 2.0 units/day",
    }]);
  });

  it.each([5, 6])("C6: applies the five-unit minimum with no history (%i units received)", (quantity) => {
    const { ctx, db } = setup(quantity);
    ctx.reorder.evaluateInventoryActivity(ctxs.managerA, listing);
    expect(count(db, "recommendations WHERE kind = 'UNUSUAL_ACTIVITY'")).toBe(quantity > 5 ? 1 : 0);
  });
});

describe("T10 public medication search", () => {
  it("C1 and C2: matches brand, generic and NDC with price and public fields only", () => {
    const { ctx } = setup(7);
    for (const q of ["ExampleMed", "examplezole", "0002-8215-01"]) {
      const rows = ctx.publicCatalog.searchProducts({ q });
      expect(rows).toEqual([{
        productId: EXAMPLE_MED, name: "ExampleMed", genericName: "examplezole", strength: "10 mg",
        dosageForm: "Tablet", cashPrice: "12.50", availability: "In Stock",
        pricingNote: expect.any(String), genericAlternatives: [],
      }]);
    }
  });

  it("C3 and C4: omits missing and inactive products", () => {
    const { ctx, db } = setup(7);
    db.prepare("UPDATE products SET active = 0, brand_name = 'OldMed' WHERE id = ?").run(OTHER_MED);
    for (const q of ["missing", "OldMed"]) expect(ctx.publicCatalog.searchProducts({ q })).toEqual([]);
  });

  it("C5: suppresses stock availability for a Schedule II product", () => {
    const { ctx, db } = setup(7);
    db.prepare("UPDATE products SET schedule_class = 'II', brand_name = 'ControlledMed' WHERE id = ?").run(EXAMPLE_MED);
    expect(ctx.publicCatalog.searchProducts({ q: "ControlledMed" })).toEqual([
      expect.objectContaining({ availability: "Contact pharmacy for availability" }),
    ]);
    expect(ctx.publicCatalog.storesWithStock(EXAMPLE_MED)).toEqual([]);
  });
});

describe("T12 staff dashboard", () => {
  function dashboardData() {
    const t = setup(4);
    receiveStock(t.db, "PH-B", [{ lotId: "b-lot", productId: OTHER_MED, quantity: 4, expiresOn: "2026-12-28" }]);
    const draft = (context: typeof ctxs.managerA, productId: string) => t.ctx.ordering.draftOrder(context, {
      supplierId: SUP_01, lines: [{ productId, quantity: 2 }],
    }).id;
    t.db.prepare("UPDATE store_products SET low_stock_threshold = 0 WHERE id IN (?, ?)")
      .run(`sp-PH-A-${OTHER_MED}`, `sp-PH-B-${EXAMPLE_MED}`);
    t.db.prepare("UPDATE store_products SET active = 0 WHERE id IN (?, ?)")
      .run(`sp-PH-A-${OTHER_MED}`, `sp-PH-B-${EXAMPLE_MED}`);
    return { ...t, orderA: draft(ctxs.managerA, EXAMPLE_MED), orderB: draft(ctxs.managerB, OTHER_MED) };
  }

  it("C1 and C2: each manager sees only their own pharmacy's categories", () => {
    const { ctx, orderA, orderB } = dashboardData();
    for (const [context, productId, lotId, orderId] of [
      [ctxs.managerA, EXAMPLE_MED, "a-lot", orderA], [ctxs.managerB, OTHER_MED, "b-lot", orderB],
    ] as const) {
      const summary = ctx.dashboard.getDashboard(context);
      expect(summary.lowStock).toEqual([expect.objectContaining({ productId, sellableQty: 4, lowStockThreshold: 5 })]);
      expect(summary.expiring.map((row) => row.lotId)).toEqual([lotId]);
      expect(summary.pendingOrders.map((row) => row.orderId)).toEqual([orderId]);
    }
  });

  it("C3: blocks a manager from requesting the other pharmacy's dashboard", async () => {
    const { app } = dashboardData();
    const token = await signIn(app, "manager.a", "Manager!234");
    const response = await request(app).get("/api/v1/stores/PH-B/dashboard").set(bearer(token));
    expect(response.status).toBe(403);
    expect(response.body).not.toHaveProperty("data");
  });

  it("C4: repeat reads do not change documents or alerts", () => {
    const { ctx, db } = dashboardData();
    const snapshot = () => ["grns", "gins", "alerts", "purchase_orders"].map((table) => count(db, table));
    const before = snapshot();
    const first = ctx.dashboard.getDashboard(ctxs.managerA);
    expect(snapshot()).toEqual(before);
    expect(ctx.dashboard.getDashboard(ctxs.managerA)).toEqual(first);
    expect(snapshot()).toEqual(before);
  });
});
