-- Emission factors of fuels burned at a facility, and of gas used by a counted
-- outsourced step, are set by the assigned Lumino expert with their source: net
-- calorific value per data unit and emission factor per GJ. The latest per fuel counts;
-- earlier ones stay. Snapshots lock the factors they were calculated with. Never changed.
CREATE TABLE cbam_fuel_factors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  data_item_code text NOT NULL CHECK (data_item_code ~ '^[A-Z0-9_]{2,40}$'),
  ncv_gj numeric NOT NULL CHECK (ncv_gj > 0 AND ncv_gj < 1000),
  ef_t_per_gj numeric NOT NULL CHECK (ef_t_per_gj > 0 AND ef_t_per_gj < 1),
  source text NOT NULL CHECK (char_length(source) BETWEEN 4 AND 500),
  approved_by uuid NOT NULL REFERENCES users(id),
  approver_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_cbam_fuel_factors_project ON cbam_fuel_factors(project_id, data_item_code, created_at DESC);

CREATE FUNCTION reject_fuel_factor_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'fuel factors are immutable';
END;
$$;
CREATE TRIGGER cbam_fuel_factors_immutable BEFORE UPDATE OR DELETE ON cbam_fuel_factors FOR EACH ROW EXECUTE FUNCTION reject_fuel_factor_mutation();
