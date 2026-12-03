-- A file uploaded by mistake (blank, wrong file, blocked by the security check) can be
-- voided by the enterprise with a reason. The original and its record stay for audit;
-- a file any confirmed value came from cannot be voided, it is corrected instead.
ALTER TABLE portal_evidence DROP CONSTRAINT portal_evidence_status_check;
ALTER TABLE portal_evidence ADD CONSTRAINT portal_evidence_status_check CHECK (status IN ('PENDING', 'STORED', 'FAILED', 'VOIDED'));

CREATE TABLE evidence_voids (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  evidence_id uuid NOT NULL UNIQUE,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 2 AND 300),
  voided_by uuid NOT NULL REFERENCES users(id),
  voider_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES portal_evidence(tenant_id, id)
);

CREATE FUNCTION reject_evidence_void_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'evidence voids are immutable';
END;
$$;
CREATE TRIGGER evidence_voids_immutable BEFORE UPDATE OR DELETE ON evidence_voids FOR EACH ROW EXECUTE FUNCTION reject_evidence_void_mutation();
