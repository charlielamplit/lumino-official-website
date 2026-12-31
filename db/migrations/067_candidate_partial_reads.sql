-- A partly read value is kept for a person to finish instead of being thrown away
-- (2026-12-15): a production figure whose product name did not match may wait without
-- a product, flagged, and is applied only once a person has chosen the product.
ALTER TABLE extraction_candidates DROP CONSTRAINT extraction_candidates_product;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_product CHECK (
  CASE data_item_code
    WHEN 'PRODUCTION_T' THEN product_record_id IS NOT NULL
      OR (status <> 'APPLIED' AND 'PRODUCT_UNRESOLVED' = ANY (flags))
    WHEN 'OUTSOURCED_GAS_NM3' THEN product_record_id IS NOT NULL
    WHEN 'PRECURSOR_T' THEN product_record_id IS NULL OR output_basis = 'ISSUED_QUANTITY'
    ELSE product_record_id IS NULL
  END);
