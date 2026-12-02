-- Lumino experts see only the customer projects they are assigned to. An expert's
-- review of an internal estimate is recorded once and never changed; a new snapshot
-- or estimate needs a new review.
CREATE TABLE service_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  staff_user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('EXPERT')),
  assigned_by text NOT NULL CHECK (char_length(assigned_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX idx_service_assignments_active ON service_assignments(project_id, staff_user_id, role) WHERE revoked_at IS NULL;
CREATE INDEX idx_service_assignments_staff ON service_assignments(staff_user_id) WHERE revoked_at IS NULL;

CREATE TABLE cbam_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  snapshot_id uuid NOT NULL REFERENCES service_input_snapshots(id),
  estimate_sha256 char(64) NOT NULL CHECK (estimate_sha256 ~ '^[0-9a-f]{64}$'),
  decision text NOT NULL CHECK (decision IN ('APPROVED', 'RETURNED')),
  comment text CHECK (char_length(comment) <= 2000),
  reviewer_user_id uuid NOT NULL REFERENCES users(id),
  reviewer_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (decision = 'APPROVED' OR char_length(coalesce(comment, '')) >= 2)
);
CREATE INDEX idx_cbam_reviews_project ON cbam_reviews(tenant_id, project_id, created_at DESC);

CREATE FUNCTION reject_cbam_review_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'cbam reviews are immutable';
END;
$$;
CREATE TRIGGER cbam_reviews_immutable BEFORE UPDATE OR DELETE ON cbam_reviews FOR EACH ROW EXECUTE FUNCTION reject_cbam_review_mutation();
