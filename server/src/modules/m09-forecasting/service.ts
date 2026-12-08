/**
 * M09 Sales History and Forecasting (F16, F17)
 * Subparts: HistoryAggregator, ForecastAdapter, BaselineModel
 * Test Plan T09, D11 · planned for Iteration 5
 *
 * READ-ONLY with respect to inventory and orders: it reads sales_events and
 * writes only to the forecasts table. Start with a transparent baseline
 * (e.g. seasonal moving average) and replace it only for a measured MAPE gain (N8).
 * No history -> labelled insufficient-data/baseline result (T11).
 */
import type { ForecastHorizon, ForecastProduct, ForecastView } from "@pharma/shared";
import { errors } from "../../core/errors";
import { addDays, daysBetween } from "../../core/clock";
import { pharmacyLocalDate } from "../../core/stock-expiry";
import { newId } from "../../core/ids";
import { contextPharmacy } from "../../core/request-context";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";

export const BASELINE_MODEL_VERSION = "baseline-0";

export class ForecastingService {
  constructor(private readonly infra: Infra) {}

  /** DDS: forecast(storeProductId, horizon) -> ForecastResult. */
  forecast(context: RequestContext, storeProductId: string, horizon: ForecastHorizon): ForecastView {
    if (![7, 30, 90].includes(horizon)) throw errors.validation("Forecast horizon must be 7, 30 or 90 days");
    const listing = this.infra.db.prepare("SELECT id FROM store_products WHERE id = ? AND store_id = ?")
      .get(storeProductId, contextPharmacy(context));
    if (!listing) throw errors.notFound("Pharmacy product");
    return this.generate(contextPharmacy(context), storeProductId, horizon);
  }

  listProducts(context: RequestContext): ForecastProduct[] {
    return this.infra.db.prepare(`
      SELECT sp.id, COALESCE(p.brand_name, p.generic_name) AS name, p.ndc,
        sp.reorder_point AS reorderPoint, sp.low_stock_threshold AS lowStockThreshold, sp.reorder_target AS reorderTarget
      FROM store_products sp JOIN products p ON p.id = sp.product_id
      WHERE sp.store_id = ? AND sp.active = 1 AND p.active = 1 ORDER BY name, p.ndc
    `).all(contextPharmacy(context)) as ForecastProduct[];
  }

  /** Recompute forecasts for every active listing (called by the worker). */
  refreshAll(): { generated: number } {
    const listings = this.infra.db.prepare(`
      SELECT sp.id, sp.store_id AS storeId FROM store_products sp
      JOIN products p ON p.id = sp.product_id JOIN stores s ON s.id = sp.store_id
      WHERE sp.active = 1 AND p.active = 1 AND s.active = 1
    `).all() as { id: string; storeId: string }[];
    return this.infra.db.transaction(() => {
      for (const listing of listings) {
        for (const horizon of [7, 30, 90] as const) this.generate(listing.storeId, listing.id, horizon);
      }
      return { generated: listings.length * 3 };
    })();
  }

  private generate(storeId: string, storeProductId: string, horizonDays: ForecastHorizon): ForecastView {
    const { db, clock } = this.infra;
    const now = clock.now();
    const today = pharmacyLocalDate(this.infra, storeId, now);
    const start = addDays(today, -89);
    const rows = db.prepare(`
      SELECT i.invoice_date AS day, SUM(l.quantity) AS quantity
      FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.sales_invoice_id
      JOIN store_products sp ON sp.store_id = i.store_id AND sp.product_id = l.product_id
      WHERE sp.id = ? AND i.invoice_date BETWEEN ? AND ?
      GROUP BY i.invoice_date ORDER BY i.invoice_date
    `).all(storeProductId, start, today) as { day: string; quantity: number }[];
    const first = rows[0];
    const days = first ? daysBetween(first.day, today) + 1 : 0;
    const total = rows.reduce((sum, row) => sum + row.quantity, 0);
    const recentDays = Math.min(28, days);
    const recent = rows.filter((row) => row.day >= addDays(today, 1 - recentDays))
      .reduce((sum, row) => sum + row.quantity, 0);
    const predictedUnits = days ? Math.round(horizonDays * (total / days + recent / recentDays) / 2) : 0;
    const view = {
      storeProductId, horizonDays, predictedUnits, modelVersion: BASELINE_MODEL_VERSION,
      insufficientData: days < 28, generatedAt: now.toISOString(),
    };
    db.prepare(`
      INSERT INTO forecasts (id, store_product_id, horizon_days, predicted_units, model_version, insufficient_data, generated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(newId(), storeProductId, horizonDays, predictedUnits, view.modelVersion, Number(view.insufficientData), view.generatedAt);
    return view;
  }
}
