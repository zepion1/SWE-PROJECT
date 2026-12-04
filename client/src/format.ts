import type { ExpiryBucket, LotStatus, PurchaseOrderStatus } from "@pharma/shared";

/** Whole cents to a display amount, e.g. 4000 -> "$40.00". */
export function formatCents(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/** A dollar amount typed by staff ("4", "4.5", "$4.00") to whole cents; null when it isn't one. */
export function parseDollars(text: string): number | null {
  const cleaned = text.trim().replace(/^\$/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

/** Cents as an input value without the currency sign, e.g. 400 -> "4.00". */
export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** "2026-11-28T17:00:00.000Z" -> "Nov 28, 2026". Date-only strings are shown as written. */
export function formatDate(value: string): string {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export const ORDER_STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  DRAFT: "Draft",
  APPROVED: "Approved",
  SENT: "Sent",
  PARTIALLY_RECEIVED: "Partially received",
  CLOSED_FOR_RECEIVING: "Closed for receiving",
  RECEIVED: "Received",
  CANCELED: "Rejected",
};

export const LOT_STATUS_LABELS: Record<LotStatus, string> = {
  ACTIVE: "Sellable",
  QUARANTINED: "Quarantined",
  DEPLETED: "Empty",
  EXPIRED: "Expired",
};

export const EXPIRY_LABELS: Record<ExpiryBucket, string> = {
  EXPIRED: "Expired",
  WITHIN_30: "Expires within 30 days",
  WITHIN_60: "Expires within 60 days",
  WITHIN_90: "Expires within 90 days",
};
