-- Files uploaded without saying what they are. They wait in the year's unfiled plan,
-- with no facility yet; the Agent proposes where each belongs, and a named editor files
-- it into a material plan. Filing appends a confirmed classification revision.
INSERT INTO enterprise_asset_taxonomy (class_code, asset_type, data_domain, data_item_code, label)
VALUES ('inbox.unfiled', 'EVIDENCE', 'INBOX', 'UNFILED_DOCUMENTS', '待归类资料')
ON CONFLICT (class_code) DO NOTHING;

ALTER TABLE enterprise_assets ALTER COLUMN facility_record_id DROP NOT NULL;
ALTER TABLE enterprise_asset_versions DROP CONSTRAINT enterprise_asset_versions_classification_source_check;
ALTER TABLE enterprise_asset_versions ADD CONSTRAINT enterprise_asset_versions_classification_source_check
  CHECK (classification_source IN ('MATERIAL_REQUEST', 'FILING'));

CREATE TABLE filing_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  evidence_id uuid NOT NULL REFERENCES portal_evidence(id),
  job_id uuid NOT NULL REFERENCES extraction_jobs(id),
  execution_id uuid NOT NULL REFERENCES extraction_executions(id),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  proposal jsonb NOT NULL,
  source_locators jsonb NOT NULL,
  flags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'READY_FOR_REVIEW' CHECK (status IN ('READY_FOR_REVIEW', 'ACCEPTED', 'SUPERSEDED')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (execution_id, ordinal)
);
CREATE INDEX idx_filing_candidates_evidence ON filing_candidates(tenant_id, evidence_id, status);
