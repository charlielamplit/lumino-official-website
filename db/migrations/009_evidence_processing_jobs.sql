-- An uploaded original is never treated as safe merely because COS accepted it.
CREATE TABLE evidence_processing_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  stage text NOT NULL CHECK (stage IN ('SCAN')),
  status text NOT NULL DEFAULT 'QUEUED'
    CHECK (status IN ('QUEUED', 'RUNNING', 'CLEAN', 'REJECTED', 'FAILED')),
  source_sha256 char(64) NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  processor text NOT NULL DEFAULT 'clamav',
  processor_version text NOT NULL DEFAULT 'v1',
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until timestamptz,
  error_code text,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (evidence_id, stage),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES portal_evidence(tenant_id, id)
);
CREATE INDEX idx_evidence_processing_queue ON evidence_processing_jobs(status, lease_until, created_at)
  WHERE stage = 'SCAN' AND status IN ('QUEUED', 'RUNNING');

-- Existing stored files must be checked before they can be downloaded again.
INSERT INTO evidence_processing_jobs (tenant_id, evidence_id, stage, source_sha256)
SELECT tenant_id, id, 'SCAN', sha256 FROM portal_evidence WHERE status = 'STORED';
