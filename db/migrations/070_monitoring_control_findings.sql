-- A finding is an append-only observation, not proof that a control ran or a
-- verification conclusion. Its source version and signed plan are frozen.
CREATE TABLE monitoring_control_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  plan_id uuid NOT NULL,
  control_key text NOT NULL CHECK (char_length(control_key) BETWEEN 3 AND 100),
  facility_record_id uuid NOT NULL REFERENCES portal_project_records(id),
  product_record_id uuid REFERENCES portal_project_records(id),
  data_item_code text NOT NULL CHECK (char_length(data_item_code) BETWEEN 2 AND 80),
  period_start date NOT NULL,
  period_end date NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('GAP', 'CANDIDATE', 'FACT_VERSION')),
  candidate_id uuid REFERENCES extraction_candidates(id),
  fact_version_id uuid REFERENCES activity_fact_versions(id),
  evidence_id uuid REFERENCES portal_evidence(id),
  description text NOT NULL CHECK (char_length(description) BETWEEN 8 AND 1000),
  registered_by uuid NOT NULL REFERENCES users(id),
  registered_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  CHECK ((source_kind = 'GAP' AND candidate_id IS NULL AND fact_version_id IS NULL AND evidence_id IS NULL)
    OR (source_kind = 'CANDIDATE' AND candidate_id IS NOT NULL AND fact_version_id IS NULL AND evidence_id IS NOT NULL)
    OR (source_kind = 'FACT_VERSION' AND candidate_id IS NULL AND fact_version_id IS NOT NULL AND evidence_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, project_id, plan_id) REFERENCES monitoring_plans(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, registered_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE INDEX idx_monitoring_control_findings_project ON monitoring_control_findings(tenant_id, project_id, registered_at DESC);
CREATE TRIGGER monitoring_control_findings_immutable
  BEFORE UPDATE OR DELETE ON monitoring_control_findings
  FOR EACH ROW EXECUTE FUNCTION reject_monitoring_control_evidence_mutation();
CREATE TRIGGER annual_project_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON monitoring_control_findings
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
