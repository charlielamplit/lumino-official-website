-- The year's monitoring plan. Lumino drafts it from the confirmed scope and publishes a
-- revision; the customer comments on it and signs it, and signing creates the material
-- plans. A published revision is frozen; changes make a new revision.
CREATE TABLE monitoring_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  revision integer NOT NULL CHECK (revision > 0),
  scope_sha256 char(64) NOT NULL CHECK (scope_sha256 ~ '^[0-9a-f]{64}$'),
  content jsonb NOT NULL,
  content_sha256 char(64) CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'CHANGES_REQUESTED', 'SIGNED')),
  prepared_by uuid NOT NULL REFERENCES users(id),
  prepared_at timestamptz NOT NULL DEFAULT now(),
  published_by uuid REFERENCES users(id),
  published_at timestamptz,
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_note text CHECK (char_length(decision_note) <= 1000),
  UNIQUE (project_id, revision),
  CHECK ((status = 'DRAFT') = (published_at IS NULL)),
  CHECK ((status IN ('SIGNED', 'CHANGES_REQUESTED')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status = 'DRAFT' OR content_sha256 IS NOT NULL)
);
CREATE UNIQUE INDEX idx_monitoring_plans_draft ON monitoring_plans(project_id) WHERE status = 'DRAFT';

CREATE TABLE monitoring_plan_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  plan_id uuid NOT NULL REFERENCES monitoring_plans(id),
  section text NOT NULL CHECK (char_length(section) BETWEEN 1 AND 60),
  text text NOT NULL CHECK (char_length(text) BETWEEN 2 AND 2000),
  author_user_id uuid NOT NULL REFERENCES users(id),
  author_name text NOT NULL,
  author_side text NOT NULL CHECK (author_side IN ('CUSTOMER', 'LUMINO')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_monitoring_plan_comments_plan ON monitoring_plan_comments(plan_id, created_at);

-- Once published, a revision's content and checksum never change.
CREATE FUNCTION guard_monitoring_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'monitoring plans are immutable'; END IF;
  IF OLD.status <> 'DRAFT' AND (NEW.content IS DISTINCT FROM OLD.content OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256 OR NEW.scope_sha256 IS DISTINCT FROM OLD.scope_sha256) THEN
    RAISE EXCEPTION 'published monitoring plans are immutable';
  END IF;
  IF OLD.status IN ('SIGNED', 'CHANGES_REQUESTED') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'decided monitoring plans are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER monitoring_plans_guard BEFORE UPDATE OR DELETE ON monitoring_plans FOR EACH ROW EXECUTE FUNCTION guard_monitoring_plan();
CREATE FUNCTION reject_plan_comment_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'monitoring plan comments are immutable';
END;
$$;
CREATE TRIGGER monitoring_plan_comments_immutable BEFORE UPDATE OR DELETE ON monitoring_plan_comments FOR EACH ROW EXECUTE FUNCTION reject_plan_comment_mutation();
