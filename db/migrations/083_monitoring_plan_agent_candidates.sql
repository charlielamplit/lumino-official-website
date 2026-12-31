-- Model findings remain separate from the authored monitoring plan.
CREATE TABLE monitoring_plan_agent_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  plan_id uuid NOT NULL REFERENCES monitoring_plans(id),
  source_manifest_id uuid NOT NULL REFERENCES monitoring_plan_source_manifests(id),
  topic_number integer NOT NULL CHECK (topic_number IN (2,3,4,7,9,14,22)),
  prompt_version text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RUNNING','SUCCEEDED','NEEDS_SOURCE_REVIEW','FAILED','STALE')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until timestamptz,
  error_code text,
  questions jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_line_count integer,
  usage jsonb,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX monitoring_plan_agent_jobs_current
  ON monitoring_plan_agent_jobs(source_manifest_id, topic_number, prompt_version, provider, model)
  WHERE status IN ('QUEUED','RUNNING','SUCCEEDED','NEEDS_SOURCE_REVIEW');
CREATE INDEX monitoring_plan_agent_jobs_queue ON monitoring_plan_agent_jobs(status, created_at)
  WHERE status IN ('QUEUED','RUNNING');
CREATE TRIGGER annual_project_write_guard BEFORE INSERT OR UPDATE OR DELETE ON monitoring_plan_agent_jobs
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();

CREATE TABLE monitoring_plan_agent_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  plan_id uuid NOT NULL REFERENCES monitoring_plans(id),
  job_id uuid NOT NULL REFERENCES monitoring_plan_agent_jobs(id),
  topic_number integer NOT NULL,
  fact text NOT NULL CHECK (char_length(fact) BETWEEN 4 AND 500),
  quote text NOT NULL CHECK (char_length(quote) BETWEEN 4 AND 500),
  evidence_id uuid NOT NULL REFERENCES portal_evidence(id),
  derivative_id uuid NOT NULL REFERENCES evidence_derivatives(id),
  source_ref text NOT NULL,
  locator jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX monitoring_plan_agent_candidates_job ON monitoring_plan_agent_candidates(job_id, created_at, id);
CREATE TRIGGER annual_project_write_guard BEFORE INSERT OR UPDATE OR DELETE ON monitoring_plan_agent_candidates
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
CREATE TRIGGER monitoring_plan_agent_candidates_immutable BEFORE UPDATE OR DELETE ON monitoring_plan_agent_candidates
  FOR EACH ROW EXECUTE FUNCTION reject_monitoring_plan_source_manifest_mutation();
