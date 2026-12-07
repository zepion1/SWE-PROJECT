CREATE TABLE physical_counts (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES stores(id),
  lot_id TEXT NOT NULL REFERENCES lots(id),
  calculated_quantity INTEGER NOT NULL CHECK (calculated_quantity >= 0),
  counted_quantity INTEGER NOT NULL CHECK (counted_quantity >= 0),
  counted_by TEXT NOT NULL REFERENCES users(id),
  counted_at TEXT NOT NULL,
  adjustment_request_id TEXT UNIQUE REFERENCES adjustment_requests(id)
);

CREATE TABLE synchronization_conflicts (
  store_id TEXT NOT NULL REFERENCES stores(id),
  external_event_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  code TEXT NOT NULL CHECK (code IN ('INSUFFICIENT_STOCK', 'EXPIRED_LOT', 'PRODUCT_UNAVAILABLE')),
  message TEXT NOT NULL,
  details_json TEXT,
  detected_at TEXT NOT NULL,
  PRIMARY KEY (store_id, external_event_id)
);
