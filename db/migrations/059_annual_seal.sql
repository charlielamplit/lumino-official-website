-- Keep one project per enterprise/year. Every seal freezes a reviewed delivery
-- baseline; a correction opens the next revision without rewriting that baseline.
ALTER TABLE portal_annual_projects ADD COLUMN sealed_at timestamptz;

CREATE TABLE annual_project_seals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  revision integer NOT NULL CHECK (revision >= 1),
  snapshot_id uuid NOT NULL REFERENCES service_input_snapshots(id),
  estimate_sha256 char(64) NOT NULL CHECK (estimate_sha256 ~ '^[0-9a-f]{64}$'),
  approval_id uuid NOT NULL REFERENCES deliverable_approvals(id),
  verification_case_id uuid NOT NULL REFERENCES verification_cases(id),
  package_sheets text NOT NULL,
  package_sha256 char(64) NOT NULL CHECK (package_sha256 ~ '^[0-9a-f]{64}$'),
  source_manifest jsonb NOT NULL,
  sealed_by uuid NOT NULL REFERENCES users(id),
  sealed_by_name text NOT NULL,
  sealed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, revision),
  UNIQUE (verification_case_id)
);
CREATE INDEX idx_annual_project_seals_project ON annual_project_seals(project_id, revision DESC);

CREATE TABLE annual_project_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  prior_seal_id uuid NOT NULL UNIQUE REFERENCES annual_project_seals(id),
  revision integer NOT NULL CHECK (revision >= 2),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 2000),
  opened_by uuid NOT NULL REFERENCES users(id),
  opened_by_name text NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, revision)
);

CREATE FUNCTION reject_annual_archive_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'annual seal and correction records are immutable';
END;
$$;
CREATE TRIGGER annual_project_seals_immutable BEFORE UPDATE OR DELETE ON annual_project_seals FOR EACH ROW EXECUTE FUNCTION reject_annual_archive_mutation();
CREATE TRIGGER annual_project_corrections_immutable BEFORE UPDATE OR DELETE ON annual_project_corrections FOR EACH ROW EXECUTE FUNCTION reject_annual_archive_mutation();

CREATE FUNCTION reject_sealed_project_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_project uuid;
  sealed timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN target_project := OLD.project_id;
  ELSE target_project := NEW.project_id;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.project_id IS DISTINCT FROM NEW.project_id THEN
    SELECT sealed_at INTO sealed FROM portal_annual_projects WHERE id = OLD.project_id FOR SHARE;
    IF sealed IS NOT NULL THEN RAISE EXCEPTION '年度已封存，请先创建更正修订' USING ERRCODE = 'P2370'; END IF;
  END IF;
  SELECT sealed_at INTO sealed FROM portal_annual_projects WHERE id = target_project FOR SHARE;
  IF sealed IS NOT NULL THEN RAISE EXCEPTION '年度已封存，请先创建更正修订' USING ERRCODE = 'P2370'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

-- Every current project-owned table is protected at the database boundary.
-- Receipt of a previously shared immutable packet remains possible after sealing.
DO $$
DECLARE owned_table regclass;
BEGIN
  FOR owned_table IN
    SELECT c.oid::regclass FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'project_id' AND NOT a.attisdropped
    WHERE n.nspname = current_schema() AND c.relkind = 'r' AND a.atttypid = 'uuid'::regtype
      AND c.relname NOT IN ('annual_project_seals', 'annual_project_corrections', 'audit_events',
        'cbam_importer_packet_receipts', 'cbam_quarter_packet_receipt_claims', 'cbam_importer_packet_links')
  LOOP
    EXECUTE format('CREATE TRIGGER annual_project_write_guard BEFORE INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write()', owned_table);
  END LOOP;
END;
$$;
