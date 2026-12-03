-- Before the deliverable goes to the importer, a named approver of the enterprise
-- approves the version the Lumino expert signed. One approval per signed review;
-- a newer snapshot, estimate or review needs a new approval. Never changed.
CREATE TABLE deliverable_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  review_id uuid NOT NULL UNIQUE REFERENCES cbam_reviews(id),
  note text CHECK (char_length(note) <= 1000),
  approved_by uuid NOT NULL REFERENCES users(id),
  approver_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_deliverable_approvals_project ON deliverable_approvals(tenant_id, project_id, created_at DESC);

CREATE FUNCTION reject_deliverable_approval_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'deliverable approvals are immutable';
END;
$$;
CREATE TRIGGER deliverable_approvals_immutable BEFORE UPDATE OR DELETE ON deliverable_approvals FOR EACH ROW EXECUTE FUNCTION reject_deliverable_approval_mutation();
