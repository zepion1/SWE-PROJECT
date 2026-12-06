/**
 * Screen inventory for both apps. Each entry names the module, requirements and
 * roadmap iteration that will replace its placeholder with a real page.
 * N6: every common staff task must be reachable within 3 clicks of the dashboard.
 */
import type { ActorView, Role } from "@pharma/shared";

export interface ScreenSpec {
  path: string;
  title: string;
  module: string;
  requirements: string[];
  iteration: number;
  summary: string;
  /** Roles that see this screen (UI convenience only; the server enforces access). Omit for everyone. */
  roles?: Role[];
}

const PHARMACY_STAFF: Role[] = ["TECHNICIAN", "PHARMACIST_MANAGER"];

export function canSee(spec: ScreenSpec, actor: ActorView): boolean {
  return !spec.roles || spec.roles.includes(actor.role);
}

export const staffScreens: ScreenSpec[] = [
  {
    path: "/staff",
    title: "Dashboard",
    module: "M12",
    requirements: ["F24", "F9", "F10", "F13"],
    iteration: 5,
    summary: "Low-stock items, expiring lots, pending orders and AI alerts for your pharmacy.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/inventory",
    title: "Inventory",
    module: "M02 / M04",
    requirements: ["F4", "F7", "F22"],
    iteration: 3,
    summary: "Stock on hand per lot, calculated from goods received notes minus goods issue notes, with search and filters.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/inventory-movements",
    title: "Inventory movements",
    module: "M04",
    requirements: ["F3", "F7"],
    iteration: 4,
    summary: "Browse goods received and goods issue notes.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/receive",
    title: "Deliveries",
    module: "M03",
    requirements: ["F5"],
    iteration: 4,
    summary: "Technicians inspect each delivery against its purchase order and invoice. A correct delivery creates a GRN at once; a Pharmacist / Manager confirms the kept quantities of an incorrect one.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/adjustments",
    title: "Counts & corrections",
    module: "M05",
    requirements: ["F6", "F8"],
    iteration: 4,
    summary: "Enter a physical count. A difference becomes a correction request; when a manager approves it, a correction GRN or GIN updates stock.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/expiring",
    title: "Expiring items",
    module: "M06",
    requirements: ["F9", "F10", "F11"],
    iteration: 4,
    summary: "Expired and soon-to-expire lots (30 / 60 / 90 days), first-expired-first-out advice, and disposals or supplier returns recorded as GINs.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/checkout",
    title: "Checkout",
    module: "M14",
    requirements: ["F6", "F10"],
    iteration: 4,
    summary: "Ring up sales and synchronize offline sales.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/sales",
    title: "Sales history",
    module: "M04",
    requirements: ["F6"],
    iteration: 4,
    summary: "Browse completed sales and invoices.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/pos-conflicts",
    title: "Sale sync conflicts",
    module: "M14",
    requirements: ["F6", "F10"],
    iteration: 4,
    summary: "Offline sales that could not post to Inventory.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/orders",
    title: "Purchase orders",
    module: "M07",
    requirements: ["F13", "F14"],
    iteration: 3,
    summary: "Draft, approve and send purchase orders and record purchase invoices. Received status comes from linked GRNs.",
    roles: ["PHARMACIST_MANAGER"],
  },
  {
    path: "/staff/suppliers",
    title: "Suppliers",
    module: "M07",
    requirements: ["F12"],
    iteration: 3,
    summary: "Supplier contacts, lead times, minimum orders and prices.",
    roles: ["PHARMACIST_MANAGER"],
  },
  {
    path: "/staff/forecasts",
    title: "Forecasts & recommendations",
    module: "M08 / M09",
    requirements: ["F15", "F16", "F17", "F18"],
    iteration: 5,
    summary: "7 / 30 / 90-day demand forecasts, warnings and reorder suggestions to accept, change or reject. Advisory only.",
    roles: ["PHARMACIST_MANAGER"],
  },
  {
    path: "/staff/reports",
    title: "Reports",
    module: "M13",
    requirements: ["F25"],
    iteration: 6,
    summary: "Inventory value, stock movement, expiration losses and forecast accuracy, exportable as CSV.",
    roles: PHARMACY_STAFF,
  },
  {
    path: "/staff/admin",
    title: "Administration",
    module: "M01 / M13",
    requirements: ["F1", "F3"],
    iteration: 1,
    summary: "Staff accounts, role assignments, stores and the audit log (System Administrator).",
    roles: ["SYSTEM_ADMIN"],
  },
];

export const publicScreens: ScreenSpec[] = [
  {
    path: "/nearby",
    title: "Find a pharmacy",
    module: "M11",
    requirements: ["F21"],
    iteration: 5,
    summary: "Nearest RedHawk pharmacies with your item in stock, by ZIP code or (with consent) your location.",
  },
  {
    path: "/account",
    title: "My account",
    module: "M15",
    requirements: ["F2", "F23"],
    iteration: 5,
    summary: "Optional registration for back-in-stock notifications. Searching never requires an account.",
  },
];
