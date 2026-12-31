-- The expert plan has 21 authored chapters (02-22). Keep the source manifest,
-- tenant, project and review gates on every queued or locally authored topic.
ALTER TABLE monitoring_plan_agent_jobs
  DROP CONSTRAINT monitoring_plan_agent_jobs_topic_number_check;

ALTER TABLE monitoring_plan_agent_jobs
  ADD CONSTRAINT monitoring_plan_agent_jobs_topic_number_check
    CHECK (topic_number BETWEEN 2 AND 22);
