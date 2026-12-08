/**
 * M11 Pharmacy Proximity (F21)
 * Subparts: LocationResolver, DistanceSorter, MapAdapter
 * Test Plan T11, D14 · planned for Iteration 6
 *
 * PRIVACY: the customer's coordinates or ZIP are used in memory for this request
 * only. Never store them, log them, or pass them to analytics (N5, T11 C5).
 * Sort by distance ascending with a stable tie-break (store id) (T11 C1, C2).
 * The list never depends on a map: no map or directions provider -> directionsUrl = null.
 * Schedule II -> no store-level availability revealed (F22).
 */
import type { NearbyPharmacy } from "@pharma/shared";
import { errors } from "../../core/errors";
import type { Infra } from "../../context";
import type { PublicCatalogService } from "../m10-public-catalog/service";

export type Origin = { zip: string } | { lat: number; lng: number };

export class ProximityService {
  constructor(
    private readonly infra: Infra,
    private readonly publicCatalog: PublicCatalogService,
  ) {}

  /** DDS: nearby(productId, locationOrZip) -> PharmacyList. */
  async nearby(productId: string, origin: Origin): Promise<NearbyPharmacy[]> {
    const { db, adapters } = this.infra;
    const location = "zip" in origin ? await adapters.geocoder.resolveZip(origin.zip) : origin;
    if (!location) throw errors.validation("This ZIP code could not be located. Try another ZIP code or use your location.");

    const available = new Set(this.publicCatalog.storesWithStock(productId).map((store) => store.storeId));
    const stores = db.prepare(`
      SELECT id AS storeId, name, address, latitude AS lat, longitude AS lng
      FROM stores WHERE active = 1 AND latitude IS NOT NULL AND longitude IS NOT NULL
    `).all() as { storeId: string; name: string; address: string; lat: number; lng: number }[];
    return stores.filter((store) => available.has(store.storeId))
      .map(({ storeId, name, address, lat, lng }) => ({
        storeId, name, address,
        distanceMiles: haversineMiles(location, { lat, lng }),
        directionsUrl: adapters.geocoder.directionsUrl({ lat, lng }),
      }))
      .sort((a, b) => a.distanceMiles - b.distanceMiles || a.storeId.localeCompare(b.storeId));
  }
}

/** Great-circle distance in miles. */
export function haversineMiles(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const radians = Math.PI / 180;
  const lat = (b.lat - a.lat) * radians;
  const lng = (b.lng - a.lng) * radians;
  const arc = Math.sin(lat / 2) ** 2 +
    Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin(lng / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(Math.min(1, arc)));
}
