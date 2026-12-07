import request from "supertest";
import { describe, expect, it } from "vitest";
import { count, ctxs, EXAMPLE_MED, onHand, receiveStock, seedInventoryFixtures } from "./fixtures";
import { bearer, createTestApp, signIn, T01, TEST_NOW } from "./helpers";

const lots = [
  { lotId: "before", productId: EXAMPLE_MED, expiresOn: "2026-11-27", quantity: 5 },
  { lotId: "today", productId: EXAMPLE_MED, expiresOn: "2026-11-28", quantity: 5 },
  { lotId: "after", productId: EXAMPLE_MED, expiresOn: "2026-11-29", quantity: 5 },
];
function fixture() {
  const t = createTestApp({ testPlanFixtures: true });
  seedInventoryFixtures(t.db);
  return t;
}

describe("T06 expiration", () => {
  it.each([
    ["C1", lots[0]!, "EXPIRED"],
    ["C2", lots[1]!, "EXPIRED"],
    ["C3", lots[2]!, "ACTIVE"],
  ])("%s classifies the lot against the pharmacy-local date", (_, lot, status) => {
    const t = fixture();
    receiveStock(t.db, "PH-A", [lot]);
    const [view] = t.ctx.expiration.listExpiring(ctxs.techA, 30);
    expect(view).toMatchObject({ lotId: lot.lotId, status });
    expect(t.ctx.expiration.recommendFefo(ctxs.techA, EXAMPLE_MED)).toHaveLength(status === "ACTIVE" ? 1 : 0);
    if (lot.lotId === "today") {
      t.clock.set("2026-11-28T04:59:59Z");
      expect(t.ctx.expiration.listExpiring(ctxs.techA, 30)[0]?.status).toBe("ACTIVE");
      t.clock.set("2026-11-28T05:00:00Z");
      expect(t.ctx.expiration.listExpiring(ctxs.techA, 30)[0]?.status).toBe("EXPIRED");
    }
  });

  it("C4 keeps one alert per lot, threshold, and local date after rerun", () => {
    const t = fixture();
    receiveStock(t.db, "PH-A", lots);
    expect(t.ctx.expiration.runDailyAlerts("PH-A", "2026-11-28")).toEqual({ created: 3, existing: 0 });
    expect(t.ctx.expiration.runDailyAlerts("PH-A", "2026-11-28")).toEqual({ created: 0, existing: 3 });
    expect(count(t.db, "alerts WHERE store_id = 'PH-A' AND alert_date = '2026-11-28'")).toBe(3);
    expect(t.ctx.expiration.listDailyAlerts(ctxs.managerB)).toEqual([]);
  });

  it("C5 blocks expired lots at the ledger and sells from the unexpired lot", () => {
    for (const lot of lots) {
      const t = fixture();
      receiveStock(t.db, "PH-A", [lot]);
      const sale = () => t.ctx.ledger.recordSale(ctxs.posA, { externalEventId: "expiry-sale", soldAt: TEST_NOW,
        lines: [{ productId: EXAMPLE_MED, quantity: 1, unitPriceCents: 1250, taxCents: 0 }] });
      if (lot.lotId === "after") {
        expect(sale().allocations).toEqual([{ lotId: lot.lotId, productId: EXAMPLE_MED, quantity: 1 }]);
        expect(onHand(t.db, lot.lotId)).toBe(4);
      } else {
        expect(sale).toThrow(expect.objectContaining({ code: "EXPIRED_LOT" }));
        expect(count(t.db, "gins")).toBe(0);
        expect(onHand(t.db, lot.lotId)).toBe(5);
      }
      t.db.close();
    }
  });

  it("records expired disposal and unexpired supplier return, and rejects a removal above stock", async () => {
    const t = fixture();
    receiveStock(t.db, "PH-A", lots);
    const staff = bearer(await signIn(t.app, T01.username, T01.password));
    const remove = (lotId: string, quantity: number, source: string, reason?: string) =>
      request(t.app).post("/api/v1/stores/PH-A/inventory-issues").set(staff).send({ lotId, quantity, source, reason });
    expect((await remove("before", 6, "DISPOSAL", "Expired")).status).toBe(409);
    expect(count(t.db, "gins")).toBe(0);
    expect((await remove("before", 2, "DISPOSAL")).status).toBe(400);
    expect(count(t.db, "gins")).toBe(0);
    const disposal = await remove("before", 2, "DISPOSAL", "Expired packaging quarantined");
    expect((await remove("after", 1, "SUPPLIER_RETURN")).status).toBe(400);
    expect((await remove("after", 1, "DISPOSAL")).status).toBe(400);
    const returned = await remove("after", 1, "SUPPLIER_RETURN", "Recorded by staff");
    expect(disposal.status).toBe(201);
    expect(returned.status).toBe(201);
    expect(disposal.body.data).toMatchObject({ lostValueCents: 800 });
    expect(t.db.prepare("SELECT reason FROM gins WHERE id = ?").get(disposal.body.data.ginId)).toEqual({ reason: "Expired packaging quarantined" });
    expect(returned.body.data).toMatchObject({ lostValueCents: 400 });
    expect(onHand(t.db, "before")).toBe(3);
    expect(onHand(t.db, "after")).toBe(4);
    expect(count(t.db, "audit_events WHERE action = 'STOCK_REMOVED'")).toBe(2);
  });
});
