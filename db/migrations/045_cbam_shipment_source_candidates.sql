-- Model-located fields from parsed customs originals. They remain suggestions until
-- a named customer compares the file and applies or rejects them.
ALTER TABLE cbam_shipment_evidence_reviews ADD COLUMN source_locators jsonb;

CREATE TABLE cbam_shipment_source_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  job_id uuid NOT NULL,
  execution_id uuid NOT NULL REFERENCES extraction_executions(id),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  proposal jsonb NOT NULL,
  source_locators jsonb NOT NULL,
  flags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'READY_FOR_REVIEW'
    CHECK (status IN ('READY_FOR_REVIEW', 'APPLIED', 'REJECTED', 'SUPERSEDED')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text CHECK (char_length(decision_note) <= 500),
  applied_review_id uuid REFERENCES cbam_shipment_evidence_reviews(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (execution_id, ordinal),
  FOREIGN KEY (tenant_id, project_id, evidence_id) REFERENCES portal_evidence(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, evidence_id, job_id) REFERENCES extraction_jobs(tenant_id, evidence_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES tenant_memberships(tenant_id, user_id),
  CHECK ((status IN ('APPLIED', 'REJECTED')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((status = 'APPLIED') = (applied_review_id IS NOT NULL))
);
CREATE INDEX cbam_shipment_source_candidates_project ON cbam_shipment_source_candidates(tenant_id, project_id, status, created_at DESC);
