import { matchPurchaseReceipts } from "./purchase-invoice-matching";
import { addDays, localDate, systemClock, type Clock } from "../core/clock";
import { hashPassword } from "../core/crypto";
import type { Db } from "./connection";

/**
 * Synthetic demo data:
 * - 3 pharmacies in different ZIP codes
 * - products with leading-zero NDCs, a Schedule II product, a brand/generic pair
 * - lots expiring -1, 0, 30, 31, 60, 61, 90 and 91 days from today (T06 boundaries)
 * - one staff account per role, plus a Technician at a second pharmacy
 *
 * Stock comes only from documents (Design §5). Each seeded delivery is an
 * approved purchase order, a purchase invoice, a CORRECT delivery check and a
 * DELIVERY GRN, received some days ago. The lot_stock view calculates on-hand
 * units from those GRN lines.
 *
 * ALL DATA IS FICTIONAL. NDCs use labeler code 09999, which is not a real labeler.
 * Dev password for every seeded account: "ChangeMe!123" (local development only).
 */
export const SEED_PASSWORD = "ChangeMe!123";

export const SEED_USERS = [
  { id: "user-admin", username: "admin", email: "admin@redhawk.test", displayName: "Avery Admin", role: "SYSTEM_ADMIN", store: null },
  { id: "user-manager", username: "manager", email: "manager@redhawk.test", displayName: "Morgan Manager", role: "PHARMACIST_MANAGER", store: "store-montclair" },
  { id: "user-tech", username: "tech", email: "tech@redhawk.test", displayName: "Taylor Technician", role: "TECHNICIAN", store: "store-montclair" },
  { id: "user-tech-clifton", username: "tech.clifton", email: "tech.clifton@redhawk.test", displayName: "Casey Technician", role: "TECHNICIAN", store: "store-clifton" },
] as const;

const PRODUCTS: [id: string, ndc: string, brand: string | null, generic: string, strength: string, form: string, category: string, schedule: string][] = [
  ["prod-atorva-brand", "09999-0101-30", "Lipitor", "Atorvastatin", "20 mg", "Tablet", "Cardiovascular", "NONE"],
  ["prod-atorva-gen", "09999-0102-30", null, "Atorvastatin", "20 mg", "Tablet", "Cardiovascular", "NONE"],
  ["prod-amox", "09999-0201-50", null, "Amoxicillin", "500 mg", "Capsule", "Antibiotic", "NONE"],
  ["prod-lisin", "09999-0301-90", null, "Lisinopril", "10 mg", "Tablet", "Cardiovascular", "NONE"],
  ["prod-ibu", "09999-0401-24", "Advil", "Ibuprofen", "200 mg", "Tablet", "Analgesic", "NONE"],
  ["prod-oxy", "09999-0501-10", null, "Oxycodone", "5 mg", "Tablet", "Analgesic", "II"],
  ["prod-metf", "09999-0601-60", null, "Metformin", "500 mg", "Tablet", "Endocrine", "NONE"],
];

const CASH_PRICE_CENTS: Record<string, number> = {
  "prod-atorva-brand": 8999,
  "prod-atorva-gen": 1299,
  "prod-amox": 1099,
  "prod-lisin": 799,
  "prod-ibu": 649,
  "prod-oxy": 2499,
  "prod-metf": 599,
};

const STORES = ["store-montclair", "store-clifton", "store-newark"] as const;

/** e.g. ("store-montclair", "prod-amox") -> "sp-montclair-amox" */
const listingId = (storeId: string, productId: string) => `sp-${storeId.slice(6)}-${productId.slice(5)}`;

interface SeedDelivery {
  key: string; // used in every document ID, e.g. "montclair-acme"
  storeId: string;
  supplierId: string;
  technicianId: string;
  daysAgo: number;
  lines: { lotId: string; productId: string; lotNumber: string; expiresInDays: number; quantity: number }[];
}

export function seedDemoData(db: Db, clock: Clock = systemClock): void {
  const tz = "America/New_York";
  const now = clock.now();
  const today = localDate(now, tz);

  const insert = db.transaction(() => {
    const store = db.prepare(
      `INSERT OR IGNORE INTO stores (id, name, address, postal_code, latitude, longitude, timezone)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    store.run("store-montclair", "RedHawk Pharmacy Montclair", "1 Normal Ave, Montclair, NJ", "07043", 40.8649, -74.1987, tz);
    store.run("store-clifton", "RedHawk Pharmacy Clifton", "100 Main Ave, Clifton, NJ", "07011", 40.8784, -74.1426, tz);
    store.run("store-newark", "RedHawk Pharmacy Newark", "200 Broad St, Newark, NJ", "07102", 40.7357, -74.1724, tz);

    const user = db.prepare(
      `INSERT OR IGNORE INTO users (id, username, email, display_name, password_hash, mfa_enabled) VALUES (?, ?, ?, ?, ?, 1)`,
    );
    const role = db.prepare(`INSERT OR IGNORE INTO role_assignments (id, user_id, store_id, role) VALUES (?, ?, ?, ?)`);
    const pw = hashPassword(SEED_PASSWORD);
    for (const u of SEED_USERS) {
      user.run(u.id, u.username, u.email, u.displayName, pw);
      role.run(`ra-${u.id.slice(5)}`, u.id, u.store, u.role);
    }

    const product = db.prepare(
      `INSERT OR IGNORE INTO products (id, ndc, brand_name, generic_name, strength, dosage_form, category, schedule_class)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const p of PRODUCTS) product.run(...p);

    const supplier = db.prepare(
      `INSERT OR IGNORE INTO suppliers (id, name, contact_email, contact_phone, lead_days, minimum_order_cents)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    supplier.run("sup-acme", "Acme Pharma Distribution", "orders@acme.example", "555-0100", 2, 10000);
    supplier.run("sup-north", "Northeast Medical Supply", "po@northeast.example", "555-0200", 5, 25000);
    // F12 supplier prices: unit cost = 40% (Acme) or 42% (Northeast) of the cash price.
    const price = db.prepare(
      "INSERT OR IGNORE INTO supplier_products (id, supplier_id, product_id, unit_cost_cents) VALUES (?, ?, ?, ?)",
    );
    for (const [productId, cents] of Object.entries(CASH_PRICE_CENTS)) {
      price.run(`spr-acme-${productId}`, "sup-acme", productId, seedUnitCost(cents));
      price.run(`spr-north-${productId}`, "sup-north", productId, Math.round(cents * 0.42));
    }

    const listing = db.prepare(
      `INSERT OR IGNORE INTO store_products (id, store_id, product_id, cash_price_cents, reorder_point, low_stock_threshold)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const storeId of STORES) {
      for (const [productId, cents] of Object.entries(CASH_PRICE_CENTS)) {
        listing.run(listingId(storeId, productId), storeId, productId, cents, 20, 10);
      }
    }

    // Montclair: lots at every expiration boundary, a low-stock product (5 <= threshold 10),
    // and a Schedule II product. Clifton: a little stock for nearby-pharmacy searches.
    const atorvaBoundaries = [-1, 0, 30, 31, 60, 61, 90, 91].map((days) => {
      const label = days < 0 ? `m${-days}` : String(days);
      return { lotId: `lot-atorva-${label}`, productId: "prod-atorva-gen", lotNumber: `ATV-${label}`, expiresInDays: days, quantity: 10 };
    });
    const deliveries: SeedDelivery[] = [
      {
        key: "montclair-acme",
        storeId: "store-montclair",
        supplierId: "sup-acme",
        technicianId: "user-tech",
        daysAgo: 60,
        lines: [
          ...atorvaBoundaries,
          { lotId: "lot-lisin-low", productId: "prod-lisin", lotNumber: "LSN-001", expiresInDays: 300, quantity: 5 },
        ],
      },
      {
        key: "montclair-north",
        storeId: "store-montclair",
        supplierId: "sup-north",
        technicianId: "user-tech",
        daysAgo: 30,
        lines: [
          { lotId: "lot-amox-1", productId: "prod-amox", lotNumber: "AMX-001", expiresInDays: 200, quantity: 40 },
          { lotId: "lot-oxy-1", productId: "prod-oxy", lotNumber: "OXY-001", expiresInDays: 365, quantity: 25 },
        ],
      },
      {
        key: "clifton-acme",
        storeId: "store-clifton",
        supplierId: "sup-acme",
        technicianId: "user-tech-clifton",
        daysAgo: 20,
        lines: [
          { lotId: "lot-clifton-atorva", productId: "prod-atorva-gen", lotNumber: "ATV-C1", expiresInDays: 180, quantity: 12 },
          { lotId: "lot-clifton-amox", productId: "prod-amox", lotNumber: "AMX-C1", expiresInDays: 150, quantity: 3 },
        ],
      },
    ];
    deliveries.forEach((d, i) => seedDelivery(db, d, i + 1, now, today));
  });

  insert();
}

/** Seed purchase price: 40% of the cash price. */
function seedUnitCost(cashPriceCents: number): number {
  return Math.round(cashPriceCents * 0.4);
}

/** One received delivery: purchase order -> purchase invoice -> CORRECT delivery check -> DELIVERY GRN. */
function seedDelivery(db: Db, d: SeedDelivery, n: number, now: Date, today: string): void {
  const at = new Date(now.getTime() - d.daysAgo * 86_400_000).toISOString();
  const poId = `po-seed-${d.key}`;
  const piId = `pi-seed-${d.key}`;
  const checkId = `dc-seed-${d.key}`;
  const grnId = `grn-seed-${d.key}`;
  const unitCost = (productId: string) => seedUnitCost(CASH_PRICE_CENTS[productId] ?? 0);
  const subtotal = d.lines.reduce((sum, l) => sum + l.quantity * unitCost(l.productId), 0);
  // The order and invoice have one line per product; the delivery check and GRN one per lot.
  const perProduct = new Map<string, number>();
  for (const l of d.lines) perProduct.set(l.productId, (perProduct.get(l.productId) ?? 0) + l.quantity);

  db.prepare(
    `INSERT OR IGNORE INTO purchase_orders
       (id, number, store_id, supplier_id, status, created_by, approved_by, created_at, approved_at, sent_at)
     VALUES (?, ?, ?, ?, 'RECEIVED', 'user-manager', 'user-manager', ?, ?, ?)`,
  ).run(poId, `PO-SEED-${n}`, d.storeId, d.supplierId, at, at, at);
  db.prepare(
    `INSERT OR IGNORE INTO purchase_invoices
       (id, number, supplier_id, purchase_order_id, invoice_date, subtotal_cents, tax_cents, total_cents, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'user-manager', ?)`,
  ).run(piId, `PI-SEED-${n}`, d.supplierId, poId, at.slice(0, 10), subtotal, subtotal, at);
  db.prepare(
    `INSERT OR IGNORE INTO delivery_checks
       (id, store_id, purchase_order_id, purchase_invoice_id, result, checked_by, checked_at)
     VALUES (?, ?, ?, ?, 'CORRECT', ?, ?)`,
  ).run(checkId, d.storeId, poId, piId, d.technicianId, at);
  db.prepare(
    `INSERT OR IGNORE INTO grns (id, number, store_id, source, purchase_order_id, purchase_invoice_id, delivery_check_id, created_by, created_at)
     VALUES (?, ?, ?, 'DELIVERY', ?, ?, ?, ?, ?)`,
  ).run(grnId, `GRN-SEED-${n}`, d.storeId, poId, piId, checkId, d.technicianId, at);

  [...perProduct].forEach(([productId, quantity], i) => {
    const cost = unitCost(productId);
    db.prepare(
      `INSERT OR IGNORE INTO purchase_order_lines (id, order_id, product_id, qty, unit_price_cents) VALUES (?, ?, ?, ?, ?)`,
    ).run(`${poId}-${i + 1}`, poId, productId, quantity, cost);
    db.prepare(
      `INSERT OR IGNORE INTO purchase_invoice_lines
         (id, purchase_invoice_id, product_id, quantity, unit_price_cents, tax_cents, line_total_cents)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ).run(`${piId}-${i + 1}`, piId, productId, quantity, cost, quantity * cost);
  });

  const ndcOf = db.prepare("SELECT ndc FROM products WHERE id = ?");
  d.lines.forEach((l, i) => {
    const expiresOn = addDays(today, l.expiresInDays);
    const ndc = (ndcOf.get(l.productId) as { ndc: string }).ndc;
    db.prepare(
      `INSERT OR IGNORE INTO delivery_check_lines
         (id, delivery_check_id, ndc, product_id, lot_number, expiration_date, physical_quantity)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(`${checkId}-${i + 1}`, checkId, ndc, l.productId, l.lotNumber, expiresOn, l.quantity);
    db.prepare(
      `INSERT OR IGNORE INTO lots (id, store_product_id, supplier_id, lot_number, expires_on, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(l.lotId, listingId(d.storeId, l.productId), d.supplierId, l.lotNumber, expiresOn, at);
    db.prepare(
      `INSERT OR IGNORE INTO grn_lines (id, grn_id, product_id, lot_id, expiration_date, quantity) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(`${grnId}-${i + 1}`, grnId, l.productId, l.lotId, expiresOn, l.quantity);
  });
  matchPurchaseReceipts(db, poId);
}
