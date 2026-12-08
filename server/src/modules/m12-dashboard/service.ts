/**
 * M12 Dashboard and Alerts (F9, F10, F13, F24)
 * Subparts: DashboardQuery, AlertPublisher
 * Test Plan T12, D15 · planned for Iteration 5
 *
 * - Dashboard reflects committed state only; if analytics (forecasts) fail,
 *   set analyticsUnavailable = true but STILL return inventory panels (T48).
 * - runDailyAlerts upserts into `alerts` (UNIQUE per store/type/resource/day), so
 *   running it twice on the same day creates no duplicates (T15). Alerts go to
 *   that store's Pharmacist/Manager and Technician only (T33).
 */
import type { DashboardSummary } from "@pharma/shared";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import { classifyExpiry } from "../../core/stock-expiry";
import { newId } from "../../core/ids";
import type { OrderingService } from "../m07-ordering/service";
import type { Infra } from "../../context";
import type { ExpirationService } from "../m06-expiration/service";

export class DashboardService {
  constructor(
    private readonly infra: Infra,
    private readonly expiration: ExpirationService,
    private readonly ordering: OrderingService,
  ) {}

  /** Design M12: getDashboard(storeId) -> DashboardDTO, for the context pharmacy. */
  getDashboard(context: RequestContext): DashboardSummary {
    const { db, clock } = this.infra;
    const storeId = contextPharmacy(context);
    const today = this.expiration.todayForStore(storeId);
    const lots = db.prepare(`
      SELECT l.id AS lotId, COALESCE(p.brand_name, p.generic_name) AS productName, l.expires_on AS expiresOn
      FROM lot_stock ls JOIN lots l ON l.id = ls.lot_id JOIN products p ON p.id = ls.product_id
      WHERE ls.store_id = ? AND ls.on_hand > 0 ORDER BY l.expires_on, l.id
    `).all(storeId) as { lotId: string; productName: string; expiresOn: string }[];
    const expiring = lots.flatMap(({ lotId, productName, expiresOn }) => {
      const bucket = classifyExpiry(expiresOn, today);
      return bucket ? [{ lotId, productName, bucket }] : [];
    });
    const pendingOrders = this.ordering.listOrders(context)
      .filter(({ status }) => status !== "RECEIVED" && status !== "CANCELED" && status !== "CLOSED_FOR_RECEIVING")
      .map(({ id, status }) => ({ orderId: id, status }));
    let aiAlerts: DashboardSummary["aiAlerts"] = [];
    let analyticsUnavailable = false;
    if (context.role === "PHARMACIST_MANAGER") {
      try {
        aiAlerts = db.prepare(`
          SELECT r.id AS alertId, CASE WHEN r.kind = 'REORDER' THEN 'REORDER' ELSE 'AI_RECOMMENDATION' END AS type,
            COALESCE(p.brand_name,p.generic_name) || ': ' || r.reason AS message
          FROM recommendations r JOIN store_products sp ON sp.id = r.store_product_id
          JOIN products p ON p.id = sp.product_id
          WHERE sp.store_id = ? AND sp.active = 1 AND p.active = 1 AND r.status = 'PROPOSED'
            AND (r.kind <> 'UNUSUAL_ACTIVITY' OR r.activity_date IS NOT NULL)
          ORDER BY r.created_at DESC, r.id
        `).all(storeId) as DashboardSummary["aiAlerts"];
      } catch {
        analyticsUnavailable = true;
      }
    }
    return { storeId, lowStock: this.lowStock(storeId, today), expiring, pendingOrders, aiAlerts,
      analyticsUnavailable, asOf: clock.now().toISOString() };
  }

  /** Design M12: runDailyAlerts(storeId, date) -> Summary. `date` is the store-local date. */
  runDailyAlerts(storeId: string, date: string): { created: number; existing: number } {
    return this.infra.db.transaction(() => {
      const result = this.expiration.runDailyAlerts(storeId, date);
      const insert = this.infra.db.prepare(`
        INSERT INTO alerts (id, store_id, alert_type, resource_id, message, alert_date)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(store_id, alert_type, resource_id, alert_date) DO NOTHING
      `);
      const publish = (type: string, id: string, message: string) => {
        if (insert.run(newId(), storeId, type, id, message, date).changes) result.created++;
        else result.existing++;
      };
      for (const item of this.lowStock(storeId, date)) publish("LOW_STOCK", item.productId, `${item.name} is low on sellable stock.`);
      const reorder = this.infra.db.prepare(`
        SELECT r.id, r.reason FROM recommendations r JOIN store_products sp ON sp.id = r.store_product_id
        WHERE sp.store_id = ? AND r.kind = 'REORDER' AND r.status = 'PROPOSED'
      `).all(storeId) as { id: string; reason: string }[];
      for (const item of reorder) publish("REORDER", item.id, item.reason);
      return result;
    })();
  }

  private lowStock(storeId: string, today: string): DashboardSummary["lowStock"] {
    return this.infra.db.prepare(`
      WITH stock AS (
        SELECT p.id AS productId, COALESCE(p.brand_name, p.generic_name) AS name,
          sp.low_stock_threshold AS lowStockThreshold, COALESCE((
            SELECT SUM(ls.on_hand) FROM lot_stock ls JOIN lots l ON l.id = ls.lot_id
            WHERE l.store_product_id = sp.id AND l.status = 'ACTIVE' AND l.expires_on > ?
          ), 0) AS sellableQty
        FROM store_products sp JOIN products p ON p.id = sp.product_id
        WHERE sp.store_id = ? AND sp.active = 1 AND p.active = 1
      )
      SELECT productId, name, lowStockThreshold, sellableQty
      FROM stock WHERE sellableQty <= lowStockThreshold ORDER BY name, productId
    `).all(today, storeId) as DashboardSummary["lowStock"];
  }
}
