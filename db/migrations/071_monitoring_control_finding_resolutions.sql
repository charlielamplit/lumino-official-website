-- A finding can have one named resolution. It fixes the data version and the
-- reviewer's conclusion; later data changes do not rewrite that conclusion.
CREATE TABLE monitoring_control_finding_resolutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  finding_id uuid NOT NULL UNIQUE REFERENCES monitoring_control_findings(id),
  outcome text NOT NULL CHECK (outcome IN ('CORRECTED', 'FILLED', 'CONFIRMED', 'UNCHANGED')),
  resolved_fact_version_id uuid REFERENCES activity_fact_versions(id),
  action_taken text NOT NULL CHECK (char_length(action_taken) BETWEEN 8 AND 1000),
  verification_note text NOT NULL CHECK (char_length(verification_note) BETWEEN 8 AND 1000),
  same_person_reason text CHECK (same_person_reason IS NULL OR char_length(same_person_reason) BETWEEN 8 AND 500),
  verified_by uuid NOT NULL REFERENCES users(id),
  verified_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((outcome = 'UNCHANGED' AND resolved_fact_version_id IS NULL)
    OR (outcome IN ('CORRECTED', 'FILLED', 'CONFIRMED') AND resolved_fact_version_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, verified_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE INDEX idx_control_finding_resolutions_project ON monitoring_control_finding_resolutions(tenant_id, project_id, finding_id);
CREATE TRIGGER control_finding_resolutions_immutable
  BEFORE UPDATE OR DELETE ON monitoring_control_finding_resolutions
  FOR EACH ROW EXECUTE FUNCTION reject_monitoring_control_evidence_mutation();
CREATE TRIGGER annual_project_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON monitoring_control_finding_resolutions
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
