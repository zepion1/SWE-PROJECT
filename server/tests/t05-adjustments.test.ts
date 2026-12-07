import request from "supertest";
import { describe, expect, it } from "vitest";
import { count, ctxs, EXAMPLE_MED, onHand, receiveStock, seedInventoryFixtures } from "./fixtures";
import { bearer, createTestApp, signIn, T01 } from "./helpers";

async function fixture() {
  const t = createTestApp({ testPlanFixtures: true });
  seedInventoryFixtures(t.db);
  receiveStock(t.db, "PH-A", [{ lotId: "count-lot", productId: EXAMPLE_MED, quantity: 8, expiresOn: "2027-01-01" }]);
  const tech = bearer(await signIn(t.app, T01.username, T01.password));
  const manager = bearer(await signIn(t.app, "manager.a", "Manager!234"));
  return {
    ...t, tech, manager,
    submit: (countedQuantity: number, explanation = "Cycle count", reasonCode = "MISCOUNT", headers = tech) =>
      request(t.app).post("/api/v1/adjustments").set(headers)
        .send({ lotId: "count-lot", countedQuantity, reasonCode, explanation }),
    review: (id: string, headers = manager, expectedVersion = 1, decision = "APPROVE") =>
      request(t.app).post(`/api/v1/adjustments/${id}/approve`).set(headers).send({ decision, expectedVersion }),
  };
}

describe("T05 count corrections", () => {
  it.each([
    ["C1", 10, "late shipment", "FOUND", "GRN"],
    ["C3", 6, "damaged units", "DAMAGED", "GIN"],
  ])("%s posts one %s-count correction on approval", async (_, quantity, explanation, reason, type) => {
    const t = await fixture();
    const submitted = await t.submit(quantity, explanation, reason);
    expect(submitted.status).toBe(201);
    expect(submitted.body.data).toMatchObject({ status: "PENDING", calculatedQuantity: 8, countedQuantity: quantity });
    expect(onHand(t.db, "count-lot")).toBe(8);
    const id = submitted.body.data.id;
    const reviewed = await t.review(id);
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.data).toMatchObject({ status: "APPROVED", version: 2, resultingDocument: { type } });
    const lines = type === "GRN" ? "grn_lines" : "gin_lines";
    const fk = type === "GRN" ? "grn_id" : "gin_id";
    expect(t.db.prepare(`SELECT quantity FROM ${lines} WHERE ${fk} = ?`).all(reviewed.body.data.resultingDocument.id))
      .toEqual([{ quantity: 2 }]);
    expect(onHand(t.db, "count-lot")).toBe(quantity);
    expect(count(t.db, "audit_events WHERE action = 'ADJUSTMENT_APPROVED' AND entity_id = ?", id)).toBe(1);
    expect((await t.review(id)).status).toBe(409);
  });

  it("C2 keeps the count but creates no correction request or document", async () => {
    const t = await fixture();
    const result = await t.submit(8);
    expect(result.status).toBe(201);
    expect(result.body.data).toBeNull();
    expect(count(t.db, "physical_counts WHERE counted_quantity = 8")).toBe(1);
    expect(count(t.db, "adjustment_requests")).toBe(0);
    expect(count(t.db, "grns WHERE source = 'CORRECTION'")).toBe(0);
    expect(count(t.db, "gins")).toBe(0);
    expect(onHand(t.db, "count-lot")).toBe(8);
  });

  it("C4 rejects a blank reason", async () => {
    const t = await fixture();
    expect((await t.submit(10, " ", "MISCOUNT", t.manager)).status).toBe(400);
    expect(count(t.db, "adjustment_requests")).toBe(0);
    expect(count(t.db, "grns WHERE source = 'CORRECTION'")).toBe(0);
  });

  it("C5 denies technician approval and leaves the request pending", async () => {
    const t = await fixture();
    const { body } = await t.submit(10);
    expect((await t.review(body.data.id, t.tech)).status).toBe(403);
    expect(count(t.db, "adjustment_requests WHERE status = 'PENDING'")).toBe(1);
    expect(count(t.db, "grns WHERE source = 'CORRECTION'")).toBe(0);
  });

  it("D06 denies self-review, and a stale stock count cannot overwrite a newer movement", async () => {
    const t = await fixture();
    const managerRequest = await t.submit(10, "Found units", "FOUND", t.manager);
    expect((await t.review(managerRequest.body.data.id)).status).toBe(403);
    const techRequest = await t.submit(10);
    const id = techRequest.body.data.id;
    expect((await t.review(id, t.manager, 2)).status).toBe(409);
    t.ctx.ledger.createGIN(ctxs.techA, { source: "SUPPLIER_RETURN", reason: "Return",
      lines: [{ lotId: "count-lot", quantity: 1 }] });
    expect((await t.review(id)).status).toBe(409);
    expect((await t.review(id, t.manager, 1, "REJECT")).body.data.status).toBe("REJECTED");
    expect(onHand(t.db, "count-lot")).toBe(7);
    expect(count(t.db, "grns WHERE source = 'CORRECTION'")).toBe(0);
  });
});
