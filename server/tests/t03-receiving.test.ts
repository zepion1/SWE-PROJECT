import type { DeliveryCheckView, DeliveryEntry } from "@pharma/shared";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { count, EXAMPLE_MED, seedInventoryFixtures, SUP_01 } from "./fixtures";
import { bearer, createTestApp, signIn, T01 } from "./helpers";

const path = "/stores/PH-A/delivery-checks";
const entry = (physicalQuantity: number, expiresOn = "2027-06-30"): DeliveryEntry => ({
  ndc: "0002-8215-01", lotNumber: "LOT-100", expiresOn, physicalQuantity,
});

describe("T03 receiving", () => {
  let t: ReturnType<typeof createTestApp>;
  let tech: string;
  let manager: string;
  let purchaseOrderId: string;

  function api(method: "get" | "post", url: string, token = manager) {
    return request(t.app)[method](`/api/v1${url}`).set(bearer(token));
  }

  beforeEach(async () => {
    t = createTestApp({ testPlanFixtures: true });
    seedInventoryFixtures(t.db);
    manager = await signIn(t.app, "manager.a", "Manager!234");
    tech = await signIn(t.app, T01.username, T01.password);
    const draft = await api("post", "/orders").send({ supplierId: SUP_01, lines: [
      { productId: EXAMPLE_MED, quantity: 10, unitPriceCents: 400 },
    ] });
    expect(draft.status).toBe(201);
    purchaseOrderId = draft.body.data.id;
    expect((await api("post", `/orders/${purchaseOrderId}/approve`)).status).toBe(200);
    expect((await api("post", `/orders/${purchaseOrderId}/send`)).status).toBe(200);
  });

  afterEach(() => t.db.close());

  async function recordInvoice(quantity: number, number = "PI-100") {
    const invoice = await api("post", `/orders/${purchaseOrderId}/purchase-invoices`).send({
      number, invoiceDate: "2026-11-27", lines: [{ productId: EXAMPLE_MED, quantity, unitPriceCents: 400 }],
    });
    expect(invoice.status, JSON.stringify(invoice.body)).toBe(201);
    return invoice.body.data.id as string;
  }

  function inspect(entries: DeliveryEntry[], purchaseInvoiceId: string | null, key = "delivery-1") {
    return api("post", path, tech).set("Idempotency-Key", key).send({ purchaseOrderId, purchaseInvoiceId, entries });
  }

  const stock = () => t.db.prepare(
    "SELECT COALESCE(SUM(on_hand), 0) AS units FROM lot_stock WHERE store_id = 'PH-A' AND product_id = ?",
  ).get(EXAMPLE_MED);

  async function confirm(quantities: number[]) {
    const pending = await api("get", `${path}/pending`);
    expect(pending.status).toBe(200);
    const [check] = pending.body.data as DeliveryCheckView[];
    if (!check) throw new Error("Expected a pending delivery");

    const body = {
      explanation: "Accept only the usable units",
      kept: check.lines.map((line, index) => ({ deliveryCheckLineId: line.id, keptQuantity: quantities[index] ?? 0 })),
    };
    const url = `${path}/${check.deliveryCheckId}/confirm`;
    expect((await api("post", url, tech).send(body)).status).toBe(403);
    const result = await api("post", url).send(body);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect((await api("post", url).send(body)).body.data).toEqual(result.body.data);
    return result.body.data;
  }

  const readOrder = async () => (await api("get", `/orders/${purchaseOrderId}`)).body.data;

  it("C1 and C6: previews without posting, posts an exact delivery once, and rejects key reuse with changed entries", async () => {
    const purchaseInvoiceId = await recordInvoice(10);
    const entries = [entry(10)];
    const review = await api("post", `${path}/preview`, tech).send({ purchaseOrderId, purchaseInvoiceId, entries });
    expect(review.status).toBe(200);
    expect(count(t.db, "delivery_checks")).toBe(0);
    expect(stock()).toEqual({ units: 0 });

    const result = await inspect(entries, purchaseInvoiceId);
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    expect(result.body.data).toMatchObject({ result: "CORRECT", grnId: expect.any(String), discrepancies: [] });
    expect((await inspect(entries, purchaseInvoiceId)).body.data).toEqual(result.body.data);
    expect((await inspect([entry(8)], purchaseInvoiceId)).status).toBe(409);
    expect(count(t.db, "grns WHERE purchase_invoice_id = ?", purchaseInvoiceId)).toBe(1);
    expect(stock()).toEqual({ units: 10 });
    expect((await readOrder()).status).toBe("RECEIVED");
  });

  it("C2: confirms 8, then receives the outstanding 2 on a separate GRN", async () => {
    const purchaseInvoiceId = await recordInvoice(10);
    const first = await inspect([entry(8)], purchaseInvoiceId);
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ result: "INCORRECT", grnId: null,
      discrepancies: [{ type: "QUANTITY_DIFFERENCE" }] });
    expect(stock()).toEqual({ units: 0 });
    await confirm([8]);
    expect(stock()).toEqual({ units: 8 });
    expect((await readOrder()).status).toBe("PARTIALLY_RECEIVED");

    const second = await inspect([entry(2)], purchaseInvoiceId, "delivery-2");
    expect(second.status).toBe(201);
    expect(second.body.data.result).toBe("CORRECT");
    expect(count(t.db, "grns WHERE purchase_invoice_id = ?", purchaseInvoiceId)).toBe(2);
    expect(stock()).toEqual({ units: 10 });
    expect((await readOrder()).status).toBe("RECEIVED");
  });

  it.each([
    ["C3", [entry(0)], "MISSING_PRODUCT", [0], 0],
    ["C4", [entry(10), { ...entry(1), ndc: "0009-0030-02" }], "EXTRA_PRODUCT", [10, 0], 10],
    ["C5", [entry(10, "2026-11-27")], "EXPIRED_PRODUCT", [0], 0],
  ] as const)("%s: records %s as a discrepancy and keeps only acceptable units", async (_case, entries, type, kept, units) => {
    const purchaseInvoiceId = await recordInvoice(10);
    const inspected = await inspect([...entries], purchaseInvoiceId);
    expect(inspected.status, JSON.stringify(inspected.body)).toBe(201);
    expect(inspected.body.data).toMatchObject({ result: "INCORRECT", grnId: null, discrepancies: [{ type }] });
    expect(stock()).toEqual({ units: 0 });
    const result = await confirm([...kept]);
    expect(result.grnId).toEqual(units > 0 ? expect.any(String) : null);
    expect(stock()).toEqual({ units });
    expect(count(t.db, "grns WHERE purchase_invoice_id = ?", purchaseInvoiceId)).toBe(units > 0 ? 1 : 0);
  });

  it("T03 C7 / T07 C4–C5: receives 8 against one invoice and 2 against another", async () => {
    const first = await recordInvoice(8);
    const receipt = await inspect([entry(8)], first);
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    expect(receipt.body.data).toMatchObject({ result: "CORRECT", grnId: expect.any(String) });
    expect(await readOrder()).toMatchObject({
      status: "PARTIALLY_RECEIVED", lines: [{ quantity: 10, receivedQuantity: 8, invoicedQuantity: 8 }],
      invoices: [{ lines: [{ quantity: 8, matchedQuantity: 8 }] }],
    });
    expect((await inspect([entry(2)], first, "already-matched")).status).toBe(409);
    const second = await recordInvoice(2, "PI-101");
    expect(stock()).toEqual({ units: 8 });
    const finalReceipt = await inspect([entry(2)], second, "delivery-2");
    expect(finalReceipt.body.data).toMatchObject({ result: "CORRECT", grnId: expect.any(String) });
    expect(await readOrder()).toMatchObject({
      status: "RECEIVED", lines: [{ receivedQuantity: 10, invoicedQuantity: 10 }],
      invoices: [{ lines: [{ matchedQuantity: 8 }] }, { lines: [{ matchedQuantity: 2 }] }],
    });
    expect(stock()).toEqual({ units: 10 });
  });

  it("receives 10 against the order, matches 8 already billed, and matches a later invoice for 2", async () => {
    const firstInvoiceId = await recordInvoice(8);
    expect(stock()).toEqual({ units: 0 });

    const receipt = await inspect([entry(10)], null);
    expect(receipt.status).toBe(201);
    expect(receipt.body.data).toMatchObject({ result: "CORRECT", grnId: expect.any(String), discrepancies: [] });
    expect(await readOrder()).toMatchObject({
      status: "RECEIVED",
      lines: [{ quantity: 10, receivedQuantity: 10, invoicedQuantity: 8 }],
      invoices: [{ id: firstInvoiceId, lines: [{ quantity: 8, matchedQuantity: 8 }] }],
    });
    expect(stock()).toEqual({ units: 10 });

    const secondInvoiceId = await recordInvoice(2, "PI-101");
    expect(await readOrder()).toMatchObject({
      status: "RECEIVED",
      lines: [{ quantity: 10, receivedQuantity: 10, invoicedQuantity: 10 }],
      invoices: [
        { id: firstInvoiceId, lines: [{ quantity: 8, matchedQuantity: 8 }] },
        { id: secondInvoiceId, lines: [{ quantity: 2, matchedQuantity: 2 }] },
      ],
    });
    expect(stock()).toEqual({ units: 10 });
    expect(count(t.db, "grns WHERE purchase_order_id = ?", purchaseOrderId)).toBe(1);
  });

  it("T03 C8 / T07 C7: matches an invoice to an earlier receipt without editing the GRN", async () => {
    const inspection = await inspect([entry(8)], null);
    expect(inspection.body.data).toMatchObject({ result: "INCORRECT", grnId: null });
    const { grnId } = await confirm([8]);
    expect(stock()).toEqual({ units: 8 });
    const header = t.db.prepare("SELECT * FROM grns WHERE id = ?");
    expect(header.get(grnId)).toMatchObject({ purchase_invoice_id: null });
    const before = header.get(grnId);
    expect(await readOrder()).toMatchObject({ lines: [{ receivedQuantity: 8, invoicedQuantity: 0 }], invoices: [] });
    await recordInvoice(8);
    expect(await readOrder()).toMatchObject({
      status: "PARTIALLY_RECEIVED", lines: [{ receivedQuantity: 8, invoicedQuantity: 8 }],
      invoices: [{ lines: [{ quantity: 8, matchedQuantity: 8 }] }],
    });
    expect(header.get(grnId)).toEqual(before);
    expect(stock()).toEqual({ units: 8 });
    expect(count(t.db, "purchase_invoice_receipt_matches")).toBe(1);
  });

  it("matches a later invoice to accepted units after cancellation and rejects billing canceled units", async () => {
    const inspection = await inspect([entry(8)], null);
    expect(inspection.status).toBe(201);
    await confirm([8]);
    const canceled = await api("post", `/orders/${purchaseOrderId}/cancel-remainder`).send({ supplierReference: "SUP-REF-2" });
    expect(canceled.status).toBe(200);
    await recordInvoice(8);
    const extra = await api("post", `/orders/${purchaseOrderId}/purchase-invoices`).send({
      number: "PI-101", invoiceDate: "2026-11-27", lines: [{ productId: EXAMPLE_MED, quantity: 2, unitPriceCents: 400 }],
    });
    expect(extra.status).toBe(400);
    expect(await readOrder()).toMatchObject({
      status: "CLOSED_FOR_RECEIVING", lines: [{ receivedQuantity: 8, invoicedQuantity: 8, canceledQuantity: 2 }],
      invoices: [{ lines: [{ matchedQuantity: 8 }] }],
    });
    expect(stock()).toEqual({ units: 8 });
  });

  it("closes an undelivered remainder without receiving it", async () => {
    const purchaseInvoiceId = await recordInvoice(10);
    expect((await inspect([entry(8)], purchaseInvoiceId)).status).toBe(201);
    await confirm([8]);
    const url = `/orders/${purchaseOrderId}/cancel-remainder`;
    const body = { supplierReference: "SUP-REF-1" };
    expect((await api("post", url, tech).send(body)).status).toBe(403);
    const closed = await api("post", url).send(body);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.data).toMatchObject({ status: "CLOSED_FOR_RECEIVING",
      lines: [{ quantity: 10, receivedQuantity: 8, canceledQuantity: 2 }] });
    expect((await api("post", url).send(body)).body.data).toEqual(closed.body.data);
    expect((await inspect([entry(2)], purchaseInvoiceId, "late-delivery")).status).toBe(409);
    expect(stock()).toEqual({ units: 8 });
    expect(count(t.db, "audit_events WHERE action = 'ORDER_REMAINDER_CANCELED'")).toBe(1);
  });
});
