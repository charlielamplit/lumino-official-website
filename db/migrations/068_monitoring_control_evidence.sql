-- Execution records are added after a plan is signed. They are separate from the
-- immutable plan text and always point to a fixed asset classification version.
CREATE UNIQUE INDEX idx_monitoring_plans_tenant_project_id ON monitoring_plans(tenant_id, project_id, id);
CREATE UNIQUE INDEX idx_enterprise_asset_versions_owner_id ON enterprise_asset_versions(tenant_id, asset_id, id);
CREATE TABLE monitoring_control_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  plan_id uuid NOT NULL,
  control_key text NOT NULL CHECK (char_length(control_key) BETWEEN 3 AND 100),
  asset_id uuid NOT NULL,
  asset_version_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 2 AND 200),
  owner_role text NOT NULL CHECK (char_length(owner_role) BETWEEN 2 AND 120),
  registered_by uuid NOT NULL REFERENCES users(id),
  registered_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  UNIQUE (plan_id, control_key, asset_version_id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES enterprise_assets(tenant_id, id),
  FOREIGN KEY (tenant_id, asset_id, asset_version_id) REFERENCES enterprise_asset_versions(tenant_id, asset_id, id),
  FOREIGN KEY (tenant_id, project_id, plan_id) REFERENCES monitoring_plans(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, registered_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE INDEX idx_monitoring_control_evidence_plan ON monitoring_control_evidence(tenant_id, plan_id, control_key, registered_at DESC);

CREATE FUNCTION reject_monitoring_control_evidence_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'monitoring control evidence is immutable';
END;
$$;
CREATE TRIGGER monitoring_control_evidence_immutable
  BEFORE UPDATE OR DELETE ON monitoring_control_evidence
  FOR EACH ROW EXECUTE FUNCTION reject_monitoring_control_evidence_mutation();
CREATE TRIGGER annual_project_write_guard
  BEFORE INSERT OR UPDATE OR DELETE ON monitoring_control_evidence
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
