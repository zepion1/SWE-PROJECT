/**
 * Ports to external systems (DDS §3.1: "External systems are behind adapters").
 * Modules depend on these interfaces only, never on a concrete vendor SDK.
 * Adapters may NOT write stock directly; they call application services.
 */

export interface SupplierPort {
  /** Transmit an APPROVED purchase order. Must be idempotent per `idempotencyKey` (T65). */
  sendOrder(input: {
    orderId: string;
    supplierId: string;
    lines: { productId: string; qty: number; unitPriceCents: number; estimatedTaxCents: number }[];
    idempotencyKey: string;
  }): Promise<{ confirmationId: string }>;
}

export interface GeocoderPort {
  /** Resolve a US ZIP code to coordinates. Returns null when unknown. Never persist the input. */
  resolveZip(zip: string): Promise<{ lat: number; lng: number } | null>;
  /** Build a directions link to a store, or null if the map provider is unavailable. */
  directionsUrl(to: { lat: number; lng: number }): string | null;
}

export interface MailPort {
  /** Deliver an email. Rejects when the provider cannot accept it. */
  send(message: { to: string; subject: string; text: string }): Promise<void>;
}

/** Generates the 6-digit one-time code emailed at staff sign-in (UC-02). */
export interface OneTimeCodePort {
  generate(): string;
}

/** POS events are HMAC-signed by the store's POS system (M14, T17). */
export interface PosSignaturePort {
  verify(rawBody: string, signature: string | undefined): boolean;
}

export interface Adapters {
  supplier: SupplierPort;
  geocoder: GeocoderPort;
  mail: MailPort;
  oneTimeCodes: OneTimeCodePort;
  posSignature: PosSignaturePort;
}
