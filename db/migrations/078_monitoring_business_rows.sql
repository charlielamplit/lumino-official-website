-- One supporting original may contain many independent movements. Preserve the
-- old single-row history under the empty legacy key; new rows get a UUID key.
ALTER TABLE monitoring_business_values
  ADD COLUMN record_key text NOT NULL DEFAULT '',
  ADD COLUMN source_locator text NOT NULL DEFAULT '';
ALTER TABLE monitoring_business_values
  DROP CONSTRAINT monitoring_business_values_link_id_revision_key;
ALTER TABLE monitoring_business_values
  ADD CONSTRAINT monitoring_business_values_link_record_revision_key UNIQUE (link_id, record_key, revision),
  ADD CONSTRAINT monitoring_business_values_source_locator_check
    CHECK (source_locator = '' OR char_length(source_locator) BETWEEN 2 AND 200);
CREATE INDEX idx_monitoring_business_values_rows
  ON monitoring_business_values(link_id, record_key, revision DESC);
