-- Documents that say what the enterprise exports and how it is made: customs
-- declarations, shipment ledgers, product lists, bills of materials, purchase invoices
-- and outsourcing orders. The Agent reads them into scope candidates; a named customer
-- user accepts or rejects each one, and an accepted one is written through the same
-- record rules as a form.
INSERT INTO enterprise_asset_taxonomy (class_code, asset_type, data_domain, data_item_code, label)
VALUES ('scope.annual.documents', 'EVIDENCE', 'SCOPE', 'SCOPE_DOCUMENTS', '年度范围资料')
ON CONFLICT (class_code) DO NOTHING;

ALTER TABLE portal_evidence DROP CONSTRAINT portal_evidence_declared_document_type_check;
ALTER TABLE portal_evidence ADD CONSTRAINT portal_evidence_declared_document_type_check CHECK (declared_document_type IN
  ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'PRODUCTION_RECORD', 'CUSTOMS_EXPORT', 'PURCHASE_INVOICE', 'GOODS_RECEIPT', 'MATERIAL_ISSUE',
   'SUPPLIER_DECLARATION', 'VERIFICATION_REPORT', 'CONTRACTOR_BATCH_RECORD', 'CONTRACTOR_CONFIRMATION',
   'SHIPMENT_LEDGER', 'PRODUCT_LIST', 'BILL_OF_MATERIALS', 'OUTSOURCING_ORDER', 'OTHER'));
ALTER TABLE enterprise_asset_versions DROP CONSTRAINT enterprise_asset_versions_declared_document_type_check;
ALTER TABLE enterprise_asset_versions ADD CONSTRAINT enterprise_asset_versions_declared_document_type_check CHECK (declared_document_type IN
  ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'PRODUCTION_RECORD', 'CUSTOMS_EXPORT', 'PURCHASE_INVOICE', 'GOODS_RECEIPT', 'MATERIAL_ISSUE',
   'SUPPLIER_DECLARATION', 'VERIFICATION_REPORT', 'CONTRACTOR_BATCH_RECORD', 'CONTRACTOR_CONFIRMATION',
   'SHIPMENT_LEDGER', 'PRODUCT_LIST', 'BILL_OF_MATERIALS', 'OUTSOURCING_ORDER', 'OTHER'));

CREATE TABLE scope_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  evidence_id uuid NOT NULL REFERENCES portal_evidence(id),
  job_id uuid NOT NULL REFERENCES extraction_jobs(id),
  execution_id uuid NOT NULL REFERENCES extraction_executions(id),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  kind text NOT NULL CHECK (kind IN ('PRODUCT', 'PRECURSOR', 'OUTSOURCED_STEP')),
  proposal jsonb NOT NULL,
  source_locators jsonb NOT NULL,
  flags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'READY_FOR_REVIEW' CHECK (status IN ('READY_FOR_REVIEW', 'ACCEPTED', 'REJECTED', 'SUPERSEDED')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_note text CHECK (char_length(decision_note) <= 500),
  applied_record_id uuid REFERENCES portal_project_records(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (execution_id, ordinal),
  CHECK ((status IN ('ACCEPTED', 'REJECTED')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((status = 'ACCEPTED') = (applied_record_id IS NOT NULL))
);
CREATE INDEX idx_scope_candidates_project ON scope_candidates(tenant_id, project_id, status);
