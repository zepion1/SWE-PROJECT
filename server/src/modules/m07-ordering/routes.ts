import { Router } from "express";
import { z } from "zod";
import { ok, param, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

const supplierBody = z.object({
  name: z.string().trim().min(1),
  contactName: z.string().optional(),
  contactEmail: z.string().email().optional(),
  contactPhone: z.string().optional(),
  leadDays: z.number().int().min(0),
  minimumOrderCents: z.number().int().min(0),
});

const orderBody = z.object({
  supplierId: z.string().min(1),
  lines: z
    .array(z.object({ productId: z.string().min(1), quantity: z.number().int().positive(), unitPriceCents: z.number().int().min(0) }))
    .min(1),
});

const purchaseInvoiceBody = z.object({
  number: z.string().trim().min(1).max(64),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  currency: z.string().length(3).default("USD"),
  lines: z
    .array(
      z.object({
        productId: z.string().min(1),
        quantity: z.number().int().positive(),
        unitPriceCents: z.number().int().min(0),
        taxCents: z.number().int().min(0).default(0),
      }),
    )
    .min(1),
});

export function orderingRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.get("/suppliers", gate("MANAGE_SUPPLIERS"), (req, res) => {
    ok(req, res, ctx.ordering.listSuppliers(requestContext(req)));
  });

  r.post("/suppliers", gate("MANAGE_SUPPLIERS"), (req, res) => {
    ok(req, res, ctx.ordering.createSupplier(requestContext(req), parse(supplierBody, req.body)), 201);
  });

  // Orders belong to the context pharmacy; services filter every query by it.
  r.post("/orders", gate("DRAFT_ORDER"), (req, res) => {
    ok(req, res, ctx.ordering.draftOrder(requestContext(req), parse(orderBody, req.body)), 201);
  });

  r.post("/orders/:id/approve", gate("APPROVE_ORDER"), (req, res) => {
    ok(req, res, ctx.ordering.approveOrder(requestContext(req), param(req, "id")));
  });

  r.post("/orders/:id/send", gate("SEND_ORDER"), async (req, res) => {
    ok(req, res, await ctx.ordering.sendOrder(requestContext(req), param(req, "id")));
  });

  r.post("/orders/:id/purchase-invoices", gate("RECORD_PURCHASE_INVOICE"), (req, res) => {
    ok(req, res, ctx.ordering.recordPurchaseInvoice(requestContext(req), param(req, "id"), parse(purchaseInvoiceBody, req.body)), 201);
  });

  return r;
}
