import { Router } from "express";
import { z } from "zod";
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from "@pharma/shared";
import { ok, param, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

import { getMovement, getSale, listMovements, listSales } from "./documents";

const movementKind = z.enum(["GRN", "GIN"]);
const documentQuery = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT),
  cursor: z.string().optional(),
});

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

  r.get("/sales", gate("RECORD_SALE"), (req, res) => {
    ok(req, res, listSales(ctx.db, requestContext(req), parse(documentQuery, req.query)));
  });
  r.get("/sales/:id", gate("RECORD_SALE"), (req, res) => {
    ok(req, res, getSale(ctx.db, requestContext(req), param(req, "id")));
  });
  r.get("/inventory-movements", gate("VIEW_LOTS"), (req, res) => {
    ok(req, res, listMovements(ctx.db, requestContext(req), parse(documentQuery.extend({ kind: movementKind.optional() }), req.query)));
  });
  r.get("/inventory-movements/:kind/:id", gate("VIEW_LOTS"), (req, res) => {
    ok(req, res, getMovement(ctx.db, requestContext(req), parse(movementKind, param(req, "kind")), param(req, "id")));
  });

  return r;
}
