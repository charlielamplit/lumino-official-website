-- New locally prepared candidate packages are Chinese first. Preserve the
-- previous immutable import rows while allowing the explicitly versioned
-- Chinese package to be associated with the same frozen source manifest.
ALTER TABLE monitoring_plan_agent_jobs
  DROP CONSTRAINT monitoring_plan_assisted_origin;

ALTER TABLE monitoring_plan_agent_jobs
  ADD CONSTRAINT monitoring_plan_assisted_origin
    CHECK (created_by IS NOT NULL OR
      (provider = 'codex-session' AND prompt_version IN
        ('codex-assisted-review-1', 'codex-assisted-review-2-zh')));
