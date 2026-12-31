-- Earlier chapter-only approvals are retained as immutable history. A new draft
-- for the same signed Chinese plan may complete the appendices and be reviewed.
ALTER TABLE monitoring_plan_bilingual DROP CONSTRAINT monitoring_plan_bilingual_plan_id_key;
CREATE UNIQUE INDEX monitoring_plan_bilingual_active_plan
  ON monitoring_plan_bilingual(plan_id) WHERE status IN ('DRAFT', 'IN_REVIEW');
CREATE INDEX monitoring_plan_bilingual_latest_plan
  ON monitoring_plan_bilingual(plan_id, prepared_at DESC, id DESC);
