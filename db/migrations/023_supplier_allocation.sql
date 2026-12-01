-- The free allocation a supplier declares beside its emissions. Same document, same
-- verification, another measure; the two are never added together.
ALTER TABLE extraction_candidates DROP CONSTRAINT extraction_candidates_output_basis_check;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_output_basis_check CHECK (output_basis IN
  ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY', 'PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY', 'DIRECT_SEE', 'EMBEDDED_ALLOCATION', 'BATCH_METERED', 'SHARE_ALLOCATED'));
ALTER TABLE extraction_candidates DROP CONSTRAINT extraction_candidates_output_basis;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_output_basis CHECK (CASE data_item_code
  WHEN 'PRODUCTION_T' THEN output_basis IS NOT NULL AND output_basis IN ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY')
  WHEN 'PRECURSOR_T' THEN output_basis IS NOT NULL AND output_basis IN ('PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY')
  WHEN 'PRECURSOR_SEE' THEN output_basis IS NOT NULL AND output_basis IN ('DIRECT_SEE', 'EMBEDDED_ALLOCATION')
  WHEN 'OUTSOURCED_GAS_NM3' THEN output_basis IS NOT NULL AND output_basis IN ('BATCH_METERED', 'SHARE_ALLOCATED')
  ELSE output_basis IS NULL END) NOT VALID;
ALTER TABLE activity_facts DROP CONSTRAINT activity_facts_output_basis_check;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_output_basis_check CHECK (output_basis IN
  ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY', 'PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY', 'DIRECT_SEE', 'EMBEDDED_ALLOCATION', 'BATCH_METERED', 'SHARE_ALLOCATED'));
ALTER TABLE activity_facts DROP CONSTRAINT activity_facts_output_basis;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_output_basis CHECK (CASE data_item_code
  WHEN 'PRODUCTION_T' THEN output_basis IS NOT NULL AND output_basis IN ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY')
  WHEN 'PRECURSOR_T' THEN output_basis IS NOT NULL AND output_basis IN ('PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY')
  WHEN 'PRECURSOR_SEE' THEN output_basis IS NOT NULL AND output_basis IN ('DIRECT_SEE', 'EMBEDDED_ALLOCATION')
  WHEN 'OUTSOURCED_GAS_NM3' THEN output_basis IS NOT NULL AND output_basis IN ('BATCH_METERED', 'SHARE_ALLOCATED')
  ELSE output_basis IS NULL END) NOT VALID;
