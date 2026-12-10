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
  storeProductId: string;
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
    if (!term) return [];
    const { db } = this.infra;
    const hasListing = `
      EXISTS (SELECT 1 FROM store_products sp JOIN stores s ON s.id = sp.store_id
        WHERE sp.product_id = p.id AND sp.active = 1 AND s.active = 1 AND (? IS NULL OR sp.store_id = ?))
    `;
    const storeId = query.storeId ?? null;
    const indexed = [...term].length >= 3;
    const match = indexed
      ? { clause: "p.rowid IN (SELECT rowid FROM product_search WHERE product_search MATCH ?)", parameters: [`"${term.replaceAll('"', '""')}"`] }
      : { clause: "(instr(lower(p.brand_name), ?) > 0 OR instr(lower(p.generic_name), ?) > 0 OR instr(p.ndc, ?) > 0)",
        parameters: [term, term, term] };
    const matches = db.prepare(`
      SELECT p.id FROM products p WHERE p.active = 1 AND ${match.clause} AND ${hasListing}
      ORDER BY p.generic_name, p.id LIMIT 100
    `).all(...match.parameters, storeId, storeId) as { id: string }[];
    const alternatives = db.prepare(`
      SELECT p.id AS productId, p.generic_name AS name FROM products p
      WHERE p.active = 1 AND p.brand_name IS NULL AND p.generic_name = ?
        AND p.strength = ? AND p.dosage_form = ? AND p.id <> ? AND ${hasListing}
      ORDER BY p.id
    `);
    const results = new Map<string, PublicProductResult & { availabilityKey: PublicAvailability }>();
    for (const { id } of matches) {
      for (const row of this.listingsWithAvailability(id, query.storeId)) {
        const { availability } = row;
        const previous = results.get(id);
        if (previous && availabilityRank[availability] <= availabilityRank[previous.availabilityKey]) continue;
        results.set(id, {
          availabilityKey: availability, productId: id, name: row.brandName ?? row.genericName, genericName: row.genericName,
          strength: row.strength, dosageForm: row.dosageForm, availability: PUBLIC_AVAILABILITY[availability],
          cashPrice: (row.price / 100).toFixed(2), pricingNote: INSURANCE_PRICING_NOTE,
          genericAlternatives: previous?.genericAlternatives ?? alternatives.all(row.genericName, row.strength, row.dosageForm,
            id, storeId, storeId) as PublicProductResult["genericAlternatives"],
        });
      }
    }
    return [...results.values()].slice(0, 100).map(({ availabilityKey, ...product }) => product);
  }

  /** Stores where the product is publicly "In Stock" or "Low Stock" (used by M11). */
  storesWithStock(productId: string): { storeId: string; availability: PublicAvailability }[] {
    return this.listingsWithAvailability(productId)
      .map(({ storeId, availability }) => ({ storeId, availability }))
      .filter(({ availability }) => availability === "IN_STOCK" || availability === "LOW_STOCK");
  }

  private listingsWithAvailability(productId: string, storeId?: string): (Listing & { availability: PublicAvailability })[] {
    const { db } = this.infra;
    const listings = db.prepare(`
      SELECT p.id AS productId, p.brand_name AS brandName, p.generic_name AS genericName,
        sp.id AS storeProductId, p.ndc, p.strength, p.dosage_form AS dosageForm, p.schedule_class AS scheduleClass,
        sp.store_id AS storeId, sp.cash_price_cents AS price, sp.low_stock_threshold AS threshold
      FROM store_products sp JOIN products p ON p.id = sp.product_id JOIN stores s ON s.id = sp.store_id
      WHERE p.active = 1 AND sp.active = 1 AND s.active = 1
        AND p.id = ? AND (? IS NULL OR sp.store_id = ?)
      ORDER BY p.generic_name, p.id, sp.cash_price_cents, sp.store_id
    `).all(productId, storeId ?? null, storeId ?? null) as Listing[];
    if (listings.length === 0) return [];
    if (listings[0]?.scheduleClass === "II") {
      return listings.map(row => ({ ...row, availability: "CONTACT_PHARMACY" }));
    }
    const lots = db.prepare(`
      SELECT l.store_product_id AS listingId, l.expires_on AS expiresOn, ls.on_hand AS onHand
      FROM store_products sp JOIN lots l ON l.store_product_id = sp.id
      JOIN lot_stock ls ON ls.lot_id = l.id
      WHERE sp.product_id = ? AND sp.active = 1 AND (? IS NULL OR sp.store_id = ?)
        AND l.status = 'ACTIVE' AND ls.on_hand > 0
    `).all(productId, storeId ?? null, storeId ?? null) as { listingId: string; expiresOn: string; onHand: number }[];
    const storeByListing = new Map(listings.map(row => [row.storeProductId, row.storeId]));
    const todayByStore = new Map<string, string>();
    const quantities = new Map<string, number>();
    for (const lot of lots) {
      const pharmacy = storeByListing.get(lot.listingId);
      if (!pharmacy) continue;
      let today = todayByStore.get(pharmacy);
      if (!today) {
        today = this.expiration.todayForStore(pharmacy);
        todayByStore.set(pharmacy, today);
      }
      if (isSellable(lot.expiresOn, today)) {
        quantities.set(lot.listingId, (quantities.get(lot.listingId) ?? 0) + lot.onHand);
      }
    }
    return listings.map(row => ({
      ...row,
      availability: classifyAvailability(quantities.get(row.storeProductId) ?? 0, row.threshold, row.scheduleClass),
    }));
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
