-- Project-specific preparer and reviewer assignments may name different staff,
-- or the same person with a recorded reason at each review decision.
ALTER TABLE service_assignments DROP CONSTRAINT service_assignments_role_check;
ALTER TABLE service_assignments ADD CONSTRAINT service_assignments_role_check CHECK (role IN ('EXPERT', 'REVIEWER'));

ALTER TABLE monitoring_plans DROP CONSTRAINT monitoring_plans_status_check;
ALTER TABLE monitoring_plans ADD CONSTRAINT monitoring_plans_status_check CHECK (status IN ('DRAFT', 'IN_REVIEW', 'PUBLISHED', 'CHANGES_REQUESTED', 'SIGNED'));
DO $$
DECLARE old_check text;
BEGIN
  SELECT c.conname INTO old_check FROM pg_constraint c
  WHERE c.conrelid = 'monitoring_plans'::regclass AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%published_at%'
  LIMIT 1;
  IF old_check IS NULL THEN RAISE EXCEPTION 'monitoring plan publication constraint missing'; END IF;
  EXECUTE format('ALTER TABLE monitoring_plans DROP CONSTRAINT %I', old_check);
END;
$$;
ALTER TABLE monitoring_plans ADD CONSTRAINT monitoring_plans_publication_state_check
  CHECK ((status IN ('DRAFT', 'IN_REVIEW')) = (published_at IS NULL));

CREATE TABLE monitoring_plan_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  plan_id uuid NOT NULL REFERENCES monitoring_plans(id),
  content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  decision text NOT NULL CHECK (decision IN ('APPROVED', 'RETURNED')),
  note text CHECK (char_length(note) <= 2000),
  reviewer_user_id uuid NOT NULL REFERENCES users(id),
  reviewer_name text NOT NULL,
  preparer_user_id uuid NOT NULL REFERENCES users(id),
  preparer_name text NOT NULL,
  same_person_reason text CHECK (char_length(same_person_reason) BETWEEN 2 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reviewer_user_id <> preparer_user_id OR same_person_reason IS NOT NULL),
  CHECK (decision = 'APPROVED' OR char_length(coalesce(note, '')) >= 2)
);
CREATE INDEX idx_monitoring_plan_reviews_plan ON monitoring_plan_reviews(plan_id, created_at DESC);

ALTER TABLE cbam_reviews ADD COLUMN preparer_user_id uuid REFERENCES users(id);
ALTER TABLE cbam_reviews ADD COLUMN preparer_name text;
ALTER TABLE cbam_reviews ADD COLUMN same_person_reason text CHECK (char_length(same_person_reason) BETWEEN 2 AND 500);
ALTER TABLE cbam_reviews ADD CONSTRAINT cbam_reviews_same_person_reason CHECK (
  preparer_user_id IS NULL OR reviewer_user_id <> preparer_user_id OR same_person_reason IS NOT NULL
);

CREATE TABLE cbam_fuel_factor_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  data_item_code text NOT NULL CHECK (data_item_code ~ '^[A-Z0-9_]{2,40}$'),
  ncv_gj numeric NOT NULL CHECK (ncv_gj > 0 AND ncv_gj < 1000),
  ef_t_per_gj numeric NOT NULL CHECK (ef_t_per_gj > 0 AND ef_t_per_gj < 1),
  source text NOT NULL CHECK (char_length(source) BETWEEN 4 AND 500),
  proposed_by uuid NOT NULL REFERENCES users(id),
  proposer_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_cbam_fuel_factor_proposals_project ON cbam_fuel_factor_proposals(project_id, data_item_code, created_at DESC);

CREATE TABLE cbam_fuel_factor_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  proposal_id uuid NOT NULL UNIQUE REFERENCES cbam_fuel_factor_proposals(id),
  decision text NOT NULL CHECK (decision IN ('APPROVED', 'RETURNED')),
  note text CHECK (char_length(note) <= 2000),
  reviewer_user_id uuid NOT NULL REFERENCES users(id),
  reviewer_name text NOT NULL,
  same_person_reason text CHECK (char_length(same_person_reason) BETWEEN 2 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (decision = 'APPROVED' OR char_length(coalesce(note, '')) >= 2)
);
ALTER TABLE cbam_fuel_factors ADD COLUMN review_id uuid REFERENCES cbam_fuel_factor_reviews(id);

-- Old signed versions remain readable. New decisions are append-only.
CREATE FUNCTION reject_independent_review_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'review decisions are immutable';
END;
$$;
CREATE TRIGGER monitoring_plan_reviews_immutable BEFORE UPDATE OR DELETE ON monitoring_plan_reviews FOR EACH ROW EXECUTE FUNCTION reject_independent_review_mutation();
CREATE TRIGGER cbam_fuel_factor_proposals_immutable BEFORE UPDATE OR DELETE ON cbam_fuel_factor_proposals FOR EACH ROW EXECUTE FUNCTION reject_independent_review_mutation();
CREATE TRIGGER cbam_fuel_factor_reviews_immutable BEFORE UPDATE OR DELETE ON cbam_fuel_factor_reviews FOR EACH ROW EXECUTE FUNCTION reject_independent_review_mutation();
