import request from "supertest";
import { describe, expect, it } from "vitest";
import { count, EXAMPLE_MED, receiveStock, seedInventoryFixtures } from "./fixtures";
import { createTestApp } from "./helpers";

describe("T15 customer accounts and notices", () => {
  it("C1–C5: verifies email once, prevents duplicate subscriptions and repeat notices, and honors cancellation", async () => {
    const { app, ctx, db, mail } = createTestApp({ testPlanFixtures: true });
    try {
      seedInventoryFixtures(db);
      const credentials = { email: "customer@example.test", password: "A long test password" };
      const post = (path: string) => request(app).post(`/api/v1${path}`);
      const product = { storeProductId: `sp-PH-A-${EXAMPLE_MED}` };
      expect((await post("/subscriptions").send(product)).status).toBe(401);
      expect((await post("/customers/register").send(credentials)).status).toBe(201);
      expect(mail.outbox[0]?.text).toContain("654321");
      const verify = (code: string) => post("/customers/verify").send({ email: credentials.email, code });
      expect((await verify("000000")).status).toBe(400);
      expect((await post("/customers/login").send(credentials)).status).toBe(403);
      expect((await verify("654321")).status).toBe(200);
      expect((await verify("654321")).status).toBe(400);
      const login = await post("/customers/login").send(credentials);
      expect(login.status).toBe(200);
      const headers = { "X-Customer-Session": login.body.data.token };
      const subscribe = (storeProductId: string) => post("/subscriptions").set(headers).send({ storeProductId });
      expect((await subscribe(product.storeProductId)).status).toBe(201);
      expect((await subscribe(product.storeProductId)).status).toBe(409);
      expect(count(db, "subscriptions WHERE status = 'ACTIVE'")).toBe(1);

      // AVL-100: the receipt makes the product available. Polling the same committed stock replays that observation.
      receiveStock(db, "PH-A", [{ lotId: "notice-A", productId: EXAMPLE_MED, quantity: 5, expiresOn: "2027-01-01" }]);
      mail.failNext = true;
      expect(await ctx.customers.sendBackInStock()).toEqual({ sent: 0, failed: 1 });
      expect(await ctx.customers.sendBackInStock()).toEqual({ sent: 1, failed: 0 });
      expect(await ctx.customers.sendBackInStock()).toEqual({ sent: 0, failed: 0 });
      expect(mail.outbox[1]?.text).toBe("ExampleMed is back in stock at Pharmacy A.");

      const next = await subscribe(`sp-PH-B-${EXAMPLE_MED}`);
      expect(next.status).toBe(201);
      expect((await request(app).delete(`/api/v1/subscriptions/${next.body.data.id}`).set(headers)).status).toBe(200);
      // AVL-101: a second pharmacy receives the product after cancellation.
      receiveStock(db, "PH-B", [{ lotId: "notice-B", productId: EXAMPLE_MED, quantity: 5, expiresOn: "2027-01-01" }]);
      expect(await ctx.customers.sendBackInStock()).toEqual({ sent: 0, failed: 0 });
      expect(mail.outbox).toHaveLength(2);
    } finally {
      db.close();
    }
  });
});
