ALTER TABLE store_products ADD COLUMN reorder_target INTEGER CHECK (reorder_target >= 0);
