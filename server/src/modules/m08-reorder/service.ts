/**
 * M08 Reorder Rules and Suggestions (F13, F15, F17, F18)
 * Subparts: ThresholdEngine, SuggestionComposer
 * Test Plan T08, D10 · planned for Iteration 5
 *
 * ADVISORY ONLY (F18): this module may create recommendations and, after a
 * PHARMACIST_MANAGER accepts or edits one, a DRAFT order via M07. It never
 * changes stock and never approves or sends an order (T10).
 * Missing forecast -> fall back to the manual reorder_point (T66).
 */
import type { RecommendationStatus, RecommendationView } from "@pharma/shared";
import { errors } from "../../core/errors";
import { contextPharmacy, serviceContext, type RequestContext } from "../../core/request-context";
import { addDays, daysBetween, localDate } from "../../core/clock";
import { pharmacyLocalDate } from "../../core/stock-expiry";
import { newId } from "../../core/ids";
import { writeTransaction } from "../../db/connection";
import type { Infra } from "../../context";
import type { OrderingService } from "../m07-ordering/service";
import type { ForecastingService } from "../m09-forecasting/service";
import type { AuditPort } from "../../core/audit-port";

export type ReviewDecision =
  | { decision: "ACCEPT" }
  | { decision: "EDIT"; qty: number }
  | { decision: "REJECT" };

const recommendationSelect = `
  SELECT r.id, r.store_product_id AS storeProductId, r.kind, r.suggested_qty AS suggestedQty,
    r.reason, r.status, r.model_version AS modelVersion, COALESCE(p.brand_name,p.generic_name) AS productName,
    o.id AS draftOrderId, o.status AS orderStatus
  FROM recommendations r JOIN store_products sp ON sp.id = r.store_product_id
  JOIN products p ON p.id = sp.product_id
  LEFT JOIN purchase_orders o ON o.source_recommendation_id = r.id
`;

export class ReorderService {
  constructor(
    private readonly infra: Infra,
    private readonly forecasting: ForecastingService,
    private readonly ordering: OrderingService,
    private readonly audit: AuditPort,
  ) {}

  /** DDS: evaluateReorder(storeProductId) -> Suggestion (PROPOSED), or null if above threshold. */
  evaluateReorder(context: RequestContext, storeProductId: string): RecommendationView | null {
    return writeTransaction(this.infra.db, () => this.evaluate(context, storeProductId));
  }

  private evaluate(context: RequestContext, storeProductId: string): RecommendationView | null {
    const { db, clock } = this.infra;
    const storeId = contextPharmacy(context);
    const today = pharmacyLocalDate(this.infra, storeId, clock.now());
    const row = db.prepare(`
      SELECT sp.reorder_point AS point, sp.reorder_target AS target, sp.product_id AS productId, COALESCE((
        SELECT SUM(ls.on_hand) FROM lot_stock ls JOIN lots l ON l.id = ls.lot_id
        WHERE l.store_product_id = sp.id AND l.status = 'ACTIVE' AND l.expires_on > ?
      ), 0) AS sellable
      FROM store_products sp JOIN products p ON p.id = sp.product_id
      WHERE sp.id = ? AND sp.store_id = ? AND sp.active = 1 AND p.active = 1
    `).get(today, storeProductId, storeId) as { point: number; target: number | null; productId: string; sellable: number } | undefined;
    if (!row) throw errors.notFound("Active pharmacy product");
    const supplier = this.supplier(row.productId);
    let predicted = 0;
    let model: string | null = null;
    const forecast = this.forecastIfAvailable(context, storeProductId);
    if (forecast && !forecast.insufficientData) {
      predicted = Math.ceil(forecast.predictedUnits * (supplier?.leadDays ?? 0) / 30);
      model = forecast.modelVersion;
    }
    const trigger = Math.max(row.point, predicted);
    if (row.sellable > trigger) return null;
    const target = Math.max(trigger + 1, row.target ?? trigger * 2);
    const qty = target - row.sellable;
    const reason = `Sellable stock: ${row.sellable}. Configured reorder point: ${row.point}. ` +
      (model ? `Forecast during supplier lead time: ${predicted} units. ` : "Using the configured reorder point. ") +
      `Recommended reorder point: ${trigger}. Target stock: ${target}. Suggested order: ${qty} units.`;
    const existing = db.prepare(`
      SELECT id, reason, status FROM recommendations WHERE store_product_id = ? AND kind = 'REORDER'
      ORDER BY rowid DESC LIMIT 1
    `).get(storeProductId) as { id: string; reason: string; status: RecommendationStatus } | undefined;
    if (existing?.reason === reason) return existing.status === "PROPOSED" ? this.get(storeId, existing.id) : null;
    const id = existing?.status === "PROPOSED" ? existing.id : newId();
    db.prepare(`
      INSERT INTO recommendations (id, store_product_id, kind, suggested_qty, reason, model_version, created_at)
      VALUES (?, ?, 'REORDER', ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET suggested_qty = excluded.suggested_qty, reason = excluded.reason,
        model_version = excluded.model_version
    `).run(id, storeProductId, qty, reason, model, clock.now().toISOString());
    return this.get(storeId, id);
  }

  listRecommendations(context: RequestContext): RecommendationView[] {
    const storeId = contextPharmacy(context);
    return this.infra.db.prepare(`${recommendationSelect} WHERE sp.store_id = ?
        AND (r.kind <> 'UNUSUAL_ACTIVITY' OR r.activity_date IS NOT NULL OR r.status <> 'PROPOSED')
      ORDER BY r.created_at DESC, r.id`).all(storeId) as RecommendationView[];
  }

  /** DDS: reviewSuggestion(id, decision, qty) -> Result. */
  reviewSuggestion(context: RequestContext, recommendationId: string, review: ReviewDecision): RecommendationView {
    const storeId = contextPharmacy(context);
    if (context.role !== "PHARMACIST_MANAGER") throw errors.forbidden();
    const { db, clock } = this.infra;
    return writeTransaction(db, () => {
      const before = this.get(storeId, recommendationId);
      if (before.status !== "PROPOSED") throw errors.conflict("This recommendation has already been reviewed");
      const qty = review.decision === "EDIT" ? review.qty : before.suggestedQty;
      if (review.decision !== "REJECT" && before.kind === "REORDER") {
        if (qty === null || !Number.isSafeInteger(qty) || qty <= 0) throw errors.validation("Enter a positive order quantity");
        const current = this.evaluate(context, before.storeProductId);
        if (current?.id !== recommendationId || current.reason !== before.reason) {
          throw errors.conflict("Stock or forecast changed. Refresh recommendations before reviewing.");
        }
        const { product_id: productId } = db.prepare("SELECT product_id FROM store_products WHERE id = ?")
          .get(before.storeProductId) as { product_id: string };
        const supplier = this.supplier(productId);
        if (!supplier) throw errors.conflict("Set a supplier price for this product before creating a draft order");
        this.ordering.draftOrder(context, { supplierId: supplier.id, lines: [{ productId, quantity: qty }],
          sourceRecommendationId: recommendationId });
      }
      const status = { ACCEPT: "ACCEPTED", EDIT: "EDITED", REJECT: "REJECTED" }[review.decision];
      db.prepare("UPDATE recommendations SET status = ?, final_qty = ?, reviewer_id = ?, reviewed_at = ? WHERE id = ?")
        .run(status, review.decision === "REJECT" ? null : qty, context.actorId, clock.now().toISOString(), recommendationId);
      const after = this.get(storeId, recommendationId);
      this.audit.record({ context, action: "RECOMMENDATION_REVIEWED", entityType: "recommendation", entityId: recommendationId, before, after });
      return after;
    });
  }

  evaluateInventoryActivity(context: RequestContext, storeProductId: string): void {
    const { db, clock } = this.infra;
    const storeId = contextPharmacy(context);
    const now = clock.now();
    const listing = db.prepare(`
      SELECT sp.product_id AS productId, s.timezone
      FROM store_products sp JOIN stores s ON s.id = sp.store_id
      WHERE sp.id = ? AND sp.store_id = ?
    `).get(storeProductId, storeId) as { productId: string; timezone: string } | undefined;
    if (!listing) throw errors.notFound("Pharmacy product");
    const today = localDate(now, listing.timezone);

    writeTransaction(db, () => {
      // Include yesterday so the midnight job can evaluate a complete day.
      const yesterday = addDays(today, -1);
      const firstDay = addDays(yesterday, -30);
      const utcLowerBound = `${addDays(firstDay, -1)}T00:00:00.000Z`;
      const end = now.toISOString();
      const movement = db.prepare(`
        SELECT d.created_at AS postedAt, SUM(l.quantity) AS quantity
        FROM grns d JOIN grn_lines l ON l.grn_id = d.id
        WHERE d.store_id = ? AND l.product_id = ? AND d.created_at BETWEEN ? AND ?
        GROUP BY d.id
        UNION ALL
        SELECT d.created_at AS postedAt, SUM(l.quantity) AS quantity
        FROM gins d JOIN gin_lines l ON l.gin_id = d.id
        WHERE d.store_id = ? AND l.product_id = ? AND d.created_at BETWEEN ? AND ?
        GROUP BY d.id
      `).all(storeId, listing.productId, utcLowerBound, end, storeId, listing.productId, utcLowerBound, end) as { postedAt: string; quantity: number }[];
      const totals = new Map<string, number>();
      for (const { postedAt, quantity } of movement) {
        const day = localDate(new Date(postedAt), listing.timezone);
        totals.set(day, (totals.get(day) ?? 0) + quantity);
      }
      const saveWarning = db.prepare(`
        INSERT INTO recommendations (id, store_product_id, kind, reason, created_at, activity_date)
        VALUES (?, ?, 'UNUSUAL_ACTIVITY', ?, ?, ?)
        ON CONFLICT(store_product_id, activity_date) DO UPDATE SET reason = excluded.reason
        WHERE recommendations.status = 'PROPOSED'
      `);
      for (const day of [yesterday, today]) {
        const units = totals.get(day) ?? 0;
        const start = addDays(day, -30);
        const history = [...totals].reduce((sum, [date, quantity]) =>
          date >= start && date < day ? sum + quantity : sum, 0);
        // 3 × the 30-day average is history / 10. Compare integers at the boundary.
        if (units <= 5 || units * 10 <= history) continue;
        const average = (history / 30).toFixed(1);
        const reason = `${units} units received or issued on ${day} · Prior 30-day average: ${average} units/day`;
        saveWarning.run(newId(), storeProductId, reason, end, day);
      }

      const forecast = this.forecastIfAvailable(context, storeProductId);
      if (!forecast || forecast.insufficientData) return;
      const lots = db.prepare(`
        SELECT l.lot_number AS number,l.expires_on AS expiry,ls.on_hand AS quantity
        FROM lots l JOIN lot_stock ls ON ls.lot_id = l.id
        WHERE l.store_product_id = ? AND l.status = 'ACTIVE' AND ls.on_hand > 0
          AND l.expires_on > ? AND l.expires_on <= ?
        ORDER BY l.expires_on, l.id
      `).all(storeProductId, today, addDays(today, 30)) as { number: string; expiry: string; quantity: number }[];
      let earlierStock = 0;
      const risk: string[] = [];
      for (const lot of lots) {
        const demand = Math.floor(forecast.predictedUnits * daysBetween(today, lot.expiry) / 30);
        const atRisk = lot.quantity - Math.max(0, demand - earlierStock);
        if (atRisk > 0) risk.push(`Lot ${lot.number} expires ${lot.expiry}. ${atRisk} of ${lot.quantity} units may remain unsold.`);
        earlierStock += lot.quantity;
      }
      if (risk.length) this.recordWarning(storeProductId, "EXPIRY_RISK", risk.join(" "), forecast.modelVersion);
    });
  }

  private recordWarning(storeProductId: string, kind: "EXPIRY_RISK", reason: string, model: string | null = null) {
    const { db, clock } = this.infra;
    db.prepare(`
      INSERT INTO recommendations (id, store_product_id, kind, reason, model_version, created_at)
      SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM recommendations WHERE store_product_id = ? AND kind = ? AND reason = ?
      )
    `).run(newId(), storeProductId, kind, reason, model, clock.now().toISOString(), storeProductId, kind, reason);
  }

  updateSettings(context: RequestContext, listingId: string,
    settings: { reorderPoint: number; lowStockThreshold: number; reorderTarget: number | null }): void {
    if (context.role !== "PHARMACIST_MANAGER") throw errors.forbidden();
    if (settings.reorderTarget !== null && settings.reorderTarget <= settings.reorderPoint) {
      throw errors.validation("Target stock must be greater than the reorder point");
    }
    const storeId = contextPharmacy(context);
    const { db } = this.infra;
    writeTransaction(db, () => {
      const before = db.prepare(`
        SELECT reorder_point AS reorderPoint, low_stock_threshold AS lowStockThreshold, reorder_target AS reorderTarget
        FROM store_products WHERE id = ? AND store_id = ? AND active = 1
      `).get(listingId, storeId);
      if (!before) throw errors.notFound("Active pharmacy product");
      db.prepare("UPDATE store_products SET reorder_point = ?, low_stock_threshold = ?, reorder_target = ? WHERE id = ?")
        .run(settings.reorderPoint, settings.lowStockThreshold, settings.reorderTarget, listingId);
      this.audit.record({ context, action: "REORDER_SETTINGS_UPDATED", entityType: "store_product", entityId: listingId,
        before, after: settings });
    });
  }

  evaluateStore(storeId: string): { proposed: number } {
    const context = serviceContext("WORKER", `reorder:${storeId}`, storeId);
    const listings = this.infra.db.prepare(`
      SELECT sp.id FROM store_products sp JOIN products p ON p.id = sp.product_id
      WHERE sp.store_id = ? AND sp.active = 1 AND p.active = 1
    `).all(storeId) as { id: string }[];
    let proposed = 0;
    for (const { id } of listings) {
      if (this.evaluateReorder(context, id)) proposed++;
      this.evaluateInventoryActivity(context, id);
    }
    return { proposed };
  }

  private forecastIfAvailable(context: RequestContext, storeProductId: string) {
    try {
      return this.forecasting.forecast(context, storeProductId, 30);
    } catch {
      return null;
    }
  }

  private supplier(productId: string) {
    return this.infra.db.prepare(`
      SELECT s.id, s.lead_days AS leadDays FROM supplier_products sp JOIN suppliers s ON s.id = sp.supplier_id
      WHERE sp.product_id = ? AND s.active = 1 ORDER BY sp.unit_cost_cents, s.lead_days, s.id LIMIT 1
    `).get(productId) as { id: string; leadDays: number } | undefined;
  }

  private get(storeId: string, id: string): RecommendationView {
    const recommendation = this.infra.db.prepare(`${recommendationSelect} WHERE sp.store_id = ? AND r.id = ?`).get(storeId, id);
    if (!recommendation) throw errors.notFound("Recommendation");
    return recommendation as RecommendationView;
  }
}
