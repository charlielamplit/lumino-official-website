-- Gas burned by a contractor on this product. It belongs to one step, contractor and
-- product, and an allocated share keeps the totals it was worked out from.
INSERT INTO enterprise_asset_taxonomy (class_code, asset_type, data_domain, data_item_code, label)
VALUES ('energy.outsourced_gas.usage', 'EVIDENCE', 'ENERGY', 'OUTSOURCED_GAS_NM3', '外协工序用能资料')
ON CONFLICT (class_code) DO NOTHING;

ALTER TABLE portal_evidence DROP CONSTRAINT portal_evidence_declared_document_type_check;
ALTER TABLE portal_evidence ADD CONSTRAINT portal_evidence_declared_document_type_check CHECK (declared_document_type IN
  ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'PRODUCTION_RECORD', 'CUSTOMS_EXPORT', 'PURCHASE_INVOICE', 'GOODS_RECEIPT', 'MATERIAL_ISSUE',
   'SUPPLIER_DECLARATION', 'VERIFICATION_REPORT', 'CONTRACTOR_BATCH_RECORD', 'CONTRACTOR_CONFIRMATION', 'OTHER'));
ALTER TABLE enterprise_asset_versions DROP CONSTRAINT enterprise_asset_versions_declared_document_type_check;
ALTER TABLE enterprise_asset_versions ADD CONSTRAINT enterprise_asset_versions_declared_document_type_check CHECK (declared_document_type IN
  ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'PRODUCTION_RECORD', 'CUSTOMS_EXPORT', 'PURCHASE_INVOICE', 'GOODS_RECEIPT', 'MATERIAL_ISSUE',
   'SUPPLIER_DECLARATION', 'VERIFICATION_REPORT', 'CONTRACTOR_BATCH_RECORD', 'CONTRACTOR_CONFIRMATION', 'OTHER'));

ALTER TABLE extraction_candidates ADD COLUMN step_key text;
ALTER TABLE activity_facts ADD COLUMN step_key text;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_step CHECK ((data_item_code = 'OUTSOURCED_GAS_NM3') = (step_key IS NOT NULL));
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_step CHECK ((data_item_code = 'OUTSOURCED_GAS_NM3') = (step_key IS NOT NULL));

ALTER TABLE extraction_candidates DROP CONSTRAINT extraction_candidates_output_basis_check;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_output_basis_check CHECK (output_basis IN
  ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY', 'PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY', 'DIRECT_SEE', 'BATCH_METERED', 'SHARE_ALLOCATED'));
ALTER TABLE activity_facts DROP CONSTRAINT activity_facts_output_basis_check;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_output_basis_check CHECK (output_basis IN
  ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY', 'PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY', 'DIRECT_SEE', 'BATCH_METERED', 'SHARE_ALLOCATED'));
ALTER TABLE extraction_candidates DROP CONSTRAINT extraction_candidates_output_basis;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_output_basis CHECK (CASE data_item_code
  WHEN 'PRODUCTION_T' THEN output_basis IS NOT NULL AND output_basis IN ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY')
  WHEN 'PRECURSOR_T' THEN output_basis IS NOT NULL AND output_basis IN ('PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY')
  WHEN 'PRECURSOR_SEE' THEN output_basis IS NOT NULL AND output_basis = 'DIRECT_SEE'
  WHEN 'OUTSOURCED_GAS_NM3' THEN output_basis IS NOT NULL AND output_basis IN ('BATCH_METERED', 'SHARE_ALLOCATED')
  ELSE output_basis IS NULL END) NOT VALID;
ALTER TABLE activity_facts DROP CONSTRAINT activity_facts_output_basis;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_output_basis CHECK (CASE data_item_code
  WHEN 'PRODUCTION_T' THEN output_basis IS NOT NULL AND output_basis IN ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY')
  WHEN 'PRECURSOR_T' THEN output_basis IS NOT NULL AND output_basis IN ('PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY')
  WHEN 'PRECURSOR_SEE' THEN output_basis IS NOT NULL AND output_basis = 'DIRECT_SEE'
  WHEN 'OUTSOURCED_GAS_NM3' THEN output_basis IS NOT NULL AND output_basis IN ('BATCH_METERED', 'SHARE_ALLOCATED')
  ELSE output_basis IS NULL END) NOT VALID;
ALTER TABLE extraction_candidates DROP CONSTRAINT extraction_candidates_product;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_product CHECK (CASE data_item_code
  WHEN 'PRODUCTION_T' THEN product_record_id IS NOT NULL
  WHEN 'OUTSOURCED_GAS_NM3' THEN product_record_id IS NOT NULL
  WHEN 'PRECURSOR_T' THEN product_record_id IS NULL OR output_basis = 'ISSUED_QUANTITY'
  ELSE product_record_id IS NULL END);
ALTER TABLE activity_facts DROP CONSTRAINT activity_facts_product;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_product CHECK (CASE data_item_code
  WHEN 'PRODUCTION_T' THEN product_record_id IS NOT NULL
  WHEN 'OUTSOURCED_GAS_NM3' THEN product_record_id IS NOT NULL
  WHEN 'PRECURSOR_T' THEN (product_record_id IS NOT NULL) = (output_basis = 'ISSUED_QUANTITY')
  ELSE product_record_id IS NULL END);

DROP INDEX idx_manual_candidate_open;
CREATE UNIQUE INDEX idx_manual_candidate_open ON extraction_candidates
  (evidence_id, coalesce(product_record_id, '00000000-0000-0000-0000-000000000000'), coalesce(output_basis, ''),
   coalesce(precursor_key, ''), coalesce(document_ref, ''), coalesce(step_key, ''), period_start, period_end, value)
  WHERE origin = 'MANUAL' AND status = 'READY_FOR_REVIEW';

ALTER TABLE service_asset_bindings DROP CONSTRAINT service_asset_bindings_usage_purpose_check;
ALTER TABLE service_asset_bindings ADD CONSTRAINT service_asset_bindings_usage_purpose_check
  CHECK (usage_purpose IN ('FUEL_CONSUMPTION', 'PRODUCTION_OUTPUT', 'PRECURSOR_SUPPLY', 'PRECURSOR_CONSUMPTION', 'PRECURSOR_EMISSIONS', 'OUTSOURCED_FUEL'));
