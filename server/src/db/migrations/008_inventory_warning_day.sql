ALTER TABLE recommendations ADD COLUMN activity_date TEXT;

CREATE UNIQUE INDEX idx_recommendations_activity_date
  ON recommendations (store_product_id, activity_date);
