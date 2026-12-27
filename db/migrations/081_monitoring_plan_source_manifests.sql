-- Immutable source references prepared for a possible monitoring-plan Agent run.
-- This is not a model run or an authored plan candidate.
CREATE TABLE monitoring_plan_source_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  plan_id uuid NOT NULL REFERENCES monitoring_plans(id),
  manifest_sha256 char(64) NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  manifest jsonb NOT NULL,
  prepared_by uuid NOT NULL REFERENCES users(id),
  prepared_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, manifest_sha256)
);
CREATE INDEX monitoring_plan_source_manifests_latest
  ON monitoring_plan_source_manifests (plan_id, prepared_at DESC);

CREATE FUNCTION reject_monitoring_plan_source_manifest_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'monitoring plan source manifests are immutable';
END;
$$;
CREATE TRIGGER monitoring_plan_source_manifests_immutable
  BEFORE UPDATE OR DELETE ON monitoring_plan_source_manifests
  FOR EACH ROW EXECUTE FUNCTION reject_monitoring_plan_source_manifest_mutation();
