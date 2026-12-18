-- A confirmed fact can be voided without altering its immutable versions.
-- The void record is append-only and excludes the fact from future use.
CREATE TABLE activity_fact_voids (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  fact_id uuid PRIMARY KEY,
  version_id uuid NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 2 AND 500),
  voided_by uuid NOT NULL,
  voided_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, fact_id, version_id) REFERENCES activity_fact_versions(tenant_id, fact_id, id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE INDEX idx_activity_fact_voids_project ON activity_fact_voids(tenant_id, project_id);
CREATE TRIGGER activity_fact_voids_immutable BEFORE UPDATE OR DELETE ON activity_fact_voids
  FOR EACH ROW EXECUTE FUNCTION reject_activity_fact_version_mutation();
CREATE TRIGGER annual_project_write_guard BEFORE INSERT OR UPDATE OR DELETE ON activity_fact_voids
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();

-- Reuse the existing monitoring finding and named resolution for a voided value.
ALTER TABLE monitoring_control_finding_resolutions
  DROP CONSTRAINT monitoring_control_finding_resolutions_outcome_check,
  DROP CONSTRAINT monitoring_control_finding_resolutions_check;
ALTER TABLE monitoring_control_finding_resolutions
  ADD CONSTRAINT monitoring_control_finding_resolutions_outcome_check
    CHECK (outcome IN ('CORRECTED', 'FILLED', 'CONFIRMED', 'UNCHANGED', 'VOIDED')),
  ADD CONSTRAINT monitoring_control_finding_resolutions_check
    CHECK ((outcome IN ('UNCHANGED', 'VOIDED') AND resolved_fact_version_id IS NULL)
      OR (outcome IN ('CORRECTED', 'FILLED', 'CONFIRMED') AND resolved_fact_version_id IS NOT NULL));
