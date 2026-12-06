import { Router } from "express";
import { z } from "zod";
import { ok, param, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";
import { ADJUSTMENT_REASON_CODES } from "./service";

const adjustmentBody = z.object({
  lotId: z.string().min(1),
  countedQuantity: z.number().int().min(0, "The physical count must be a nonnegative whole number"),
  reasonCode: z.enum(ADJUSTMENT_REASON_CODES),
  explanation: z.string().trim().min(1, "A reason is required").max(500),
});

/** Design Appendix A: { "decision": "APPROVE", "expectedVersion": 3 } */
const decisionBody = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  expectedVersion: z.number().int().positive(),
});

export function adjustmentsRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.get("/adjustments", gate("RECORD_COUNT"), (req, res) => {
    ok(req, res, ctx.adjustments.list(requestContext(req)));
  });

  r.get("/adjustments/:id", gate("RECORD_COUNT"), (req, res) => {
    ok(req, res, ctx.adjustments.get(requestContext(req), param(req, "id")));
  });

  // The lot's pharmacy must be the context pharmacy; the service filters by it.
  r.post("/adjustments", gate("RECORD_COUNT"), (req, res) => {
    ok(req, res, ctx.adjustments.requestAdjustment(requestContext(req), parse(adjustmentBody, req.body)), 201);
  });

  r.post("/adjustments/:id/approve", gate("APPROVE_ADJUSTMENT"), (req, res) => {
    ok(req, res, ctx.adjustments.decideAdjustment(requestContext(req), param(req, "id"), parse(decisionBody, req.body)));
  });

  return r;
}
