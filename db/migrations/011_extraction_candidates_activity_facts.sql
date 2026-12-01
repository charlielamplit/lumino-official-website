-- Model output is only ever a candidate. A named customer user applies it, which
-- creates an append-only activity fact version in the same transaction.
CREATE UNIQUE INDEX IF NOT EXISTS idx_evidence_derivatives_tenant_evidence ON evidence_derivatives(tenant_id, evidence_id, id);

CREATE TABLE extraction_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  derivative_id uuid NOT NULL,
  extractor_version text NOT NULL CHECK (extractor_version ~ '^[0-9a-z.-]{1,40}$'),
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 120),
  model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'QUEUED'
    CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'NEEDS_MANUAL_REVIEW', 'FAILED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  not_before timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  error_code text,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (derivative_id, extractor_version, provider, model),
  UNIQUE (tenant_id, evidence_id, id),
  FOREIGN KEY (tenant_id, evidence_id, derivative_id) REFERENCES evidence_derivatives(tenant_id, evidence_id, id)
);
CREATE INDEX idx_extraction_jobs_queue ON extraction_jobs(created_at) WHERE status IN ('QUEUED', 'RUNNING');

CREATE TABLE extraction_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES extraction_jobs(id),
  attempt integer NOT NULL CHECK (attempt > 0),
  status text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
  error_code text,
  usage jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (job_id, attempt)
);

CREATE TABLE extraction_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  job_id uuid NOT NULL,
  execution_id uuid NOT NULL REFERENCES extraction_executions(id),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  material_request_id uuid NOT NULL REFERENCES portal_project_records(id),
  facility_record_id uuid NOT NULL REFERENCES portal_project_records(id),
  data_item_code text NOT NULL,
  raw_value text NOT NULL,
  raw_unit text NOT NULL,
  value numeric NOT NULL CHECK (value > 0),
  unit text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  source_locators jsonb NOT NULL,
  flags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'READY_FOR_REVIEW'
    CHECK (status IN ('READY_FOR_REVIEW', 'APPLIED', 'REJECTED', 'SUPERSEDED')),
  revision integer NOT NULL DEFAULT 1,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  CHECK ((status IN ('APPLIED', 'REJECTED')) = (decided_by IS NOT NULL)),
  UNIQUE (job_id, ordinal),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id, job_id) REFERENCES extraction_jobs(tenant_id, evidence_id, id)
);
CREATE INDEX idx_extraction_candidates_tenant ON extraction_candidates(tenant_id, status, created_at DESC);

CREATE TABLE activity_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  facility_record_id uuid NOT NULL REFERENCES portal_project_records(id),
  data_item_code text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX idx_activity_facts_scope ON activity_facts(tenant_id, facility_record_id, data_item_code);

CREATE TABLE activity_fact_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  fact_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  parent_version_id uuid REFERENCES activity_fact_versions(id),
  candidate_id uuid NOT NULL UNIQUE,
  evidence_id uuid NOT NULL,
  evidence_sha256 char(64) NOT NULL,
  raw_value text NOT NULL,
  raw_unit text NOT NULL,
  value numeric NOT NULL CHECK (value > 0),
  unit text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  source_locators jsonb NOT NULL,
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  note text,
  UNIQUE (fact_id, revision),
  FOREIGN KEY (tenant_id, fact_id) REFERENCES activity_facts(tenant_id, id),
  FOREIGN KEY (tenant_id, candidate_id) REFERENCES extraction_candidates(tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES portal_evidence(tenant_id, id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE FUNCTION reject_activity_fact_version_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'activity fact versions are immutable';
END;
$$;
CREATE TRIGGER activity_fact_versions_immutable
  BEFORE UPDATE OR DELETE ON activity_fact_versions
  FOR EACH ROW EXECUTE FUNCTION reject_activity_fact_version_mutation();
