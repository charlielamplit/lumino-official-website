-- Output must rest on a production schedule/record or a customs export document,
-- and the customer states what the quantity means. Different meanings never mix.
ALTER TABLE portal_evidence DROP CONSTRAINT portal_evidence_declared_document_type_check;
ALTER TABLE portal_evidence ADD CONSTRAINT portal_evidence_declared_document_type_check CHECK (declared_document_type IN
  ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'PRODUCTION_RECORD', 'CUSTOMS_EXPORT', 'OTHER'));
ALTER TABLE enterprise_asset_versions DROP CONSTRAINT enterprise_asset_versions_declared_document_type_check;
ALTER TABLE enterprise_asset_versions ADD CONSTRAINT enterprise_asset_versions_declared_document_type_check CHECK (declared_document_type IN
  ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'PRODUCTION_RECORD', 'CUSTOMS_EXPORT', 'OTHER'));

-- NOT VALID: rows from before this rule keep their history; new ones must comply.
ALTER TABLE extraction_candidates ADD COLUMN output_basis text CHECK (output_basis IN ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY'));
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_output_basis CHECK ((data_item_code = 'PRODUCTION_T') = (output_basis IS NOT NULL)) NOT VALID;
ALTER TABLE activity_facts ADD COLUMN output_basis text CHECK (output_basis IN ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY'));
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_output_basis CHECK ((data_item_code = 'PRODUCTION_T') = (output_basis IS NOT NULL)) NOT VALID;
DROP INDEX idx_manual_candidate_open;
CREATE UNIQUE INDEX idx_manual_candidate_open ON extraction_candidates
  (evidence_id, coalesce(product_record_id, '00000000-0000-0000-0000-000000000000'), coalesce(output_basis, ''), period_start, period_end, value)
  WHERE origin = 'MANUAL' AND status = 'READY_FOR_REVIEW';
