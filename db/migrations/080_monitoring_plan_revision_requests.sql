-- A signed plan remains immutable when the customer requests a later revision.
ALTER TABLE monitoring_plan_comments
  ADD COLUMN kind text NOT NULL DEFAULT 'COMMENT'
  CHECK (kind IN ('COMMENT', 'REVISION_REQUEST'));
