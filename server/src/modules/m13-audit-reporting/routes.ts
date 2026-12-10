import { Router } from "express";
import { z } from "zod";
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from "@pharma/shared";
import { ok, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";
import { REPORT_TYPES } from "./service";

const isoDate = z.iso.date();

const reportQuery = z
  .object({ type: z.enum(REPORT_TYPES), from: isoDate, to: isoDate, format: z.literal("csv").default("csv") })
  .refine((q) => q.from <= q.to, "The start date must not be after the end date (UC-13)");

const auditQuery = z.object({
  storeId: z.string().optional(),
  entityType: z.string().optional(),
  entityId: z.string().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT),
});

export function auditRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.get("/stores/:storeId/reports", gate("EXPORT_REPORTS", { pharmacyParam: "storeId" }), (req, res) => {
    const query = parse(reportQuery, req.query);
    const csv = ctx.audit.exportReport(requestContext(req), query);
    res.attachment(`${query.type.toLowerCase().replaceAll("_", "-")}-${query.from}-${query.to}.csv`).send(csv);
  });

  r.get("/audit", gate("VIEW_AUDIT"), (req, res) => {
    ok(req, res, ctx.audit.list(requestContext(req), parse(auditQuery, req.query)));
  });

  return r;
}
