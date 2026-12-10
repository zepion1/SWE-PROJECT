ALTER TABLE customers ADD COLUMN verified_at TEXT;

CREATE TABLE customer_verifications (
  customer_id TEXT PRIMARY KEY REFERENCES customers(id),
  token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE customer_sessions (
  token_hash TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  expires_at TEXT NOT NULL
);

ALTER TABLE subscriptions ADD COLUMN sending_at TEXT;

CREATE INDEX idx_store_products_public_product ON store_products (product_id, store_id) WHERE active = 1;
