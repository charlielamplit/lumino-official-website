-- A named enterprise approver may return a signed deliverable for correction.
-- The signed review cannot be released after return; a new expert review is required.
CREATE TABLE deliverable_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  review_id uuid NOT NULL UNIQUE REFERENCES cbam_reviews(id),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 2 AND 2000),
  returned_by uuid NOT NULL REFERENCES users(id),
  returner_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_deliverable_returns_project ON deliverable_returns(tenant_id, project_id, created_at DESC);

CREATE FUNCTION reject_deliverable_return_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'deliverable returns are immutable';
END;
$$;
CREATE TRIGGER deliverable_returns_immutable BEFORE UPDATE OR DELETE ON deliverable_returns FOR EACH ROW EXECUTE FUNCTION reject_deliverable_return_mutation();
