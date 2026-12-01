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

export interface StockView {
  storeId: string;
  productId: string;
  sellableQty: number;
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

export interface SaleResult {
  externalEventId: string;
  salesInvoiceId: string;
  ginId: string;
  allocations: { productId: string; lotId: string; quantity: number }[];
  replayed: boolean;
}

export interface PurchaseOrderView {
  id: string;
  storeId: string;
  supplierId: string;
  status: PurchaseOrderStatus;
  lines: { productId: string; qty: number; unitPriceCents: number; receivedQty: number }[];
}

export interface ForecastView {
  storeProductId: string;
  horizonDays: ForecastHorizon;
  predictedUnits: number;
  modelVersion: string;
  insufficientData: boolean;
  generatedAt: string;
}

export interface DashboardSummary {
  storeId: string;
  lowStock: { productId: string; name: string }[];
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
