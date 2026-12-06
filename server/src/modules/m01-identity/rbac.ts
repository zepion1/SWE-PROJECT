/**
 * M01 RolePolicy (F1; Design Table 9.1.1). The API access gate calls `authorize`
 * once per protected request, before any business module runs. Modules don't call
 * this file; they receive a verified RequestContext instead.
 */
import type { Role } from "@pharma/shared";
import type { RequestContext, ServiceName } from "../../core/request-context";

export const PERMISSIONS = [
  // Receiving (UC-01)
  "INSPECT_DELIVERY",
  "CONFIRM_DELIVERY",
  // Stock (UC-05 to UC-07)
  "VIEW_LOTS",
  "RECORD_COUNT",
  "APPROVE_ADJUSTMENT",
  "RECORD_STOCK_REMOVAL",
  // Catalog, suppliers and pharmacy settings (UC-04)
  "VIEW_PRODUCTS",
  "MANAGE_PRODUCTS",
  "MANAGE_SUPPLIERS",
  // Purchase orders (UC-08; technicians read them to inspect deliveries, UC-01)
  "VIEW_ORDERS",
  "DRAFT_ORDER",
  "APPROVE_ORDER",
  "SEND_ORDER",
  "RECORD_PURCHASE_INVOICE",
  // Forecasts, recommendations and the assistant (UC-09, UC-15)
  "REVIEW_FORECASTS",
  "USE_ASSISTANT",
  // Dashboard and reports (UC-13)
  "VIEW_DASHBOARD",
  "EXPORT_REPORTS",
  // Administration (UC-03)
  "MANAGE_USERS",
  "MANAGE_STORES",
  "VIEW_AUDIT",
  // Service identities
  "RECORD_SALE",
  "SYNCHRONIZE_EVENTS",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Operations both pharmacy roles perform (UC-01 step 1, UC-06, UC-07, UC-13). */
const PHARMACY_STAFF: readonly Permission[] = [
  "VIEW_LOTS",
  "RECORD_SALE",
  "VIEW_ORDERS",
  "RECORD_COUNT",
  "RECORD_STOCK_REMOVAL",
  "VIEW_PRODUCTS",
  "VIEW_DASHBOARD",
  "EXPORT_REPORTS",
];

/**
 * Design Table 9.1.1:
 * - Technicians inspect deliveries. Pharmacist / Managers confirm kept quantities, but don't inspect.
 * - Only Pharmacist / Managers approve adjustments and orders, and review forecasts and
 *   recommendations. That includes the assistant, which answers about them; UC-15 also
 *   lists Technicians (open question in TODO.md).
 * - System Administrators manage users and pharmacies and review the audit log. They
 *   perform no pharmacy operation.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  TECHNICIAN: [...PHARMACY_STAFF, "INSPECT_DELIVERY"],
  PHARMACIST_MANAGER: [
    ...PHARMACY_STAFF,
    "CONFIRM_DELIVERY",
    "APPROVE_ADJUSTMENT",
    "MANAGE_PRODUCTS",
    "MANAGE_SUPPLIERS",
    "DRAFT_ORDER",
    "APPROVE_ORDER",
    "SEND_ORDER",
    "RECORD_PURCHASE_INVOICE",
    "REVIEW_FORECASTS",
    "USE_ASSISTANT",
  ],
  SYSTEM_ADMIN: ["MANAGE_USERS", "MANAGE_STORES", "VIEW_AUDIT"],
};

/** Named service contexts hold only the permissions they need (Design §4.1). */
export const SERVICE_PERMISSIONS: Record<ServiceName, readonly Permission[]> = {
  POS_ADAPTER: ["RECORD_SALE", "SYNCHRONIZE_EVENTS"],
  WORKER: [],
  AUTH: [],
};

export function isPermitted(context: RequestContext, permission: Permission): boolean {
  return context.actorType === "SERVICE"
    ? SERVICE_PERMISSIONS[context.actorId].includes(permission)
    : ROLE_PERMISSIONS[context.role].includes(permission);
}

export type Decision = { allowed: true } | { allowed: false; reason: "FORBIDDEN" };

/**
 * Design M01 export: authorize(context, permission, pharmacy) -> Decision.
 * `routePharmacyId` is the pharmacy named in the route, if any. It must equal the
 * session's pharmacy; no role in Table 9.1.1 has cross-pharmacy access.
 */
export function authorize(context: RequestContext, permission: Permission, routePharmacyId: string | null): Decision {
  if (!isPermitted(context, permission)) return { allowed: false, reason: "FORBIDDEN" };
  if (routePharmacyId !== null && routePharmacyId !== context.pharmacyId) return { allowed: false, reason: "FORBIDDEN" };
  return { allowed: true };
}
