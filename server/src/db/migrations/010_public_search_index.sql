CREATE VIRTUAL TABLE product_search USING fts5(
  brand_name, generic_name, ndc, content='products', content_rowid='rowid', tokenize='trigram'
);
INSERT INTO product_search (product_search) VALUES ('rebuild');

CREATE TRIGGER product_search_insert AFTER INSERT ON products BEGIN
  INSERT INTO product_search(rowid, brand_name, generic_name, ndc)
    VALUES (new.rowid, new.brand_name, new.generic_name, new.ndc);
END;

CREATE TRIGGER product_search_delete AFTER DELETE ON products BEGIN
  INSERT INTO product_search(product_search, rowid, brand_name, generic_name, ndc)
    VALUES ('delete', old.rowid, old.brand_name, old.generic_name, old.ndc);
END;

CREATE TRIGGER product_search_update AFTER UPDATE OF brand_name, generic_name, ndc ON products BEGIN
  INSERT INTO product_search(product_search, rowid, brand_name, generic_name, ndc)
    VALUES ('delete', old.rowid, old.brand_name, old.generic_name, old.ndc);
  INSERT INTO product_search(rowid, brand_name, generic_name, ndc)
    VALUES (new.rowid, new.brand_name, new.generic_name, new.ndc);
END;
