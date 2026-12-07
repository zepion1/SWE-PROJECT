import { Router } from "express";
import { z } from "zod";
import { ok, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

const expiringQuery = z.object({
  days: z.coerce
    .number()
    .refine((d) => d === 30 || d === 60 || d === 90, "days must be 30, 60 or 90")
    .default(30),
});

/** Design §8: POST /stores/{id}/inventory-issues (disposal or supplier return -> GIN). */
const issueBody = z.object({
  lotId: z.string().min(1),
  quantity: z.number().int().positive(),
  source: z.enum(["DISPOSAL", "SUPPLIER_RETURN"]),
  reason: z.string().trim().min(1, "A reason is required").max(500),
});

export function expirationRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.get("/stores/:storeId/expiring", gate("VIEW_LOTS", { pharmacyParam: "storeId" }), (req, res) => {
    const { days } = parse(expiringQuery, req.query);
    ok(req, res, ctx.expiration.listExpiring(requestContext(req), days as 30 | 60 | 90));
  });

  r.get("/stores/:storeId/expiration-alerts", gate("VIEW_LOTS", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.expiration.listDailyAlerts(requestContext(req)));
  });

  r.post("/stores/:storeId/inventory-issues", gate("RECORD_STOCK_REMOVAL", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.expiration.removeStock(requestContext(req), parse(issueBody, req.body)), 201);
  });

  return r;
}
