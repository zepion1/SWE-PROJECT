-- 002_document_model.sql: align the schema with Design v0.2 (§5, Table 5.1).
--
-- 1. Staff sign-in (M01, UC-02): usernames, one role assignment per account,
--    emailed one-time-code challenges, sessions scoped to one pharmacy.
-- 2. Inventory documents (F3, F5, F7): stock is never stored. The lot_stock view
--    calculates on-hand units as GRN line quantities minus GIN line quantities.
--    GRNs, GINs and their lines are immutable.
--
-- The old stored-balance tables (lots.qty_on_hand, stock_movements) and the
-- old-shape adjustment_requests and sales_events held only synthetic seed data,
-- so they are dropped and rebuilt. Run `npm run db:seed` again afterwards.
-- Offline-synchronization tables arrive with M14 (see TODO.md, Design questions).

-- ---------------------------------------------------------------------------
-- 1. Staff sign-in
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN username TEXT;
UPDATE users SET username = lower(substr(email, 1, instr(email, '@') - 1)) WHERE username IS NULL;
CREATE UNIQUE INDEX idx_users_username ON users (username);
ALTER TABLE users DROP COLUMN mfa_secret;          -- authenticator-app secrets are no longer used

-- RequestContext carries one role and one pharmacy (Design §4.1, UC-03).
CREATE UNIQUE INDEX idx_role_assignments_one_per_user ON role_assignments (user_id);

-- The session's pharmacy; NULL for a System Administrator.
ALTER TABLE sessions ADD COLUMN store_id TEXT REFERENCES stores(id);

CREATE TABLE sign_in_challenges (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id),
  code_hash    TEXT NOT NULL,                     -- never store the code itself
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  consumed_at  TEXT                               -- set on success or when superseded
);
CREATE INDEX idx_sign_in_challenges_user ON sign_in_challenges (user_id, consumed_at);

-- ---------------------------------------------------------------------------
-- 2. Drop the stored-balance model
-- ---------------------------------------------------------------------------
DROP TABLE stock_movements;
DROP TABLE adjustment_requests;
DROP TABLE sales_events;
DROP TABLE lots;
ALTER TABLE purchase_order_lines DROP COLUMN received_qty;  -- derived from linked GRNs (F14)

ALTER TABLE purchase_orders ADD COLUMN number TEXT;          -- e.g. PO-100 (Test Plan fixtures)
CREATE UNIQUE INDEX idx_purchase_orders_number ON purchase_orders (number);

-- ---------------------------------------------------------------------------
-- 3. Lots: identity and expiration only, no quantity
-- ---------------------------------------------------------------------------
CREATE TABLE lots (
  id                TEXT PRIMARY KEY,
  store_product_id  TEXT NOT NULL REFERENCES store_products(id),
  supplier_id       TEXT NOT NULL REFERENCES suppliers(id),
  lot_number        TEXT NOT NULL CHECK (length(lot_number) > 0),
  expires_on        TEXT NOT NULL CHECK (expires_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  -- DEPLETED and EXPIRED are derived from lot_stock and the pharmacy-local date.
  status            TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'QUARANTINED')),
  version           INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (store_product_id, lot_number, supplier_id)
);
CREATE INDEX idx_lots_expiry ON lots (store_product_id, expires_on);

-- ---------------------------------------------------------------------------
-- 4. Purchase invoices (M07): record charges, never stock
-- ---------------------------------------------------------------------------
CREATE TABLE purchase_invoices (
  id                 TEXT PRIMARY KEY,
  number             TEXT NOT NULL,
  supplier_id        TEXT NOT NULL REFERENCES suppliers(id),
  purchase_order_id  TEXT NOT NULL REFERENCES purchase_orders(id),
  invoice_date       TEXT NOT NULL,
  currency           TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
  subtotal_cents     INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents          INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  total_cents        INTEGER NOT NULL CHECK (total_cents = subtotal_cents + tax_cents),
  created_by         TEXT NOT NULL,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (supplier_id, number)                    -- duplicate supplier invoice number is rejected
);

CREATE TABLE purchase_invoice_lines (
  id                   TEXT PRIMARY KEY,
  purchase_invoice_id  TEXT NOT NULL REFERENCES purchase_invoices(id),
  product_id           TEXT NOT NULL REFERENCES products(id),
  quantity             INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents     INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  tax_cents            INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  line_total_cents     INTEGER NOT NULL CHECK (line_total_cents = quantity * unit_price_cents + tax_cents)
);

-- ---------------------------------------------------------------------------
-- 5. Delivery inspection (M03, UC-01)
-- ---------------------------------------------------------------------------
CREATE TABLE delivery_checks (
  id                   TEXT PRIMARY KEY,
  store_id             TEXT NOT NULL REFERENCES stores(id),
  purchase_order_id    TEXT NOT NULL REFERENCES purchase_orders(id),
  purchase_invoice_id  TEXT NOT NULL REFERENCES purchase_invoices(id),
  result               TEXT NOT NULL CHECK (result IN ('CORRECT', 'INCORRECT')),
  checked_by           TEXT NOT NULL REFERENCES users(id),
  checked_at           TEXT NOT NULL,
  confirmed_by         TEXT REFERENCES users(id),  -- Pharmacist / Manager, incorrect deliveries only
  confirmed_at         TEXT,
  explanation          TEXT,
  CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)),
  CHECK (result = 'INCORRECT' OR confirmed_by IS NULL),
  CHECK (confirmed_by IS NULL OR length(trim(coalesce(explanation, ''))) > 0)
);

CREATE TABLE delivery_check_lines (
  id                 TEXT PRIMARY KEY,
  delivery_check_id  TEXT NOT NULL REFERENCES delivery_checks(id),
  ndc                TEXT NOT NULL,                -- as entered; an extra product may not be in the catalog
  product_id         TEXT REFERENCES products(id),
  lot_number         TEXT NOT NULL,
  expiration_date    TEXT NOT NULL CHECK (expiration_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  physical_quantity  INTEGER NOT NULL CHECK (physical_quantity >= 0),
  discrepancy_type   TEXT CHECK (discrepancy_type IN ('EXTRA_PRODUCT', 'MISSING_PRODUCT', 'EXPIRED_PRODUCT', 'QUANTITY_DIFFERENCE')),
  kept_quantity      INTEGER CHECK (kept_quantity IS NULL OR kept_quantity >= 0)
);
CREATE INDEX idx_delivery_check_lines_check ON delivery_check_lines (delivery_check_id);

-- ---------------------------------------------------------------------------
-- 6. Count corrections (M05, UC-06)
-- ---------------------------------------------------------------------------
CREATE TABLE adjustment_requests (
  id                   TEXT PRIMARY KEY,
  store_id             TEXT NOT NULL REFERENCES stores(id),
  lot_id               TEXT NOT NULL REFERENCES lots(id),
  calculated_quantity  INTEGER NOT NULL CHECK (calculated_quantity >= 0),
  counted_quantity     INTEGER NOT NULL CHECK (counted_quantity >= 0),
  reason_code          TEXT NOT NULL,
  explanation          TEXT NOT NULL CHECK (length(trim(explanation)) > 0),
  status               TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  version              INTEGER NOT NULL DEFAULT 1,
  requested_by         TEXT NOT NULL REFERENCES users(id),
  requested_at         TEXT NOT NULL,
  reviewed_by          TEXT REFERENCES users(id),
  reviewed_at          TEXT,
  resulting_grn_id     TEXT REFERENCES grns(id),
  resulting_gin_id     TEXT REFERENCES gins(id),
  CHECK (counted_quantity <> calculated_quantity),  -- an equal count creates no request (UC-06)
  CHECK (reviewed_by IS NULL OR reviewed_by <> requested_by)  -- no self-approval (Design M05)
);
CREATE INDEX idx_adjustment_requests_status ON adjustment_requests (store_id, status);

-- ---------------------------------------------------------------------------
-- 7. Goods received notes (GRN)
-- ---------------------------------------------------------------------------
CREATE TABLE grns (
  id                     TEXT PRIMARY KEY,
  number                 TEXT NOT NULL UNIQUE,
  store_id               TEXT NOT NULL REFERENCES stores(id),
  source                 TEXT NOT NULL CHECK (source IN ('DELIVERY', 'CORRECTION')),
  purchase_order_id      TEXT REFERENCES purchase_orders(id),
  purchase_invoice_id    TEXT REFERENCES purchase_invoices(id),
  delivery_check_id      TEXT UNIQUE REFERENCES delivery_checks(id),
  adjustment_request_id  TEXT UNIQUE REFERENCES adjustment_requests(id),
  created_by             TEXT NOT NULL,
  created_at             TEXT NOT NULL,
  CHECK (
    (source = 'DELIVERY' AND purchase_order_id IS NOT NULL AND purchase_invoice_id IS NOT NULL
      AND delivery_check_id IS NOT NULL AND adjustment_request_id IS NULL)
    OR
    (source = 'CORRECTION' AND adjustment_request_id IS NOT NULL AND purchase_order_id IS NULL
      AND purchase_invoice_id IS NULL AND delivery_check_id IS NULL)
  )
);
CREATE INDEX idx_grns_order ON grns (purchase_order_id);

CREATE TABLE grn_lines (
  id               TEXT PRIMARY KEY,
  grn_id           TEXT NOT NULL REFERENCES grns(id),
  product_id       TEXT NOT NULL REFERENCES products(id),
  lot_id           TEXT NOT NULL REFERENCES lots(id),
  expiration_date  TEXT NOT NULL,
  quantity         INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE INDEX idx_grn_lines_lot ON grn_lines (lot_id);

-- ---------------------------------------------------------------------------
-- 8. Sales (POS events and sales invoices) and goods issue notes (GIN)
-- ---------------------------------------------------------------------------
CREATE TABLE sales_events (
  id                 TEXT PRIMARY KEY,
  external_event_id  TEXT NOT NULL UNIQUE,         -- replay safety
  store_id           TEXT NOT NULL REFERENCES stores(id),
  sold_at            TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('ACCEPTED', 'REJECTED')),
  result_json        TEXT NOT NULL,                -- a replay returns this result
  received_at        TEXT NOT NULL
);

CREATE TABLE sales_event_lines (
  id                TEXT PRIMARY KEY,
  sales_event_id    TEXT NOT NULL REFERENCES sales_events(id),
  product_id        TEXT NOT NULL REFERENCES products(id),
  quantity          INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents  INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  tax_cents         INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0)
);

CREATE TABLE sales_invoices (
  id              TEXT PRIMARY KEY,
  number          TEXT NOT NULL UNIQUE,
  store_id        TEXT NOT NULL REFERENCES stores(id),
  sales_event_id  TEXT NOT NULL UNIQUE REFERENCES sales_events(id),
  customer_id     TEXT REFERENCES customers(id),
  invoice_date    TEXT NOT NULL,
  currency        TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
  subtotal_cents  INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents       INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  total_cents     INTEGER NOT NULL CHECK (total_cents = subtotal_cents + tax_cents)
);

CREATE TABLE sales_invoice_lines (
  id                TEXT PRIMARY KEY,
  sales_invoice_id  TEXT NOT NULL REFERENCES sales_invoices(id),
  product_id        TEXT NOT NULL REFERENCES products(id),
  quantity          INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents  INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  tax_cents         INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  line_total_cents  INTEGER NOT NULL CHECK (line_total_cents = quantity * unit_price_cents + tax_cents)
);

CREATE TABLE gins (
  id                     TEXT PRIMARY KEY,
  number                 TEXT NOT NULL UNIQUE,
  store_id               TEXT NOT NULL REFERENCES stores(id),
  source                 TEXT NOT NULL CHECK (source IN ('SALE', 'DISPOSAL', 'SUPPLIER_RETURN', 'CORRECTION')),
  sales_invoice_id       TEXT UNIQUE REFERENCES sales_invoices(id),
  adjustment_request_id  TEXT UNIQUE REFERENCES adjustment_requests(id),
  reason                 TEXT,
  created_by             TEXT NOT NULL,
  created_at             TEXT NOT NULL,
  CHECK ((source = 'SALE') = (sales_invoice_id IS NOT NULL)),          -- a sale GIN has exactly one invoice
  CHECK ((source = 'CORRECTION') = (adjustment_request_id IS NOT NULL)),
  CHECK (source = 'SALE' OR length(trim(coalesce(reason, ''))) > 0)     -- non-sale GINs record a reason
);

CREATE TABLE gin_lines (
  id          TEXT PRIMARY KEY,
  gin_id      TEXT NOT NULL REFERENCES gins(id),
  product_id  TEXT NOT NULL REFERENCES products(id),
  lot_id      TEXT NOT NULL REFERENCES lots(id),
  quantity    INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE INDEX idx_gin_lines_lot ON gin_lines (lot_id);

-- ---------------------------------------------------------------------------
-- 9. Calculated stock (F7): sum of GRN lines minus sum of GIN lines per lot.
--    Invoices, delivery checks and counts never contribute.
-- ---------------------------------------------------------------------------
CREATE VIEW lot_stock AS
SELECT
  sp.store_id   AS store_id,
  sp.product_id AS product_id,
  l.id          AS lot_id,
  COALESCE((SELECT SUM(quantity) FROM grn_lines WHERE lot_id = l.id), 0)
    - COALESCE((SELECT SUM(quantity) FROM gin_lines WHERE lot_id = l.id), 0) AS on_hand
FROM lots l
JOIN store_products sp ON sp.id = l.store_product_id;

-- ---------------------------------------------------------------------------
-- 10. Invariants enforced by the database
-- ---------------------------------------------------------------------------
-- GRNs, GINs and their lines are immutable (Design §4.1).
CREATE TRIGGER grns_immutable_update BEFORE UPDATE ON grns BEGIN SELECT RAISE(ABORT, 'grns are immutable'); END;
CREATE TRIGGER grns_immutable_delete BEFORE DELETE ON grns BEGIN SELECT RAISE(ABORT, 'grns are immutable'); END;
CREATE TRIGGER grn_lines_immutable_update BEFORE UPDATE ON grn_lines BEGIN SELECT RAISE(ABORT, 'grn_lines are immutable'); END;
CREATE TRIGGER grn_lines_immutable_delete BEFORE DELETE ON grn_lines BEGIN SELECT RAISE(ABORT, 'grn_lines are immutable'); END;
CREATE TRIGGER gins_immutable_update BEFORE UPDATE ON gins BEGIN SELECT RAISE(ABORT, 'gins are immutable'); END;
CREATE TRIGGER gins_immutable_delete BEFORE DELETE ON gins BEGIN SELECT RAISE(ABORT, 'gins are immutable'); END;
CREATE TRIGGER gin_lines_immutable_update BEFORE UPDATE ON gin_lines BEGIN SELECT RAISE(ABORT, 'gin_lines are immutable'); END;
CREATE TRIGGER gin_lines_immutable_delete BEFORE DELETE ON gin_lines BEGIN SELECT RAISE(ABORT, 'gin_lines are immutable'); END;

-- A document line must match its lot's product and pharmacy, and a GRN line its lot's expiration date.
CREATE TRIGGER grn_lines_match_lot BEFORE INSERT ON grn_lines
WHEN NOT EXISTS (
  SELECT 1 FROM lots l
  JOIN store_products sp ON sp.id = l.store_product_id
  JOIN grns g ON g.id = NEW.grn_id
  WHERE l.id = NEW.lot_id AND sp.product_id = NEW.product_id AND sp.store_id = g.store_id
    AND l.expires_on = NEW.expiration_date
)
BEGIN SELECT RAISE(ABORT, 'GRN line does not match its lot'); END;

CREATE TRIGGER gin_lines_match_lot BEFORE INSERT ON gin_lines
WHEN NOT EXISTS (
  SELECT 1 FROM lots l
  JOIN store_products sp ON sp.id = l.store_product_id
  JOIN gins g ON g.id = NEW.gin_id
  WHERE l.id = NEW.lot_id AND sp.product_id = NEW.product_id AND sp.store_id = g.store_id
)
BEGIN SELECT RAISE(ABORT, 'GIN line does not match its lot'); END;

-- Calculated stock never becomes negative (Design §5.3). M04 checks first; this is the backstop.
CREATE TRIGGER gin_lines_no_negative_stock BEFORE INSERT ON gin_lines
WHEN NEW.quantity > (SELECT on_hand FROM lot_stock WHERE lot_id = NEW.lot_id)
BEGIN SELECT RAISE(ABORT, 'INSUFFICIENT_STOCK'); END;
