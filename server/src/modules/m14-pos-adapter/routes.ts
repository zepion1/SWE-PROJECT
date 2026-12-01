import { Router } from "express";
import { z } from "zod";
import { ok, param, parse } from "../../core/http";
import { serviceContext } from "../../core/request-context";
import type { AppContext } from "../../context";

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

  // Authenticated by the POS signature (X-POS-Signature), not by a staff session.
  // The adapter acts under the POS_ADAPTER service context for the named pharmacy.
  r.post("/stores/:storeId/sales-events", (req, res) => {
    const context = serviceContext("POS_ADAPTER", req.requestId, param(req, "storeId"));
    const event = parse(saleEventBody, req.body);
    ok(req, res, ctx.pos.ingestSale(context, event, req.rawBody ?? "", req.header("x-pos-signature")));
  });

  return r;
}
