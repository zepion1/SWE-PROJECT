-- Rebuild receipt headers so they can be recorded before the invoice arrives.
DROP TRIGGER grn_lines_match_lot;

CREATE TABLE new_delivery_checks (
  id                   TEXT PRIMARY KEY,
  store_id             TEXT NOT NULL REFERENCES stores(id),
  purchase_order_id    TEXT NOT NULL REFERENCES purchase_orders(id),
  purchase_invoice_id  TEXT REFERENCES purchase_invoices(id),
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

INSERT INTO new_delivery_checks SELECT * FROM delivery_checks;
DROP TABLE delivery_checks;
ALTER TABLE new_delivery_checks RENAME TO delivery_checks;

CREATE TABLE new_grns (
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
    (source = 'DELIVERY' AND purchase_order_id IS NOT NULL
      AND delivery_check_id IS NOT NULL AND adjustment_request_id IS NULL)
    OR
    (source = 'CORRECTION' AND adjustment_request_id IS NOT NULL AND purchase_order_id IS NULL
      AND purchase_invoice_id IS NULL AND delivery_check_id IS NULL)
  )
);

INSERT INTO new_grns SELECT * FROM grns;
DROP TABLE grns;
ALTER TABLE new_grns RENAME TO grns;
CREATE INDEX idx_grns_order ON grns (purchase_order_id);
CREATE TRIGGER grns_immutable_update BEFORE UPDATE ON grns BEGIN SELECT RAISE(ABORT, 'grns are immutable'); END;
CREATE TRIGGER grns_immutable_delete BEFORE DELETE ON grns BEGIN SELECT RAISE(ABORT, 'grns are immutable'); END;

CREATE TRIGGER grn_lines_match_lot BEFORE INSERT ON grn_lines
WHEN NOT EXISTS (
  SELECT 1 FROM lots l
  JOIN store_products sp ON sp.id = l.store_product_id
  JOIN grns g ON g.id = NEW.grn_id
  WHERE l.id = NEW.lot_id AND sp.product_id = NEW.product_id AND sp.store_id = g.store_id
    AND l.expires_on = NEW.expiration_date
)
BEGIN SELECT RAISE(ABORT, 'GRN line does not match its lot'); END;

-- Matching can happen after either document was recorded, without editing a GRN.
CREATE TABLE purchase_invoice_receipt_matches (
  purchase_invoice_line_id TEXT NOT NULL REFERENCES purchase_invoice_lines(id),
  grn_line_id TEXT NOT NULL REFERENCES grn_lines(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (purchase_invoice_line_id, grn_line_id)
);
CREATE INDEX idx_invoice_receipt_matches_grn ON purchase_invoice_receipt_matches (grn_line_id);

-- Keep the original invoice assignments for receipts created before this migration.
WITH linked AS (
  SELECT il.id AS invoice_line_id, gl.id AS grn_line_id, gl.quantity,
         il.quantity - COALESCE(SUM(gl.quantity) OVER (
           PARTITION BY il.id ORDER BY g.created_at, g.id, gl.rowid
           ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
         ), 0) AS remaining
  FROM purchase_invoice_lines il
  JOIN grns g ON g.purchase_invoice_id = il.purchase_invoice_id
  JOIN grn_lines gl ON gl.grn_id = g.id AND gl.product_id = il.product_id
)
INSERT INTO purchase_invoice_receipt_matches (purchase_invoice_line_id, grn_line_id, quantity)
SELECT invoice_line_id, grn_line_id, min(quantity, remaining)
FROM linked WHERE remaining > 0;
