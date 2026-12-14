-- A year is sealed in one of two ways (#308): by a named person once the data is
-- final and verification has closed, or by the system long after the production
-- year has ended, when the data can no longer change. A natural seal keeps
-- whatever stage the year reached; it does not pretend steps were completed.
ALTER TABLE annual_project_seals
  ADD COLUMN seal_kind text NOT NULL DEFAULT 'MANUAL' CHECK (seal_kind IN ('MANUAL', 'NATURAL'));
ALTER TABLE annual_project_seals
  ALTER COLUMN snapshot_id DROP NOT NULL,
  ALTER COLUMN estimate_sha256 DROP NOT NULL,
  ALTER COLUMN approval_id DROP NOT NULL,
  ALTER COLUMN verification_case_id DROP NOT NULL,
  ALTER COLUMN sealed_by DROP NOT NULL;
ALTER TABLE annual_project_seals ADD CONSTRAINT annual_project_seals_manual_complete CHECK (
  seal_kind = 'NATURAL' OR (snapshot_id IS NOT NULL AND estimate_sha256 IS NOT NULL AND approval_id IS NOT NULL
    AND verification_case_id IS NOT NULL AND sealed_by IS NOT NULL));
ALTER TABLE annual_project_seals ADD CONSTRAINT annual_project_seals_natural_by_system CHECK (
  seal_kind = 'MANUAL' OR sealed_by IS NULL);

-- The coordinators hear about a natural seal before it happens.
ALTER TABLE portal_deadline_notifications DROP CONSTRAINT portal_deadline_notifications_kind_check;
ALTER TABLE portal_deadline_notifications ADD CONSTRAINT portal_deadline_notifications_kind_check
  CHECK (kind IN ('material', 'quarter_pack', 'natural_seal'));
