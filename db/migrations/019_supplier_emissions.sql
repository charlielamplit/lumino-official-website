-- A supplier's declared embedded emissions. Without an independent verification
-- report on file it may be kept, but no service may use it.
INSERT INTO enterprise_asset_taxonomy (class_code, asset_type, data_domain, data_item_code, label)
VALUES ('precursor.supplier.emissions', 'EVIDENCE', 'PRODUCTION', 'PRECURSOR_SEE', '供应商排放声明资料')
ON CONFLICT (class_code) DO NOTHING;

ALTER TABLE portal_evidence DROP CONSTRAINT portal_evidence_declared_document_type_check;
ALTER TABLE portal_evidence ADD CONSTRAINT portal_evidence_declared_document_type_check CHECK (declared_document_type IN
  ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'PRODUCTION_RECORD', 'CUSTOMS_EXPORT', 'PURCHASE_INVOICE', 'GOODS_RECEIPT', 'MATERIAL_ISSUE',
   'SUPPLIER_DECLARATION', 'VERIFICATION_REPORT', 'OTHER'));
ALTER TABLE enterprise_asset_versions DROP CONSTRAINT enterprise_asset_versions_declared_document_type_check;
ALTER TABLE enterprise_asset_versions ADD CONSTRAINT enterprise_asset_versions_declared_document_type_check CHECK (declared_document_type IN
  ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'PRODUCTION_RECORD', 'CUSTOMS_EXPORT', 'PURCHASE_INVOICE', 'GOODS_RECEIPT', 'MATERIAL_ISSUE',
   'SUPPLIER_DECLARATION', 'VERIFICATION_REPORT', 'OTHER'));

ALTER TABLE extraction_candidates DROP CONSTRAINT extraction_candidates_output_basis_check;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_output_basis_check CHECK (output_basis IN
  ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY', 'PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY', 'DIRECT_SEE'));
ALTER TABLE activity_facts DROP CONSTRAINT activity_facts_output_basis_check;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_output_basis_check CHECK (output_basis IN
  ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY', 'PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY', 'DIRECT_SEE'));
ALTER TABLE extraction_candidates DROP CONSTRAINT extraction_candidates_output_basis;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_output_basis CHECK (CASE data_item_code
  WHEN 'PRODUCTION_T' THEN output_basis IS NOT NULL AND output_basis IN ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY')
  WHEN 'PRECURSOR_T' THEN output_basis IS NOT NULL AND output_basis IN ('PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY')
  WHEN 'PRECURSOR_SEE' THEN output_basis IS NOT NULL AND output_basis = 'DIRECT_SEE'
  ELSE output_basis IS NULL END) NOT VALID;
ALTER TABLE activity_facts DROP CONSTRAINT activity_facts_output_basis;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_output_basis CHECK (CASE data_item_code
  WHEN 'PRODUCTION_T' THEN output_basis IS NOT NULL AND output_basis IN ('QUALIFIED_OUTPUT', 'TOTAL_OUTPUT', 'EXPORTED_QUANTITY')
  WHEN 'PRECURSOR_T' THEN output_basis IS NOT NULL AND output_basis IN ('PURCHASED_QUANTITY', 'RECEIVED_QUANTITY', 'ISSUED_QUANTITY')
  WHEN 'PRECURSOR_SEE' THEN output_basis IS NOT NULL AND output_basis = 'DIRECT_SEE'
  ELSE output_basis IS NULL END) NOT VALID;

ALTER TABLE extraction_candidates DROP CONSTRAINT extraction_candidates_precursor;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_precursor CHECK (
  (precursor IS NULL) = (precursor_key IS NULL)
  AND CASE WHEN data_item_code IN ('PRECURSOR_T', 'PRECURSOR_SEE') THEN document_ref IS NOT NULL AND (status <> 'APPLIED' OR precursor_key IS NOT NULL)
      ELSE precursor_key IS NULL AND document_ref IS NULL END);
ALTER TABLE activity_facts DROP CONSTRAINT activity_facts_precursor;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_precursor CHECK (
  (precursor IS NULL) = (precursor_key IS NULL)
  AND (data_item_code IN ('PRECURSOR_T', 'PRECURSOR_SEE')) = (precursor_key IS NOT NULL)
  AND (data_item_code IN ('PRECURSOR_T', 'PRECURSOR_SEE')) = (document_ref IS NOT NULL));

ALTER TABLE activity_fact_versions ADD COLUMN verifier text CHECK (char_length(verifier) BETWEEN 2 AND 120);
ALTER TABLE activity_fact_versions ADD COLUMN verification_ref text CHECK (char_length(verification_ref) BETWEEN 1 AND 60);
ALTER TABLE activity_fact_versions ADD COLUMN verification_evidence_id uuid;
ALTER TABLE activity_fact_versions ADD COLUMN verification_evidence_sha256 char(64);
ALTER TABLE activity_fact_versions ADD CONSTRAINT activity_fact_versions_verification_evidence
  FOREIGN KEY (tenant_id, verification_evidence_id) REFERENCES portal_evidence(tenant_id, id);
ALTER TABLE activity_fact_versions ADD CONSTRAINT activity_fact_versions_verification CHECK (
  num_nonnulls(verifier, verification_ref, verification_evidence_id, verification_evidence_sha256) IN (0, 4));

ALTER TABLE service_asset_bindings DROP CONSTRAINT service_asset_bindings_usage_purpose_check;
ALTER TABLE service_asset_bindings ADD CONSTRAINT service_asset_bindings_usage_purpose_check
  CHECK (usage_purpose IN ('FUEL_CONSUMPTION', 'PRODUCTION_OUTPUT', 'PRECURSOR_SUPPLY', 'PRECURSOR_CONSUMPTION', 'PRECURSOR_EMISSIONS'));
