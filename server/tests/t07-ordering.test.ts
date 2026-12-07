import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import type { StubSupplier } from "../src/adapters/stubs";
import { AppError } from "../src/core/errors";
import { serviceContext } from "../src/core/request-context";
import { count, ctxs, EXAMPLE_MED, onHand, OTHER_MED, receiveDelivery, seedInventoryFixtures, SUP_01 } from "./fixtures";
import { bearer, createTestApp, signIn, T01 } from "./helpers";

type TestApp = ReturnType<typeof createTestApp>;

/** Test Plan T07 fixtures: order PO-100 for 10 units at $4.00; invoice PI-100 for $40.00. */
const PI_100 = { number: "PI-100", invoiceDate: "2026-11-27", lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 400 }] };

describe("T07 M07 Suppliers and Purchase Orders", () => {
  let t: TestApp;
  let manager: string;
  let tech: string;
  let supplier: StubSupplier;
  let po100: string;

  beforeEach(async () => {
    t = createTestApp({ testPlanFixtures: true });
    seedInventoryFixtures(t.db);
    supplier = t.adapters.supplier as StubSupplier;
    manager = await signIn(t.app, "manager.a", "Manager!234");
    tech = await signIn(t.app, T01.username, T01.password);
    const draft = await api("post", "/orders").send({ supplierId: SUP_01, lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 400 }] });
    expect(draft.status).toBe(201);
    po100 = draft.body.data.id;
    t.db.prepare("UPDATE purchase_orders SET number = 'PO-100' WHERE id = ?").run(po100);
  });

  function api(method: "get" | "post" | "patch", path: string, token = manager) {
    return request(t.app)[method](`/api/v1${path}`).set(bearer(token));
  }
  const order = async (token = manager) => (await api("get", `/orders/${po100}`, token)).body.data;
  const approveAndSend = async () => {
    expect((await api("post", `/orders/${po100}/approve`)).status).toBe(200);
    expect((await api("post", `/orders/${po100}/send`)).status).toBe(200);
  };
  const linkPi100 = async () => {
    const res = await api("post", `/orders/${po100}/purchase-invoices`).send(PI_100);
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  };

  it("drafts PO-100 for 10 units at $4.00", async () => {
    expect(await order()).toMatchObject({
      number: "PO-100",
      storeId: "PH-A",
      supplierName: "Supplier One",
      status: "DRAFT",
      totalCents: 4000,
      lines: [{ productId: EXAMPLE_MED, ndc: "0002-8215-01", productName: "ExampleMed 10 mg", quantity: 10, unitPriceCents: 400, receivedQuantity: 0 }],
      invoices: [],
    });
    expect(count(t.db, "audit_events WHERE action = 'ORDER_DRAFTED' AND entity_id = ?", po100)).toBe(1);
  });

  it("T07 C1 / D09: dispatching unapproved PO-100 is denied and the supplier adapter is not called", async () => {
    const res = await api("post", `/orders/${po100}/send`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
    expect(supplier.sent).toHaveLength(0);
    expect((await order()).status).toBe("DRAFT");
  });

  it("T07 C2: approve then dispatch: the order is sent and the adapter is called once", async () => {
    const approved = await api("post", `/orders/${po100}/approve`);
    expect(approved.body.data).toMatchObject({ status: "APPROVED", approvedAt: expect.any(String) });
    const sent = await api("post", `/orders/${po100}/send`);
    expect(sent.status).toBe(200);
    expect(sent.body.data).toMatchObject({ status: "SENT", supplierConfirmation: `CONF-${po100}`, sentAt: expect.any(String) });
    expect(supplier.sent).toEqual([{ orderId: po100, idempotencyKey: po100 }]);

    expect((await api("post", `/orders/${po100}/send`)).status).toBe(409); // already sent
    expect(supplier.sent).toHaveLength(1);
    const actions = t.db.prepare("SELECT action FROM audit_events WHERE entity_id = ? ORDER BY at, rowid").all(po100) as { action: string }[];
    expect(actions.map((a) => a.action)).toEqual(["ORDER_DRAFTED", "ORDER_APPROVED", "ORDER_SENT"]);
  });

  it("T07 C3 and C6: accepts a partial invoice and rejects cumulative overbilling", async () => {
    await approveAndSend();
    const link = (number: string, quantity: number) => api("post", `/orders/${po100}/purchase-invoices`)
      .send({ ...PI_100, number, lines: [{ ...PI_100.lines[0], quantity }] });
    const first = await link("PI-100", 8);
    expect(first.status).toBe(201);
    expect(await order()).toMatchObject({
      status: "SENT", lines: [{ quantity: 10, receivedQuantity: 0, invoicedQuantity: 8 }],
      invoices: [{ number: "PI-100", totalCents: 3200, lines: [{ quantity: 8, matchedQuantity: 0 }] }],
    });
    const overbilled = await link("PI-101", 3);
    expect(overbilled.status).toBe(400);
    expect(overbilled.body.error.details).toMatchObject({ productId: EXAMPLE_MED, availableQuantity: 2, invoicedQuantity: 3 });
    expect(count(t.db, "purchase_invoices")).toBe(1);
    expect((await link("PI-101", 2)).status).toBe(201);
    expect(count(t.db, "purchase_invoices")).toBe(2);
    expect(count(t.db, "grns")).toBe(0);
  });

  it("preserves estimated order tax and returns the linked invoice's own line charges", async () => {
    const draft = await api("post", "/orders").send({
      supplierId: SUP_01,
      lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 400, estimatedTaxCents: 250 }],
    });
    expect(draft.status).toBe(201);
    const id = draft.body.data.id as string;
    expect(draft.body.data).toMatchObject({
      subtotalCents: 4000, estimatedTaxCents: 250, totalCents: 4250,
      lines: [{ productId: EXAMPLE_MED, unitPriceCents: 400, estimatedTaxCents: 250 }],
    });
    expect((await api("post", `/orders/${id}/approve`)).status).toBe(200);
    const linked = await api("post", `/orders/${id}/purchase-invoices`).send({
      ...PI_100, lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 420, taxCents: 300 }],
    });
    expect(linked.status).toBe(201);
    expect((await api("get", `/orders/${id}`)).body.data).toMatchObject({
      subtotalCents: 4000, estimatedTaxCents: 250, totalCents: 4250,
      invoices: [{ subtotalCents: 4200, taxCents: 300, totalCents: 4500,
        lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 420, taxCents: 300, totalCents: 4500 }],
      }],
    });
  });

  it("T07 C4, C5 / D19: GRN totals of 8 and then 10 derive Partially Received and Received", async () => {
    await approveAndSend();
    const invoiceId = await linkPi100();
    expect(count(t.db, "lot_stock WHERE product_id = ?", EXAMPLE_MED)).toBe(0); // the invoice changed no stock

    receiveDelivery(t.db, { storeId: "PH-A", orderId: po100, invoiceId, lots: [{ lotId: "lot-a", productId: EXAMPLE_MED, quantity: 8, expiresOn: "2027-06-30" }] });
    expect(await order()).toMatchObject({ status: "PARTIALLY_RECEIVED", lines: [{ quantity: 10, receivedQuantity: 8 }] });
    expect((await api("get", "/orders?status=PARTIALLY_RECEIVED")).body.data.map((o: { id: string }) => o.id)).toEqual([po100]);

    receiveDelivery(t.db, { storeId: "PH-A", orderId: po100, invoiceId, lots: [{ lotId: "lot-b", productId: EXAMPLE_MED, quantity: 2, expiresOn: "2027-07-31" }] });
    expect(await order()).toMatchObject({ status: "RECEIVED", lines: [{ quantity: 10, receivedQuantity: 10 }] });
    expect(onHand(t.db, "lot-a") + onHand(t.db, "lot-b")).toBe(10);
    expect((await api("get", "/orders?status=SENT")).body.data).toEqual([]);
  });

  it("a failed send leaves the order approved; the retry dispatches once", async () => {
    await api("post", `/orders/${po100}/approve`);
    supplier.failNext = true;
    const failed = await api("post", `/orders/${po100}/send`);
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe("DEPENDENCY_UNAVAILABLE");
    expect((await order()).status).toBe("APPROVED");
    expect(count(t.db, "audit_events WHERE action = 'ORDER_SEND_FAILED' AND entity_id = ?", po100)).toBe(1);

    expect((await api("post", `/orders/${po100}/send`)).body.data.status).toBe("SENT");
    expect(supplier.sent).toHaveLength(1);
  });

  it("refuses a repeated approval and lets the manager reject a draft instead (UC-08)", async () => {
    const second = await api("post", "/orders").send({ supplierId: SUP_01, lines: [{ productId: OTHER_MED, quantity: 5 }] });
    const id = second.body.data.id;
    expect((await api("post", `/orders/${id}/reject`).send({ reason: " " })).status).toBe(400);
    const rejected = await api("post", `/orders/${id}/reject`).send({ reason: "Overstocked" });
    expect(rejected.body.data.status).toBe("CANCELED");
    expect((await api("post", `/orders/${id}/approve`)).status).toBe(409);
    expect((await api("post", `/orders/${id}/send`)).status).toBe(409);
    const audit = t.db.prepare("SELECT after_json FROM audit_events WHERE action = 'ORDER_REJECTED' AND entity_id = ?").get(id) as { after_json: string };
    expect(JSON.parse(audit.after_json)).toEqual({ status: "CANCELED", reason: "Overstocked" });

    await api("post", `/orders/${po100}/approve`);
    expect((await api("post", `/orders/${po100}/approve`)).status).toBe(409); // duplicate approval
    expect((await api("post", `/orders/${po100}/reject`).send({ reason: "late" })).status).toBe(409); // only drafts are rejected
    expect(supplier.sent).toHaveLength(0);
  });

  it("validates invoice links: product mismatches, duplicates, totals and order state", async () => {
    const link = (body: object, id = po100) => api("post", `/orders/${id}/purchase-invoices`).send({ ...PI_100, ...body });
    expect((await link({})).status).toBe(409); // a DRAFT order can't be invoiced
    await api("post", `/orders/${po100}/approve`);

    const extra = await link({ lines: [...PI_100.lines, { productId: OTHER_MED, quantity: 1, unitPriceCents: 300 }] });
    expect(extra.body.error.details).toMatchObject({ productId: OTHER_MED });
    const missing = await link({ lines: [{ productId: OTHER_MED, quantity: 10, unitPriceCents: 400 }] });
    expect(missing.body.error.details).toMatchObject({ productId: OTHER_MED });
    const split = await link({ lines: [{ productId: EXAMPLE_MED, quantity: 5, unitPriceCents: 400 }, { productId: EXAMPLE_MED, quantity: 5, unitPriceCents: 400 }] });
    expect(split.body.error.details).toMatchObject({ productId: EXAMPLE_MED });
    expect((await link({ totalCents: 3900 })).body.error.code).toBe("VALIDATION_ERROR");
    expect((await link({ invoiceDate: "2026-02-30" })).status).toBe(400);
    expect((await link({ currency: "U$D" })).status).toBe(400);

    // F14: a different price is flagged, not rejected; tax adds to the total.
    const priced = await link({ totalCents: 4250, lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 420, taxCents: 50 }] });
    expect(priced.status).toBe(201);
    expect(priced.body.data).toMatchObject({
      subtotalCents: 4200,
      taxCents: 50,
      totalCents: 4250,
      priceDifferences: [{ productId: EXAMPLE_MED, orderedUnitPriceCents: 400, invoicedUnitPriceCents: 420 }],
    });
    expect((await link({})).status).toBe(409); // same supplier invoice number

    // A repeated supplier invoice number on another order.
    const other = await api("post", "/orders").send({ supplierId: SUP_01, lines: [{ productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 400 }] });
    await api("post", `/orders/${other.body.data.id}/approve`);
    const duplicate = await link({}, other.body.data.id);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.message).toMatch(/already recorded/);
    expect(count(t.db, "purchase_invoices")).toBe(1);
  });

  it("validates drafts: supplier, products, quantities and prices", async () => {
    const draft = (body: object) => api("post", "/orders").send({ supplierId: SUP_01, lines: [{ productId: EXAMPLE_MED, quantity: 1 }], ...body });
    const priced = await draft({});
    expect(priced.status).toBe(201);
    expect(priced.body.data.lines[0].unitPriceCents).toBe(400); // the supplier's price
    expect(priced.body.data.number).toMatch(/^PO-\d{6}$/);

    expect((await draft({ supplierId: "sup-missing" })).status).toBe(400);
    expect((await draft({ lines: [{ productId: "prod-missing", quantity: 1 }] })).status).toBe(400);
    expect((await draft({ lines: [{ productId: EXAMPLE_MED, quantity: 0 }] })).status).toBe(400);
    expect((await draft({ lines: [] })).status).toBe(400);
    expect((await draft({ lines: [{ productId: EXAMPLE_MED, quantity: 1 }, { productId: EXAMPLE_MED, quantity: 2 }] })).status).toBe(400);
    t.db.prepare("DELETE FROM supplier_products WHERE product_id = ?").run(OTHER_MED);
    expect((await draft({ lines: [{ productId: OTHER_MED, quantity: 1 }] })).body.error.message).toMatch(/No supplier price/);
    t.db.prepare("UPDATE store_products SET active = 0 WHERE id = ?").run(`sp-PH-A-${OTHER_MED}`);
    expect((await draft({ lines: [{ productId: OTHER_MED, quantity: 1, unitPriceCents: 1 }] })).status).toBe(400);
    t.db.prepare("UPDATE suppliers SET active = 0 WHERE id = ?").run(SUP_01);
    expect((await draft({})).body.error.message).toMatch(/inactive/);
  });

  it("M08 drafts as the worker: no user is recorded as the creator", () => {
    const view = t.ctx.ordering.draftOrder(serviceContext("WORKER", "run-1", "PH-A"), { supplierId: SUP_01, lines: [{ productId: OTHER_MED, quantity: 7 }] });
    expect(view.status).toBe("DRAFT");
    expect(t.db.prepare("SELECT created_by FROM purchase_orders WHERE id = ?").get(view.id)).toEqual({ created_by: null });
  });

  it("refuses to send to a supplier without contact details", async () => {
    t.db.prepare("UPDATE suppliers SET contact_email = NULL, contact_phone = NULL WHERE id = ?").run(SUP_01);
    await api("post", `/orders/${po100}/approve`);
    const res = await api("post", `/orders/${po100}/send`);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/contact/);
    expect(supplier.sent).toHaveLength(0);
  });

  it("Table 9.1.1: a technician reads orders but can't draft, approve, send or invoice them", async () => {
    expect((await api("get", "/orders", tech)).body.data.map((o: { number: string }) => o.number)).toEqual(["PO-100"]);
    expect((await api("get", `/orders/${po100}`, tech)).status).toBe(200);
    for (const [method, path] of [
      ["post", "/orders"],
      ["post", `/orders/${po100}/approve`],
      ["post", `/orders/${po100}/reject`],
      ["post", `/orders/${po100}/send`],
      ["post", `/orders/${po100}/purchase-invoices`],
      ["get", "/suppliers"],
    ] as const) {
      const res = await api(method, path, tech).send({});
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect((await order()).status).toBe("DRAFT");
  });

  it("keeps each pharmacy's orders separate", async () => {
    const managerB = await signIn(t.app, "manager.b", "Manager!234");
    expect((await api("get", "/orders", managerB)).body.data).toEqual([]);
    expect((await api("get", `/orders/${po100}`, managerB)).status).toBe(404);
    expect((await api("post", `/orders/${po100}/approve`, managerB)).status).toBe(404);
    expect((await api("get", "/orders?status=SHIPPED")).status).toBe(400);
  });
});

describe("F12 suppliers", () => {
  let t: TestApp;
  let manager: string;
  beforeEach(async () => {
    t = createTestApp({ testPlanFixtures: true });
    seedInventoryFixtures(t.db);
    manager = await signIn(t.app, "manager.a", "Manager!234");
  });
  const api = (method: "get" | "post" | "patch", path: string) => request(t.app)[method](`/api/v1${path}`).set(bearer(manager));

  const newSupplier = {
    name: "  Garden State Wholesale ",
    contactName: "Pat Lee",
    contactEmail: "orders@gsw.example",
    contactPhone: "",
    leadDays: 4,
    minimumOrderCents: 5000,
    prices: [{ productId: EXAMPLE_MED, unitCostCents: 410 }],
  };

  it("creates a supplier with prices and lists it", async () => {
    const res = await api("post", "/suppliers").send(newSupplier);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      name: "Garden State Wholesale",
      contactPhone: null,
      active: true,
      prices: [{ productId: EXAMPLE_MED, unitCostCents: 410 }],
    });
    const list = await api("get", "/suppliers");
    expect(list.body.data.map((s: { name: string }) => s.name)).toEqual(["Garden State Wholesale", "Supplier One"]);
    expect(count(t.db, "audit_events WHERE action = 'SUPPLIER_CREATED'")).toBe(1);
  });

  it("updates, replaces prices and deactivates a supplier", async () => {
    const res = await api("patch", `/suppliers/${SUP_01}`).send({ leadDays: 7, prices: [{ productId: OTHER_MED, unitCostCents: 333 }], active: false });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: "Supplier One", leadDays: 7, active: false, prices: [{ productId: OTHER_MED, unitCostCents: 333 }] });
    const list = await api("get", "/suppliers");
    expect(list.body.data.at(-1)).toMatchObject({ id: SUP_01, active: false }); // inactive suppliers last
    const audit = t.db.prepare("SELECT before_json, after_json FROM audit_events WHERE action = 'SUPPLIER_UPDATED'").get() as { before_json: string; after_json: string };
    expect(JSON.parse(audit.before_json)).toMatchObject({ leadDays: 3, active: true });
    expect(JSON.parse(audit.after_json)).toMatchObject({ leadDays: 7, active: false });
    expect((await api("patch", `/suppliers/${SUP_01}`).send({ contactEmail: "" })).body.data.contactEmail).toBeNull();
  });

  it("rejects invalid supplier values", async () => {
    const create = (body: object) => api("post", "/suppliers").send({ ...newSupplier, ...body });
    expect((await create({ name: " " })).status).toBe(400);
    expect((await create({ leadDays: -1 })).status).toBe(400);
    expect((await create({ minimumOrderCents: 1.5 })).status).toBe(400);
    expect((await create({ contactEmail: "not-an-email" })).status).toBe(400);
    expect((await create({ prices: [{ productId: "prod-missing", unitCostCents: 1 }] })).status).toBe(400);
    expect((await create({ prices: [{ productId: EXAMPLE_MED, unitCostCents: 1 }, { productId: EXAMPLE_MED, unitCostCents: 2 }] })).status).toBe(400);
    expect((await api("patch", "/suppliers/sup-missing").send({ leadDays: 1 })).status).toBe(404);
    expect(count(t.db, "suppliers")).toBe(1);
  });

  it("service rules hold without the HTTP layer", () => {
    const call = (fn: () => unknown) => {
      try {
        fn();
        return "OK";
      } catch (err) {
        return err instanceof AppError ? err.code : "UNEXPECTED";
      }
    };
    expect(call(() => t.ctx.ordering.createSupplier(ctxs.managerA, { name: "X", leadDays: 0.5, minimumOrderCents: 0 }))).toBe("VALIDATION_ERROR");
    expect(call(() => t.ctx.ordering.listOrders(ctxs.managerA, { status: "SHIPPED" as never }))).toBe("VALIDATION_ERROR");
    expect(call(() => t.ctx.ordering.getOrder(ctxs.managerA, "po-missing"))).toBe("NOT_FOUND");
    expect(call(() => t.ctx.ordering.draftOrder(ctxs.managerA, { supplierId: SUP_01, lines: [] }))).toBe("VALIDATION_ERROR");
    expect(call(() => t.ctx.ordering.draftOrder(ctxs.managerA, { supplierId: SUP_01, lines: [{ productId: EXAMPLE_MED, quantity: 1, unitPriceCents: -5 }] }))).toBe(
      "VALIDATION_ERROR",
    );
  });
});
