-- Translation is a separate controlled artifact. The accepted Chinese plan is immutable.
CREATE TABLE monitoring_plan_bilingual (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  plan_id uuid NOT NULL UNIQUE REFERENCES monitoring_plans(id),
  source_content_sha256 char(64) NOT NULL CHECK (source_content_sha256 ~ '^[0-9a-f]{64}$'),
  translations jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(translations) = 'object'),
  suggestions jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(suggestions) = 'object'),
  translation_sha256 char(64) CHECK (translation_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'IN_REVIEW', 'APPROVED')),
  prepared_by uuid NOT NULL REFERENCES users(id),
  prepared_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  review_note text CHECK (char_length(review_note) <= 2000),
  CHECK (status = 'DRAFT' OR translation_sha256 IS NOT NULL),
  CHECK (status <> 'APPROVED' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE INDEX monitoring_plan_bilingual_project ON monitoring_plan_bilingual(project_id, prepared_at DESC);

CREATE FUNCTION guard_monitoring_plan_bilingual() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'reviewed translations are retained'; END IF;
  IF OLD.status = 'APPROVED' THEN RAISE EXCEPTION 'approved translations are immutable'; END IF;
  IF NEW.plan_id IS DISTINCT FROM OLD.plan_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.source_content_sha256 IS DISTINCT FROM OLD.source_content_sha256 THEN
    RAISE EXCEPTION 'translation source is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER monitoring_plan_bilingual_guard BEFORE UPDATE OR DELETE ON monitoring_plan_bilingual
  FOR EACH ROW EXECUTE FUNCTION guard_monitoring_plan_bilingual();
