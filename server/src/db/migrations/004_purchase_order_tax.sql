ALTER TABLE purchase_order_lines ADD COLUMN estimated_tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (estimated_tax_cents >= 0);
