/**
 * M10 Public Catalog and Availability (F19, F20, F22)
 * Subparts: PublicProjection, AvailabilityClassifier
 * Test Plan T10, D12, D13 · planned for Iteration 5
 *
 * PRIVACY RULES (enforced here, before anything leaves the server):
 * - never return quantities: only PUBLIC_AVAILABILITY labels (T10 C2)
 * - Schedule II -> "Contact pharmacy for availability" (T10 C5, F22)
 * - availability counts only ACTIVE, sellable (unexpired) lots; all expired -> Out of Stock
 * - inactive products/listings are omitted
 * - cash price as a decimal string + INSURANCE_PRICING_NOTE (T10 C1)
 */
import { INSURANCE_PRICING_NOTE, PUBLIC_AVAILABILITY, type PublicAvailability, type PublicProductResult, type ScheduleClass } from "@pharma/shared";
import { isSellable } from "../../core/stock-expiry";
import type { Infra } from "../../context";
import type { ExpirationService } from "../m06-expiration/service";

interface Listing {
  productId: string;
  storeId: string;
  brandName: string | null;
  genericName: string;
  ndc: string;
  strength: string;
  dosageForm: string;
  scheduleClass: ScheduleClass;
  price: number;
  threshold: number;
}

const availabilityRank = { OUT_OF_STOCK: 0, LOW_STOCK: 1, IN_STOCK: 2, CONTACT_PHARMACY: 0 };

export interface PublicSearchQuery {
  q: string;
  storeId?: string;
}

export class PublicCatalogService {
  constructor(
    private readonly infra: Infra,
    private readonly expiration: ExpirationService,
  ) {}

  /** DDS: searchProducts(query, storeFilter) -> PublicSearchResult. */
  searchProducts(query: PublicSearchQuery): PublicProductResult[] {
    const term = query.q.trim().toLowerCase();
    const listings = this.listings(query.storeId);
    const results = new Map<string, PublicProductResult & { availabilityKey: PublicAvailability }>();
    for (const row of listings) {
      if (!term || ![row.brandName, row.genericName, row.ndc].some((value) => value?.toLowerCase().includes(term))) continue;
      const availability = this.availability(row);
      const previous = results.get(row.productId);
      if (previous && availabilityRank[availability] <= availabilityRank[previous.availabilityKey]) continue;
      results.set(row.productId, {
        availabilityKey: availability, productId: row.productId, name: row.brandName ?? row.genericName, genericName: row.genericName,
        strength: row.strength, dosageForm: row.dosageForm, availability: PUBLIC_AVAILABILITY[availability],
        cashPrice: (row.price / 100).toFixed(2), pricingNote: INSURANCE_PRICING_NOTE,
        genericAlternatives: [...new Map(listings.filter((item) => item.productId !== row.productId &&
          !item.brandName && item.genericName === row.genericName && item.strength === row.strength &&
          item.dosageForm === row.dosageForm)
          .map((item) => [item.productId, { productId: item.productId, name: item.genericName }])).values()],
      });
    }
    return [...results.values()].slice(0, 100).map(({ availabilityKey, ...product }) => product);
  }

  /** Stores where the product is publicly "In Stock" or "Low Stock" (used by M11). */
  storesWithStock(productId: string): { storeId: string; availability: PublicAvailability }[] {
    return this.listings(undefined, productId)
      .map((row) => ({ storeId: row.storeId, availability: this.availability(row) }))
      .filter(({ availability }) => availability === "IN_STOCK" || availability === "LOW_STOCK");
  }

  private listings(storeId?: string, productId?: string): Listing[] {
    return this.infra.db.prepare(`
      SELECT p.id AS productId, p.brand_name AS brandName, p.generic_name AS genericName,
        p.ndc, p.strength, p.dosage_form AS dosageForm, p.schedule_class AS scheduleClass,
        sp.store_id AS storeId, sp.cash_price_cents AS price, sp.low_stock_threshold AS threshold
      FROM store_products sp JOIN products p ON p.id = sp.product_id JOIN stores s ON s.id = sp.store_id
      WHERE p.active = 1 AND sp.active = 1 AND s.active = 1
        AND (? IS NULL OR sp.store_id = ?) AND (? IS NULL OR p.id = ?)
      ORDER BY p.generic_name, p.id, sp.cash_price_cents, sp.store_id
    `).all(storeId ?? null, storeId ?? null, productId ?? null, productId ?? null) as Listing[];
  }

  private availability(row: Listing): PublicAvailability {
    if (row.scheduleClass === "II") return "CONTACT_PHARMACY";
    const today = this.expiration.todayForStore(row.storeId);
    const lots = this.infra.db.prepare(`
      SELECT expires_on AS expiresOn, on_hand AS onHand FROM lot_stock JOIN lots ON lots.id = lot_stock.lot_id
      WHERE store_id = ? AND product_id = ? AND on_hand > 0 AND lots.status = 'ACTIVE'
    `).all(row.storeId, row.productId) as { expiresOn: string; onHand: number }[];
    return classifyAvailability(lots.filter((lot) => isSellable(lot.expiresOn, today))
      .reduce((sum, lot) => sum + lot.onHand, 0), row.threshold, row.scheduleClass);
  }
}

/**
 * AvailabilityClassifier (Design §4): Out of Stock when sellable stock is 0, Low Stock
 * when it is positive and at or below the pharmacy's low-stock threshold, In Stock
 * above it. Schedule II always returns CONTACT_PHARMACY (F22).
 */
export function classifyAvailability(
  sellableQty: number,
  lowStockThreshold: number,
  scheduleClass: ScheduleClass,
): PublicAvailability {
  if (scheduleClass === "II") return "CONTACT_PHARMACY";
  if (sellableQty <= 0) return "OUT_OF_STOCK";
  return sellableQty <= lowStockThreshold ? "LOW_STOCK" : "IN_STOCK";
}
