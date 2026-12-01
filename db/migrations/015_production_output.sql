-- Production output is collected per facility and product; gas stays per facility.
INSERT INTO enterprise_asset_taxonomy (class_code, asset_type, data_domain, data_item_code, label)
VALUES ('production.output.quantity', 'EVIDENCE', 'PRODUCTION', 'PRODUCTION_T', '产量资料')
ON CONFLICT (class_code) DO NOTHING;

ALTER TABLE extraction_candidates ADD COLUMN product_record_id uuid REFERENCES portal_project_records(id);
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_product CHECK ((data_item_code = 'PRODUCTION_T') = (product_record_id IS NOT NULL));
DROP INDEX idx_manual_candidate_open;
CREATE UNIQUE INDEX idx_manual_candidate_open ON extraction_candidates
  (evidence_id, coalesce(product_record_id, '00000000-0000-0000-0000-000000000000'), period_start, period_end, value)
  WHERE origin = 'MANUAL' AND status = 'READY_FOR_REVIEW';

ALTER TABLE activity_facts ADD COLUMN product_record_id uuid REFERENCES portal_project_records(id);
ALTER TABLE activity_facts ADD COLUMN product_master_id uuid;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_product CHECK ((data_item_code = 'PRODUCTION_T') = (product_record_id IS NOT NULL));
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_product_master
  FOREIGN KEY (tenant_id, product_master_id) REFERENCES enterprise_masters(tenant_id, id);
ALTER TABLE activity_fact_versions ADD COLUMN product_master_version_id uuid REFERENCES enterprise_master_versions(id);

ALTER TABLE service_asset_bindings DROP CONSTRAINT service_asset_bindings_usage_purpose_check;
ALTER TABLE service_asset_bindings ADD CONSTRAINT service_asset_bindings_usage_purpose_check
  CHECK (usage_purpose IN ('FUEL_CONSUMPTION', 'PRODUCTION_OUTPUT'));
