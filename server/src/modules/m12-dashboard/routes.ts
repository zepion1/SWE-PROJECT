import { Router } from "express";
import { ok } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

export function dashboardRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.get("/stores/:storeId/dashboard", gate("VIEW_DASHBOARD", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.dashboard.getDashboard(requestContext(req)));
  });

  return r;
}
