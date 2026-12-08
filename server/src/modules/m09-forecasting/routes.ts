import { Router } from "express";
import { z } from "zod";
import type { ForecastHorizon } from "@pharma/shared";
import { ok, param, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

/** Allowed horizons: 7, 30, 90 days. Anything else (e.g. 14) is VALIDATION_ERROR (T09 C3). */
const forecastQuery = z.object({
  days: z.coerce
    .number()
    .refine((d) => d === 7 || d === 30 || d === 90, "days must be 7, 30 or 90")
    .default(30),
});

export function forecastingRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.get("/stores/:storeId/forecast-products", gate("REVIEW_FORECASTS", { pharmacyParam: "storeId" }), (req, res) => {
    ok(req, res, ctx.forecasting.listProducts(requestContext(req)));
  });

  // The listing must belong to the context pharmacy; the service filters by it.
  r.get("/forecast/:storeProductId", gate("REVIEW_FORECASTS"), (req, res) => {
    const { days } = parse(forecastQuery, req.query);
    ok(req, res, ctx.forecasting.forecast(requestContext(req), param(req, "storeProductId"), days as ForecastHorizon));
  });

  return r;
}
