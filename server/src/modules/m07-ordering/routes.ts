import { Router } from "express";
import { z } from "zod";
import { PURCHASE_ORDER_STATUSES } from "@pharma/shared";
import { ok, param, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

const cents = z.number().int().min(0);
const contact = z.string().trim().max(200).nullable().optional();
const prices = z.array(z.object({ productId: z.string().min(1), unitCostCents: cents })).max(500);

const supplierBody = z.object({
  name: z.string().trim().min(1).max(200),
  contactName: contact,
  contactEmail: contact,
  contactPhone: contact,
  leadDays: z.number().int().min(0).max(365),
  minimumOrderCents: cents,
  prices: prices.optional(),
});

const supplierPatch = supplierBody.partial().extend({ active: z.boolean().optional() });

const orderBody = z.object({
  supplierId: z.string().min(1),
  lines: z
    .array(z.object({ productId: z.string().min(1), quantity: z.number().int().positive(), unitPriceCents: cents.optional(), estimatedTaxCents: cents.optional() }))
    .min(1)
    .max(200),
});

const orderQuery = z.object({ status: z.enum(PURCHASE_ORDER_STATUSES).optional() });

const rejectBody = z.object({ reason: z.string().trim().min(1).max(500) });

const purchaseInvoiceBody = z.object({
  number: z.string().trim().min(1).max(64),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  currency: z.string().length(3).default("USD"),
  totalCents: cents.optional(),
  lines: z
    .array(
      z.object({
        productId: z.string().min(1),
        quantity: z.number().int().positive(),
        unitPriceCents: cents,
        taxCents: cents.default(0),
      }),
    )
    .min(1)
    .max(200),
});

export function orderingRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  // Suppliers are shared by all pharmacies (F12).
  r.get("/suppliers", gate("MANAGE_SUPPLIERS"), (req, res) => {
    ok(req, res, ctx.ordering.listSuppliers(requestContext(req)));
  });

  r.post("/suppliers", gate("MANAGE_SUPPLIERS"), (req, res) => {
    ok(req, res, ctx.ordering.createSupplier(requestContext(req), parse(supplierBody, req.body)), 201);
  });

  r.patch("/suppliers/:id", gate("MANAGE_SUPPLIERS"), (req, res) => {
    ok(req, res, ctx.ordering.updateSupplier(requestContext(req), param(req, "id"), parse(supplierPatch, req.body)));
  });

  // Orders belong to the session's pharmacy; the service filters every query by it.
  r.get("/orders", gate("VIEW_ORDERS"), (req, res) => {
    ok(req, res, ctx.ordering.listOrders(requestContext(req), parse(orderQuery, req.query)));
  });

  r.get("/orders/:id", gate("VIEW_ORDERS"), (req, res) => {
    ok(req, res, ctx.ordering.getOrder(requestContext(req), param(req, "id")));
  });

  r.post("/orders", gate("DRAFT_ORDER"), (req, res) => {
    ok(req, res, ctx.ordering.draftOrder(requestContext(req), parse(orderBody, req.body)), 201);
  });

  r.post("/orders/:id/cancel-remainder", gate("APPROVE_ORDER"), (req, res) => {
    const { supplierReference } = parse(z.object({ supplierReference: z.string().trim().min(1).max(200) }), req.body);
    ok(req, res, ctx.ordering.cancelRemainder(requestContext(req), param(req, "id"), supplierReference));
  });

  r.post("/orders/:id/approve", gate("APPROVE_ORDER"), (req, res) => {
    ok(req, res, ctx.ordering.approveOrder(requestContext(req), param(req, "id")));
  });

  // UC-08 "Order rejected": the reviewer's other decision.
  r.post("/orders/:id/reject", gate("APPROVE_ORDER"), (req, res) => {
    ok(req, res, ctx.ordering.rejectOrder(requestContext(req), param(req, "id"), parse(rejectBody, req.body)));
  });

  r.post("/orders/:id/send", gate("SEND_ORDER"), async (req, res) => {
    ok(req, res, await ctx.ordering.sendOrder(requestContext(req), param(req, "id")));
  });

  r.post("/orders/:id/purchase-invoices", gate("RECORD_PURCHASE_INVOICE"), (req, res) => {
    ok(req, res, ctx.ordering.recordPurchaseInvoice(requestContext(req), param(req, "id"), parse(purchaseInvoiceBody, req.body)), 201);
  });

  return r;
}
