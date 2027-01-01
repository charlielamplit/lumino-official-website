ALTER TABLE monitoring_plans DROP CONSTRAINT monitoring_plans_status_check;
ALTER TABLE monitoring_plans ADD CONSTRAINT monitoring_plans_status_check
  CHECK (status IN ('DRAFT', 'IN_REVIEW', 'WITHDRAWN', 'PUBLISHED', 'CHANGES_REQUESTED', 'SIGNED'));

ALTER TABLE monitoring_plans DROP CONSTRAINT monitoring_plans_publication_state_check;
ALTER TABLE monitoring_plans ADD CONSTRAINT monitoring_plans_publication_state_check
  CHECK ((status IN ('DRAFT', 'IN_REVIEW', 'WITHDRAWN')) = (published_at IS NULL));

CREATE OR REPLACE FUNCTION guard_monitoring_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'monitoring plans are immutable'; END IF;
  IF OLD.status <> 'DRAFT' AND (NEW.content IS DISTINCT FROM OLD.content OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256 OR NEW.scope_sha256 IS DISTINCT FROM OLD.scope_sha256) THEN
    RAISE EXCEPTION 'published monitoring plans are immutable';
  END IF;
  IF OLD.status IN ('SIGNED', 'CHANGES_REQUESTED', 'WITHDRAWN') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'decided monitoring plans are immutable';
  END IF;
  RETURN NEW;
END;
$$;
