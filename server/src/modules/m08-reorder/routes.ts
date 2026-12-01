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

  // The recommendation must belong to the context pharmacy; the service filters by it.
  r.post("/recommendations/:id/review", gate("REVIEW_FORECASTS"), (req, res) => {
    ok(req, res, ctx.reorder.reviewSuggestion(requestContext(req), param(req, "id"), parse(reviewBody, req.body)));
  });

  return r;
}
