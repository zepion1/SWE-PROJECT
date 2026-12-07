import { Router } from "express";
import { z } from "zod";
import { ok, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

const saleEventBody = z.object({
  externalEventId: z.string().min(1).max(128),
  soldAt: z.string().datetime({ offset: true }),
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

export function posRouter(ctx: AppContext): Router {
  const r = Router();

  const gate = createAccessGate(ctx.identity);

  r.get("/checkout/products", gate("RECORD_SALE"), (req, res) => {
    ok(req, res, ctx.pos.listProducts(requestContext(req)));
  });

  r.post("/stores/:storeId/sales-events", gate("RECORD_SALE", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.pos.postSale(requestContext(req), parse(saleEventBody, req.body)));
  });

  r.post("/stores/:storeId/sync/events", gate("RECORD_SALE", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.pos.synchronize(requestContext(req), parse(saleEventBody, req.body)));
  });

  r.get("/sync/conflicts", gate("VIEW_LOTS"), (req, res) => {
    ok(req, res, ctx.pos.listConflicts(requestContext(req)));
  });

  return r;
}
