-- A one-time, locally prepared review draft can share the immutable source
-- manifest and cited fact records without impersonating an assigned expert.
ALTER TABLE monitoring_plan_agent_jobs
  ADD COLUMN draft_suggestion jsonb,
  ALTER COLUMN created_by DROP NOT NULL;

ALTER TABLE monitoring_plan_agent_jobs
  ADD CONSTRAINT monitoring_plan_assisted_draft_shape
    CHECK (draft_suggestion IS NULL OR jsonb_typeof(draft_suggestion) = 'object'),
  ADD CONSTRAINT monitoring_plan_assisted_origin
    CHECK (created_by IS NOT NULL OR
      (provider = 'codex-session' AND prompt_version = 'codex-assisted-review-1'));
