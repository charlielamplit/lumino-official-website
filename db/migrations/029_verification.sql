-- Third-party verification of a signed estimate. The verifier need not log in: a
-- Lumino expert opens the case, records what the verifier raises and when the
-- verifier closes it, and records the conclusion and report. The customer answers
-- findings. Everything is appended; nothing is edited.
CREATE TABLE verification_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  snapshot_id uuid NOT NULL REFERENCES service_input_snapshots(id),
  estimate_sha256 char(64) NOT NULL CHECK (estimate_sha256 ~ '^[0-9a-f]{64}$'),
  verifier text NOT NULL CHECK (char_length(verifier) BETWEEN 2 AND 200),
  opened_by uuid NOT NULL REFERENCES users(id),
  opened_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  conclusion text CHECK (conclusion IN ('VERIFIED', 'VERIFIED_WITH_COMMENTS', 'NOT_VERIFIED')),
  report_ref text CHECK (char_length(report_ref) BETWEEN 1 AND 120),
  report_date date,
  closed_by uuid REFERENCES users(id),
  closed_at timestamptz,
  CHECK ((status = 'CLOSED') = (conclusion IS NOT NULL AND report_ref IS NOT NULL AND report_date IS NOT NULL AND closed_by IS NOT NULL AND closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX idx_verification_cases_open ON verification_cases(project_id) WHERE status = 'OPEN';

CREATE TABLE verification_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  case_id uuid NOT NULL REFERENCES verification_cases(id),
  ref text NOT NULL CHECK (char_length(ref) BETWEEN 1 AND 40),
  text text NOT NULL CHECK (char_length(text) BETWEEN 2 AND 2000),
  severity text NOT NULL CHECK (severity IN ('NON_CONFORMITY', 'MISSTATEMENT', 'RECOMMENDATION')),
  binding_id uuid REFERENCES service_asset_bindings(id),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (case_id, ref)
);

-- Answers from the customer or Lumino, and the verifier's closure as recorded by Lumino.
CREATE TABLE verification_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  finding_id uuid NOT NULL REFERENCES verification_findings(id),
  kind text NOT NULL CHECK (kind IN ('RESPONSE', 'CLOSED')),
  text text NOT NULL CHECK (char_length(text) BETWEEN 2 AND 2000),
  author_user_id uuid NOT NULL REFERENCES users(id),
  author_name text NOT NULL,
  author_side text NOT NULL CHECK (author_side IN ('CUSTOMER', 'LUMINO')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_verification_events_finding ON verification_events(finding_id, created_at);

CREATE FUNCTION reject_verification_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'verification records are immutable';
END;
$$;
CREATE TRIGGER verification_findings_immutable BEFORE UPDATE OR DELETE ON verification_findings FOR EACH ROW EXECUTE FUNCTION reject_verification_mutation();
CREATE TRIGGER verification_events_immutable BEFORE UPDATE OR DELETE ON verification_events FOR EACH ROW EXECUTE FUNCTION reject_verification_mutation();
