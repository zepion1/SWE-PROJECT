import type { ExpiryBucket } from "@pharma/shared";
import type { Infra } from "../context";
import { daysBetween, localDate } from "./clock";
import { errors } from "./errors";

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

export function pharmacyLocalDate(infra: Infra, storeId: string, instant: Date): string {
  const row = infra.db.prepare("SELECT timezone FROM stores WHERE id = ?").get(storeId) as
    | { timezone: string }
    | undefined;
  if (!row) throw errors.notFound("Store");
  return localDate(instant, row.timezone);
}

