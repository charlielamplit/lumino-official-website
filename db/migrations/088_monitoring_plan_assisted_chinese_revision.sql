-- Keep the earlier review packages immutable while allowing a revised local
-- Chinese candidate for the same frozen source manifest.
ALTER TABLE monitoring_plan_agent_jobs
  DROP CONSTRAINT monitoring_plan_assisted_origin;

ALTER TABLE monitoring_plan_agent_jobs
  ADD CONSTRAINT monitoring_plan_assisted_origin
    CHECK (created_by IS NOT NULL OR
      (provider = 'codex-session' AND prompt_version IN
        ('codex-assisted-review-1', 'codex-assisted-review-2-zh', 'codex-assisted-review-3-zh')));
