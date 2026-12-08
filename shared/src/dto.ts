/**
 * Data transfer objects for the /api/v1 contracts (DDS §8, Appendix A).
 * Public DTOs intentionally have NO quantity fields (F19, T13).
 */
import type {
  AlertType,
  DeliveryResult,
  DiscrepancyType,
  ExpiryBucket,
  ForecastHorizon,
  LotStatus,
  PublicAvailabilityLabel,
  PurchaseOrderStatus,
  RecommendationKind,
  RecommendationStatus,
  Role,
  ScheduleClass,
} from "./domain";

// ---- Staff ---------------------------------------------------------------

/** A staff member: one role and one pharmacy per account (Design §4.1, UC-03). */
export interface ActorView {
  userId: string;
  username: string;
  email: string;
  displayName: string;
  role: Role;
  /** The pharmacy this account works in; null for a System Administrator. */
  pharmacyId: string | null;
}

/** POST /auth/login response (UC-02 step 2): the code was emailed; ask for it next. */
export interface SignInChallengeView {
  challengeId: string;
  expiresAt: string;
  /** Masked destination, e.g. "t***@redhawk.test". */
  sentTo: string;
}

/** POST /auth/verify response. Send `token` as `Authorization: Bearer <token>`. */
export interface SessionView {
  token: string;
  expiresAt: string;
  actor: ActorView;
}

export interface StoreView {
  id: string;
  name: string;
  address: string;
  postalCode: string;
  timezone: string;
}

export type StaffUserStatus = "ACTIVE" | "LOCKED" | "DISABLED";

export interface StaffUserView extends ActorView {
  status: StaffUserStatus;
  createdAt: string;
}

export interface AuditEventView {
  id: string;
  actorType: "USER" | "SERVICE";
  actorId: string;
  storeId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  at: string;
}

export interface ProductView {
  id: string;
  ndc: string;
  brandName: string | null;
  genericName: string;
  strength: string;
  dosageForm: string;
  category: string;
  scheduleClass: ScheduleClass;
  active: boolean;
}

export interface LotView {
  lotId: string;
  lotNumber: string;
  supplierId: string;
  expiresOn: string;
  /** Calculated: sum of GRN lines minus sum of GIN lines (F7). */
  onHand: number;
  status: LotStatus;
  expiryBucket: ExpiryBucket | null;
}

/** Stock on hand for one product at one pharmacy (F7, GET /stores/{id}/inventory). */
export interface StockView {
  storeId: string;
  productId: string;
  ndc: string;
  name: string;
  strength: string;
  dosageForm: string;
  scheduleClass: ScheduleClass;
  active: boolean;
  /** Units in ACTIVE, unexpired lots: what a sale may take. */
  sellableQty: number;
  /** Units in every lot, including expired and quarantined ones. */
  onHand: number;
  lots: LotView[];
  asOf: string;
}

/** One delivered package as the technician enters it (UC-01). */
export interface DeliveryEntry {
  ndc: string;
  lotNumber: string;
  expiresOn: string;
  physicalQuantity: number;
}

export interface DeliveryCheckResult {
  deliveryCheckId: string;
  result: DeliveryResult;
  /** Set when a GRN was generated: at once for a correct delivery, after confirmation otherwise. */
  grnId: string | null;
  discrepancies: { ndc: string; lotNumber: string; type: DiscrepancyType }[];
}

export interface DeliveryCheckView {
  deliveryCheckId: string;
  orderNumber: string;
  invoiceNumber: string | null;
  purchaseOrderId: string;
  purchaseInvoiceId: string | null;
  lines: (DeliveryEntry & {
    id: string;
    discrepancyType: DiscrepancyType | null;
    keptQuantity: number | null;
  })[];
}

export interface SaleResult {
  externalEventId: string;
  salesInvoiceId: string;
  salesInvoiceNumber: string;
  ginId: string;
  ginNumber: string;
  totalCents: number;
  /** First-expired-first-out allocation of each sale line across lots. */
  allocations: { productId: string; lotId: string; quantity: number }[];
  /** True when this event ID was already recorded and the original result is returned. */
  replayed: boolean;
}

export interface PurchaseOrderView {
  id: string;
  number: string;
  storeId: string;
  supplierId: string;
  supplierName: string;
  /** PARTIALLY_RECEIVED and RECEIVED are derived from the linked GRNs (F14). */
  status: PurchaseOrderStatus;
  createdAt: string;
  approvedAt: string | null;
  sentAt: string | null;
  supplierConfirmation: string | null;
  subtotalCents: number;
  estimatedTaxCents: number;
  totalCents: number;
  lines: {
    productId: string;
    ndc: string;
    productName: string;
    quantity: number;
    unitPriceCents: number;
    estimatedTaxCents: number;
    /** Sum of GRN line quantities for this product on GRNs linked to the order. */
    receivedQuantity: number;
    invoicedQuantity: number;
    canceledQuantity?: number;
  }[];
  invoices: {
    id: string;
    number: string;
    invoiceDate: string;
    currency: string;
    subtotalCents: number;
    taxCents: number;
    totalCents: number;
    lines: {
      productId: string;
      quantity: number;
      matchedQuantity: number;
      unitPriceCents: number;
      taxCents: number;
      totalCents: number;
    }[];
  }[];
}

export interface SupplierView {
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  leadDays: number;
  minimumOrderCents: number;
  active: boolean;
  /** Supplier unit costs per product (F12 "prices"). */
  prices: { productId: string; unitCostCents: number }[];
}

export interface PurchaseInvoiceView {
  id: string;
  number: string;
  purchaseOrderId: string;
  supplierId: string;
  invoiceDate: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  /** F14: invoice prices that differ from the order. Flagged, not rejected. */
  priceDifferences: { productId: string; orderedUnitPriceCents: number; invoicedUnitPriceCents: number }[];
}

export interface ForecastProduct {
  id: string;
  name: string;
  ndc: string;
  reorderPoint: number;
  lowStockThreshold: number;
  reorderTarget: number | null;
}

export interface ForecastView {
  storeProductId: string;
  horizonDays: ForecastHorizon;
  predictedUnits: number;
  modelVersion: string;
  insufficientData: boolean;
  generatedAt: string;
}

export interface RecommendationView {
  id: string;
  storeProductId: string;
  kind: RecommendationKind;
  suggestedQty: number | null;
  reason: string;
  status: RecommendationStatus;
  modelVersion: string | null;
  productName: string;
  draftOrderId: string | null;
  orderStatus: PurchaseOrderStatus | null;
}

export interface DashboardSummary {
  storeId: string;
  lowStock: { productId: string; name: string; sellableQty: number; lowStockThreshold: number }[];
  expiring: { lotId: string; productName: string; bucket: ExpiryBucket }[];
  pendingOrders: { orderId: string; status: PurchaseOrderStatus }[];
  aiAlerts: { alertId: string; type: AlertType; message: string }[];
  /** Set when analytics failed; inventory panels still show (T48). */
  analyticsUnavailable: boolean;
  asOf: string;
}

// ---- Public (customer portal) ------------------------------------------------

export interface PublicProductResult {
  productId: string;
  name: string;
  genericName: string;
  strength: string;
  dosageForm: string;
  /** Display label from PUBLIC_AVAILABILITY. Never an exact count. */
  availability: PublicAvailabilityLabel;
  /** Cash price as a decimal string, e.g. "12.99" (F20). */
  cashPrice: string;
  pricingNote: string;
  genericAlternatives: { productId: string; name: string }[];
}

export interface NearbyPharmacy {
  storeId: string;
  name: string;
  address: string;
  distanceMiles: number;
  directionsUrl: string | null;
}

export interface SaleSummary {
  id: string;
  number: string;
  soldAt: string;
  totalCents: number;
}

export interface SaleDetail extends SaleSummary {
  subtotalCents: number;
  taxCents: number;
  ginId: string | null;
  ginNumber: string | null;
  lines: { id: string; product: string; ndc: string; quantity: number; unitPriceCents: number; taxCents: number; totalCents: number }[];
}

export type MovementKind = "GRN" | "GIN";

export interface MovementSummary {
  id: string;
  kind: MovementKind;
  number: string;
  source: "DELIVERY" | "CORRECTION" | "SALE" | "DISPOSAL" | "SUPPLIER_RETURN";
  createdAt: string;
}

export interface MovementDetail extends MovementSummary {
  createdBy: string;
  reason: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  orderId: string | null;
  orderNumber: string | null;
  lines: { id: string; product: string; ndc: string; lotNumber: string; expiresOn: string; quantity: number }[];
}
