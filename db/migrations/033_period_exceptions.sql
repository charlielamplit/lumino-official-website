-- Production and precursor data of a product should cover the same quarters; otherwise
-- the embedded emissions per tonne are wrong. A named editor may still lock with a stated
-- reason (a quarterly pack issued early, say). The reason holds only for the exact
-- mismatch it was given for, and is written into the snapshot. Never changed.
CREATE TABLE cbam_period_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  mismatch_sha256 char(64) NOT NULL CHECK (mismatch_sha256 ~ '^[0-9a-f]{64}$'),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 2 AND 500),
  created_by uuid NOT NULL REFERENCES users(id),
  creator_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, mismatch_sha256)
);

CREATE FUNCTION reject_period_exception_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'period exceptions are immutable';
END;
$$;
CREATE TRIGGER cbam_period_exceptions_immutable BEFORE UPDATE OR DELETE ON cbam_period_exceptions FOR EACH ROW EXECUTE FUNCTION reject_period_exception_mutation();
