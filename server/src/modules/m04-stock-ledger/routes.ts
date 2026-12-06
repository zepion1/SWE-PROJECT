import { Router } from "express";
import { z } from "zod";
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from "@pharma/shared";
import { ok, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

const inventoryQuery = z.object({
  q: z.string().trim().max(100).optional(),
  productId: z.string().optional(),
  includeInactive: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
  includeEmpty: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT),
  cursor: z.string().optional(),
});

export function stockLedgerRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  // F7: per-lot stock for the session's pharmacy. Sales arrive through M14
  // (POST /stores/:storeId/sales-events), not through this router.
  r.get("/stores/:storeId/inventory", gate("VIEW_LOTS", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.ledger.getLotStock(requestContext(req), parse(inventoryQuery, req.query)));
  });

  return r;
}
