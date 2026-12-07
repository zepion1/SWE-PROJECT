/**
 * M06 Expiration Management (F9, F10, F11; UC-07; Test Plan T06, D08) · lists, alerts and removal in Iteration 4
 * Subparts: ExpiryClassifier, AlertScheduler, FEFOAdvisor
 *
 * The date rules below are implemented already because every module that touches
 * stock must agree on them (Design §4: a lot is unsellable from 00:00
 * pharmacy-local time on its expiration date; T06 C1–C3).
 */
import type { ExpiryWindow, LotView } from "@pharma/shared";
import { daysBetween } from "../../core/clock";
import { errors } from "../../core/errors";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import { newId } from "../../core/ids";
import { writeTransaction } from "../../db/connection";
import { classifyExpiry, isSellable, pharmacyLocalDate } from "../../core/stock-expiry";
export { classifyExpiry, isSellable, EXPIRES_ON_IS_SELLABLE } from "../../core/stock-expiry";
import type { StockLedgerService } from "../m04-stock-ledger/service";
import type { Infra } from "../../context";

export interface ExpiringLot extends LotView {
  productId: string;
  productName: string;
  strength: string;
  useFirst: boolean;
}

export class ExpirationService {
  constructor(private readonly infra: Infra, private readonly ledger: StockLedgerService) {}

  todayForStore(storeId: string): string {
    return this.localDateAt(storeId, this.infra.clock.now());
  }

  localDateAt(storeId: string, instant: Date): string {
    return pharmacyLocalDate(this.infra, storeId, instant);
  }

  listExpiring(context: RequestContext, days: ExpiryWindow): ExpiringLot[] {
    const storeId = contextPharmacy(context);
    if (days !== 30 && days !== 60 && days !== 90) throw errors.validation("days must be 30, 60 or 90");
    return this.expiringLots(storeId, this.todayForStore(storeId), days);
  }

  recommendFefo(context: RequestContext, productId: string): LotView[] {
    const storeId = contextPharmacy(context);
    const today = this.todayForStore(storeId);
    return this.lots(storeId).filter((lot) => lot.productId === productId && lot.status === "ACTIVE" &&
      lot.productActive && isSellable(lot.expiresOn, today))
      .map(({ productActive: _productActive, ...lot }) => ({ ...lot, expiryBucket: classifyExpiry(lot.expiresOn, today) }));
  }

  listDailyAlerts(context: RequestContext): { id: string; lotId: string; message: string }[] {
    const storeId = contextPharmacy(context);
    return this.infra.db.prepare(`
      SELECT id, resource_id AS lotId, message FROM alerts WHERE store_id = ? AND alert_date = ?
      AND alert_type IN ('EXPIRED', 'EXPIRING_30', 'EXPIRING_60', 'EXPIRING_90')
      ORDER BY CASE alert_type WHEN 'EXPIRED' THEN 0 WHEN 'EXPIRING_30' THEN 1 WHEN 'EXPIRING_60' THEN 2 ELSE 3 END, message
    `).all(storeId, this.todayForStore(storeId)) as { id: string; lotId: string; message: string }[];
  }

  runDailyAlerts(storeId: string, today: string): { created: number; existing: number } {
    const { db } = this.infra;
    return writeTransaction(db, () => {
      const lots = this.expiringLots(storeId, today, 90);
      const insert = db.prepare(`
        INSERT INTO alerts (id, store_id, alert_type, resource_id, severity, message, alert_date)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (store_id, alert_type, resource_id, alert_date) DO NOTHING
      `);
      let created = 0;
      for (const lot of lots) {
        const expired = lot.expiryBucket === "EXPIRED";
        const type = expired ? "EXPIRED" : lot.expiryBucket?.replace("WITHIN_", "EXPIRING_");
        const description = expired ? "has expired" : `expires on ${lot.expiresOn}`;
        created += insert.run(newId(), storeId, type, lot.lotId, expired ? "CRITICAL" : "WARNING",
          `${lot.productName} (${lot.lotNumber}) ${description}`, today).changes;
      }
      return { created, existing: lots.length - created };
    });
  }

  removeStock(
    context: RequestContext,
    input: { lotId: string; quantity: number; source: "DISPOSAL" | "SUPPLIER_RETURN"; reason: string },
  ): { ginId: string; ginNumber: string; lostValueCents: number } {
    const result = this.ledger.createGIN(context, {
      source: input.source, reason: input.reason, lines: [{ lotId: input.lotId, quantity: input.quantity }],
    });
    return { ginId: result.documentId, ginNumber: result.number, lostValueCents: result.lostValueCents };
  }

  private expiringLots(storeId: string, today: string, days: ExpiryWindow): ExpiringLot[] {
    const lots = this.lots(storeId);
    const firstSellable = new Map<string, string>();
    for (const lot of lots) {
      if (lot.productActive && lot.status === "ACTIVE" && isSellable(lot.expiresOn, today) && !firstSellable.has(lot.productId)) {
        firstSellable.set(lot.productId, lot.lotId);
      }
    }
    return lots
      .filter((lot) => daysBetween(today, lot.expiresOn) <= days)
      .map(({ productActive: _productActive, ...lot }) => ({
        ...lot,
        status: lot.status === "ACTIVE" && !isSellable(lot.expiresOn, today) ? "EXPIRED" : lot.status,
        expiryBucket: classifyExpiry(lot.expiresOn, today),
        useFirst: firstSellable.get(lot.productId) === lot.lotId,
      }));
  }

  private lots(storeId: string): (Omit<ExpiringLot, "expiryBucket" | "useFirst"> & { productActive: number })[] {
    return this.infra.db.prepare(`
      SELECT ls.lot_id AS lotId, l.lot_number AS lotNumber, l.supplier_id AS supplierId,
        l.expires_on AS expiresOn, ls.on_hand AS onHand, l.status,
        p.id AS productId, COALESCE(p.brand_name, p.generic_name) AS productName, p.strength,
        p.active AND sp.active AS productActive
      FROM lot_stock ls JOIN lots l ON l.id = ls.lot_id
      JOIN products p ON p.id = ls.product_id JOIN store_products sp ON sp.id = l.store_product_id
      WHERE ls.store_id = ? AND ls.on_hand > 0
      ORDER BY l.expires_on, l.id
    `).all(storeId) as (Omit<ExpiringLot, "expiryBucket" | "useFirst"> & { productActive: number })[];
  }
}
