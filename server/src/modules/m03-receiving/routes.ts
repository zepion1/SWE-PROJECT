import { Router } from "express";
import { z } from "zod";
import { errors } from "../../core/errors";
import { ok, param, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

/** Design Appendix A: POST /stores/{storeId}/delivery-checks. */
const deliveryCheckBody = z.object({
  purchaseOrderId: z.string().min(1),
  purchaseInvoiceId: z.string().min(1).nullish(),
  entries: z
    .array(
      z.object({
        ndc: z.string().trim().min(1).max(20),
        lotNumber: z.string().trim().min(1).max(64),
        expiresOn: isoDate,
        physicalQuantity: z.number().int().min(0, "Physical count must be a nonnegative whole number"),
      }),
    )
    .max(500),
});

const confirmBody = z.object({
  kept: z.array(z.object({ deliveryCheckLineId: z.string().min(1), keptQuantity: z.number().int().min(0) })).min(1),
  explanation: z.string().trim().min(1, "An explanation is required").max(1000),
});

export function receivingRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.get("/stores/:storeId/delivery-checks/pending", gate("CONFIRM_DELIVERY", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.receiving.listPending(requestContext(req)));
  });

  r.post("/stores/:storeId/delivery-checks/preview", gate("INSPECT_DELIVERY", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.receiving.previewDelivery(requestContext(req), parse(deliveryCheckBody, req.body)));
  });

  r.post("/stores/:storeId/delivery-checks", gate("INSPECT_DELIVERY", { pharmacyParam: "storeId" }), (req, res) => {
    const idempotencyKey = req.header("idempotency-key");
    if (!idempotencyKey) throw errors.validation("Idempotency-Key header is required");
    ok(req, res, ctx.receiving.inspectDelivery(requestContext(req), parse(deliveryCheckBody, req.body), idempotencyKey), 201);
  });

  r.post(
    "/stores/:storeId/delivery-checks/:checkId/confirm",
    gate("CONFIRM_DELIVERY", { pharmacyParam: "storeId" }),
    (req, res) => {
      ok(req, res, ctx.receiving.confirmDelivery(requestContext(req), param(req, "checkId"), parse(confirmBody, req.body)));
    },
  );

  return r;
}
