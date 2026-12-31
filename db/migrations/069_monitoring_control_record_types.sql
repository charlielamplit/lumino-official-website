-- Older control links stay historical records; new registrations choose a type.
ALTER TABLE monitoring_control_evidence ADD COLUMN record_type text NOT NULL DEFAULT 'OTHER'
  CHECK (record_type IN ('CALIBRATION_CERTIFICATE', 'INTERNAL_REVIEW', 'OUTSOURCED_CONTROL',
    'IT_CONTROL', 'CORRECTION_RECORD', 'OTHER'));
