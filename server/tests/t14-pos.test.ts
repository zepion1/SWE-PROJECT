import request from "supertest";
import { describe, expect, it } from "vitest";
import { count, EXAMPLE_MED, onHand, receiveStock, seedInventoryFixtures } from "./fixtures";
import { bearer, createTestApp, signIn, T01, TEST_NOW } from "./helpers";

async function fixture() {
  const t = createTestApp({ testPlanFixtures: true });
  seedInventoryFixtures(t.db);
  receiveStock(t.db, "PH-A", [{ lotId: "sale-lot", productId: EXAMPLE_MED, quantity: 5, expiresOn: "2027-01-01" }]);
  const staff = bearer(await signIn(t.app, T01.username, T01.password));
  return {
    ...t, staff,
    post(path: string, id: string, quantity = 1, headers: Record<string, string> = staff) {
      return request(t.app).post(`/api/v1/stores/${path}`).set(headers).send({
        externalEventId: id, soldAt: TEST_NOW,
        lines: [{ productId: EXAMPLE_MED, quantity, unitPriceCents: 1250, taxCents: 0 }],
      });
    },
  };
}

function documents(t: Awaited<ReturnType<typeof fixture>>, expected: number, remaining: number) {
  expect(count(t.db, "sales_invoices")).toBe(expected);
  expect(count(t.db, "gins WHERE source = 'SALE'")).toBe(expected);
  expect(onHand(t.db, "sale-lot")).toBe(remaining);
}

describe("T14 checkout and offline synchronization", () => {
  it("C1 posts one sale and returns its original documents on replay", async () => {
    const t = await fixture();
    const catalog = await request(t.app).get("/api/v1/checkout/products").set(t.staff);
    expect(catalog.body.data).toContainEqual(expect.objectContaining({ id: EXAMPLE_MED, unitPriceCents: 1250 }));
    const first = await t.post("PH-A/sales-events", "EVT-100");
    const retry = await t.post("PH-A/sales-events", "EVT-100");
    expect(first.status).toBe(200);
    expect(first.body.data.status).toBe("ACCEPTED");
    expect(retry.body.data).toEqual({ status: "ALREADY_PROCESSED", results: [{ ...first.body.data.results[0], replayed: true }] });
    documents(t, 1, 4);
  });

  it("C3 records an offline sale when the browser submits it", async () => {
    const t = await fixture();
    documents(t, 0, 5);
    expect((await t.post("PH-A/sync/events", "EVT-OFFLINE")).body.data.status).toBe("ACCEPTED");
    documents(t, 1, 4);
  });

  it("C4 returns the prior result when the browser retries after a lost reply", async () => {
    const t = await fixture();
    const ignored = await t.post("PH-A/sync/events", "EVT-LOST");
    expect(ignored.status).toBe(200);
    documents(t, 1, 4);
    const retry = await t.post("PH-A/sync/events", "EVT-LOST");
    expect(retry.body.data).toEqual({ status: "ALREADY_PROCESSED", results: [{ ...ignored.body.data.results[0], replayed: true }] });
    documents(t, 1, 4);
  });

  it("C5 records an unpostable offline sale and shows it only at its pharmacy", async () => {
    const t = await fixture();
    const first = await t.post("PH-A/sync/events", "EVT-CONFLICT", 6);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ status: "CONFLICT", conflict: { externalEventId: "EVT-CONFLICT", code: "INSUFFICIENT_STOCK" } });
    expect((await t.post("PH-A/sync/events", "EVT-CONFLICT", 6)).body.data).toEqual(first.body.data);
    expect(count(t.db, "synchronization_conflicts")).toBe(1);
    documents(t, 0, 5);
    const list = (headers: Record<string, string>) => request(t.app).get("/api/v1/sync/conflicts").set(headers);
    expect((await list(t.staff)).body.data).toEqual([first.body.data.conflict]);
    expect((await list(bearer(await signIn(t.app, "manager.b", "Manager!234")))).body.data).toEqual([]);
  });

  it("C6 rejects an online sale immediately when there is insufficient stock", async () => {
    const t = await fixture();
    const result = await t.post("PH-A/sales-events", "EVT-ONLINE-REJECTED", 6);
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe("INSUFFICIENT_STOCK");
    expect(count(t.db, "synchronization_conflicts")).toBe(0);
    documents(t, 0, 5);
  });

  it("C7 requires an authorized session at the pharmacy for checkout and sync", async () => {
    const t = await fixture();
    for (const path of ["sales-events", "sync/events"]) {
      expect((await t.post(`PH-A/${path}`, "EVT-UNAUTH", 1, {})).status).toBe(401);
      expect((await t.post(`PH-B/${path}`, "EVT-OTHER")).status).toBe(403);
    }
    documents(t, 0, 5);
  });
});
