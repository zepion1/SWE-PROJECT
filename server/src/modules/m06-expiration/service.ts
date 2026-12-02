/**
 * M06 Expiration Management (F9, F10, F11; UC-07; Test Plan T06, D08) · lists, alerts and removal in Iteration 4
 * Subparts: ExpiryClassifier, AlertScheduler, FEFOAdvisor
 *
 * The date rules below are implemented already because every module that touches
 * stock must agree on them (Design §4: a lot is unsellable from 00:00
 * pharmacy-local time on its expiration date; T06 C1–C3).
 */
import type { ExpiryBucket, ExpiryWindow, LotView } from "@pharma/shared";
import { daysBetween, localDate } from "../../core/clock";
import { errors, notImplemented } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";

/** Design §4 and T06 C2: a lot expiring today is already unsellable. */
export const EXPIRES_ON_IS_SELLABLE = false;

/** DDS: isSellable(lot, date) -> bool. `today` is the store-local date (YYYY-MM-DD). */
export function isSellable(expiresOn: string, today: string): boolean {
  const daysLeft = daysBetween(today, expiresOn);
  return EXPIRES_ON_IS_SELLABLE ? daysLeft >= 0 : daysLeft > 0;
}

/**
 * Bucket a lot for the expiration dashboard (DDS Appendix B.2, T32).
 * Returns null when the lot expires more than 90 days out.
 */
export function classifyExpiry(expiresOn: string, today: string): ExpiryBucket | null {
  if (!isSellable(expiresOn, today)) return "EXPIRED";
  const daysLeft = daysBetween(today, expiresOn);
  if (daysLeft <= 30) return "WITHIN_30";
  if (daysLeft <= 60) return "WITHIN_60";
  if (daysLeft <= 90) return "WITHIN_90";
  return null;
}

export class ExpirationService {
  constructor(private readonly infra: Infra) {}

  /** Today's calendar date in the store's own timezone (DDS §4 "Time"). */
  todayForStore(storeId: string): string {
    return this.localDateAt(storeId, this.infra.clock.now());
  }

  /** The pharmacy-local calendar date of an instant, e.g. the date on a sales invoice. */
  localDateAt(storeId: string, instant: Date): string {
    const row = this.infra.db.prepare("SELECT timezone FROM stores WHERE id = ?").get(storeId) as
      | { timezone: string }
      | undefined;
    if (!row) throw errors.notFound("Store");
    return localDate(instant, row.timezone);
  }

  /** Design M06: listExpiring(storeId, days) -> Lots (expired, or within `days`) for the context pharmacy. */
  listExpiring(context: RequestContext, days: ExpiryWindow): LotView[] {
    throw notImplemented("M06 list expiring lots");
  }

  /** Design M06: recommendFEFO(product, store) -> Lots, earliest-expiring sellable lot first. */
  recommendFefo(context: RequestContext, productId: string): LotView[] {
    throw notImplemented("M06 first-expired-first-out advice");
  }

  /**
   * F11, UC-07: remove lot quantity as a DISPOSAL or SUPPLIER_RETURN GIN through M04.
   * A quantity above calculated lot stock is rejected and creates no GIN.
   * Valuation (unit cost or cash price) is an open question in TODO.md.
   */
  removeStock(
    context: RequestContext,
    input: { lotId: string; quantity: number; source: "DISPOSAL" | "SUPPLIER_RETURN"; reason: string },
  ): { ginId: string; lostValueCents: number } {
    throw notImplemented("M06 stock removal");
  }
}
