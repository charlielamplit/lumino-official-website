-- Parsing is a separate, versioned step after the malware scan. A parse result
-- describes what the file says and where; it is never a confirmed activity fact.
CREATE TABLE evidence_parse_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  source_sha256 char(64) NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  parser_name text NOT NULL CHECK (parser_name ~ '^[a-z0-9-]{1,40}$'),
  parser_version text NOT NULL CHECK (parser_version ~ '^[0-9a-z.]{1,20}$'),
  status text NOT NULL DEFAULT 'QUEUED'
    CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'NEEDS_MANUAL_REVIEW', 'FAILED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  not_before timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  error_code text,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (evidence_id, source_sha256, parser_name, parser_version),
  UNIQUE (tenant_id, evidence_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES portal_evidence(tenant_id, id)
);
CREATE INDEX idx_evidence_parse_queue ON evidence_parse_jobs(parser_name, parser_version, created_at)
  WHERE status IN ('QUEUED', 'RUNNING');

-- The derivative body lives in private object storage; only its identity,
-- digest and statistics are kept here.
CREATE TABLE evidence_derivatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  job_id uuid NOT NULL UNIQUE,
  parser_name text NOT NULL,
  parser_version text NOT NULL,
  source_sha256 char(64) NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  object_key text NOT NULL UNIQUE,
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_length integer NOT NULL CHECK (byte_length > 0),
  stats jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, evidence_id, job_id) REFERENCES evidence_parse_jobs(tenant_id, evidence_id, id)
);
CREATE INDEX idx_evidence_derivatives_evidence ON evidence_derivatives(tenant_id, evidence_id, created_at DESC);

CREATE FUNCTION reject_evidence_derivative_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'evidence derivatives are immutable';
END;
$$;
CREATE TRIGGER evidence_derivatives_immutable
  BEFORE UPDATE OR DELETE ON evidence_derivatives
  FOR EACH ROW EXECUTE FUNCTION reject_evidence_derivative_mutation();
