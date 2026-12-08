-- A preparation is a named, immutable submission of one precise estimate version.
CREATE TABLE cbam_estimate_preparations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  snapshot_id uuid NOT NULL REFERENCES service_input_snapshots(id),
  estimate_sha256 char(64) NOT NULL CHECK (estimate_sha256 ~ '^[0-9a-f]{64}$'),
  prepared_by uuid NOT NULL REFERENCES users(id),
  preparer_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (snapshot_id, estimate_sha256)
);
CREATE INDEX idx_cbam_estimate_preparations_project ON cbam_estimate_preparations(project_id, created_at DESC);
CREATE TRIGGER cbam_estimate_preparations_immutable BEFORE UPDATE OR DELETE ON cbam_estimate_preparations FOR EACH ROW EXECUTE FUNCTION reject_independent_review_mutation();

CREATE FUNCTION guard_fuel_factor_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proposal cbam_fuel_factor_proposals%ROWTYPE;
BEGIN
  SELECT * INTO proposal FROM cbam_fuel_factor_proposals WHERE id = NEW.proposal_id;
  IF proposal.id IS NULL OR proposal.project_id <> NEW.project_id OR proposal.tenant_id <> NEW.tenant_id THEN
    RAISE EXCEPTION 'factor proposal does not belong to this project';
  END IF;
  IF proposal.proposed_by = NEW.reviewer_user_id AND NEW.same_person_reason IS NULL THEN
    RAISE EXCEPTION 'same-person factor review requires a reason';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER cbam_fuel_factor_review_guard BEFORE INSERT ON cbam_fuel_factor_reviews FOR EACH ROW EXECUTE FUNCTION guard_fuel_factor_review();
