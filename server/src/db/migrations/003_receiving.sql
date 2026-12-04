CREATE TABLE delivery_inspection_requests (
  store_id TEXT NOT NULL REFERENCES stores(id),
  request_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  result_json TEXT NOT NULL,
  PRIMARY KEY (store_id, request_key)
);

CREATE TABLE purchase_order_cancellations (
  order_id TEXT PRIMARY KEY REFERENCES purchase_orders(id),
  supplier_reference TEXT NOT NULL,
  canceled_by TEXT NOT NULL REFERENCES users(id),
  canceled_at TEXT NOT NULL
);

CREATE TABLE purchase_order_cancellation_lines (
  order_id TEXT NOT NULL REFERENCES purchase_order_cancellations(order_id),
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);
