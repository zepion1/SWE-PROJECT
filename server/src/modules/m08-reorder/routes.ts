import { Router } from "express";
import { z } from "zod";
import { ok, param, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

const reviewBody = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("ACCEPT") }),
  z.object({ decision: z.literal("EDIT"), qty: z.number().int().positive() }),
  z.object({ decision: z.literal("REJECT") }),
]);

export function reorderRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.get("/stores/:storeId/recommendations", gate("REVIEW_FORECASTS", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.reorder.listRecommendations(requestContext(req)));
  });

  r.post("/stores/:storeId/recommendations/refresh", gate("REVIEW_FORECASTS", { pharmacyParam: "storeId" }), (req, res) => {
    ctx.reorder.evaluateStore(param(req, "storeId"));
    ok(req, res, ctx.reorder.listRecommendations(requestContext(req)));
  });

  r.patch("/reorder-settings/:storeProductId", gate("REVIEW_FORECASTS"), (req, res) => {
    const quantity = z.number().int().nonnegative().max(1_000_000);
    ctx.reorder.updateSettings(requestContext(req), param(req, "storeProductId"), parse(z.object({
      reorderPoint: quantity, lowStockThreshold: quantity, reorderTarget: quantity.nullable(),
    }), req.body));
    ok(req, res, { saved: true });
  });

  // The recommendation must belong to the context pharmacy; the service filters by it.
  r.post("/recommendations/:id/review", gate("REVIEW_FORECASTS"), (req, res) => {
    ok(req, res, ctx.reorder.reviewSuggestion(requestContext(req), param(req, "id"), parse(reviewBody, req.body)));
  });

  return r;
}
