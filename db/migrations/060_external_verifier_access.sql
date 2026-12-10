-- Existing cases retain the historical recorded-by-Lumino flow. New cases require
-- the invited verifier to make findings, close them, and record the conclusion.
ALTER TABLE verification_cases ADD COLUMN external_required boolean NOT NULL DEFAULT false;
ALTER TABLE verification_cases ALTER COLUMN external_required SET DEFAULT true;
ALTER TABLE verification_cases ADD COLUMN external_closed_by text;
ALTER TABLE verification_cases DROP CONSTRAINT verification_cases_check;
ALTER TABLE verification_cases ADD CONSTRAINT verification_cases_closed_state CHECK (
  (status = 'CLOSED') = (conclusion IS NOT NULL AND report_ref IS NOT NULL AND report_date IS NOT NULL
    AND (closed_by IS NOT NULL OR external_closed_by IS NOT NULL) AND closed_at IS NOT NULL)
);
ALTER TABLE verification_cases ADD CONSTRAINT verification_cases_external_closure CHECK (
  NOT external_required OR closed_by IS NULL
);

ALTER TABLE verification_findings ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE verification_findings ADD COLUMN external_actor_name text;
ALTER TABLE verification_findings ADD CONSTRAINT verification_finding_actor CHECK (created_by IS NOT NULL OR external_actor_name IS NOT NULL);
ALTER TABLE verification_events ALTER COLUMN author_user_id DROP NOT NULL;
ALTER TABLE verification_events DROP CONSTRAINT verification_events_author_side_check;
ALTER TABLE verification_events ADD CONSTRAINT verification_events_author_side_check CHECK (author_side IN ('CUSTOMER', 'LUMINO', 'VERIFIER'));
ALTER TABLE verification_events ADD CONSTRAINT verification_event_actor CHECK (author_user_id IS NOT NULL OR author_side = 'VERIFIER');

CREATE TABLE verification_external_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  case_id uuid NOT NULL REFERENCES verification_cases(id),
  token_hash char(64) NOT NULL UNIQUE,
  recipient_email text NOT NULL,
  issued_by uuid NOT NULL REFERENCES users(id),
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX idx_verification_external_invites_case ON verification_external_invites(case_id, issued_at DESC);
CREATE UNIQUE INDEX idx_verification_external_invites_active ON verification_external_invites(case_id) WHERE revoked_at IS NULL;

CREATE TABLE verification_external_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invite_id uuid NOT NULL UNIQUE REFERENCES verification_external_invites(id),
  token_hash char(64) NOT NULL UNIQUE,
  verifier_name text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE FUNCTION reject_verification_external_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'external verifier access records cannot be deleted'; END IF;
  IF TG_TABLE_NAME = 'verification_external_invites' THEN
    IF (NEW.token_hash, NEW.recipient_email, NEW.case_id, NEW.tenant_id, NEW.issued_by, NEW.issued_at, NEW.expires_at)
        IS DISTINCT FROM (OLD.token_hash, OLD.recipient_email, OLD.case_id, OLD.tenant_id, OLD.issued_by, OLD.issued_at, OLD.expires_at) THEN
      RAISE EXCEPTION 'external verifier invitation identity is immutable';
    END IF;
  ELSIF TG_TABLE_NAME = 'verification_external_sessions' THEN
    IF (NEW.token_hash, NEW.invite_id, NEW.verifier_name, NEW.expires_at)
        IS DISTINCT FROM (OLD.token_hash, OLD.invite_id, OLD.verifier_name, OLD.expires_at) THEN
      RAISE EXCEPTION 'external verifier session identity is immutable';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER verification_external_invites_guard BEFORE UPDATE OR DELETE ON verification_external_invites FOR EACH ROW EXECUTE FUNCTION reject_verification_external_mutation();
CREATE TRIGGER verification_external_sessions_guard BEFORE UPDATE OR DELETE ON verification_external_sessions FOR EACH ROW EXECUTE FUNCTION reject_verification_external_mutation();
