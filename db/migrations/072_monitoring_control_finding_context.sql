-- Keep a control finding attached to the exact precursor or outsourced step
-- represented by its ledger row. Historical findings remain immutable; source
-- context is read from their candidate or fact where available.
ALTER TABLE monitoring_control_findings
  ADD COLUMN precursor_key text,
  ADD COLUMN step_key text;

ALTER TABLE monitoring_control_findings ADD CONSTRAINT monitoring_control_findings_context
  CHECK (((data_item_code IN ('PRECURSOR_T', 'PRECURSOR_SEE')) = (precursor_key IS NOT NULL))
    AND ((data_item_code = 'OUTSOURCED_GAS_NM3') = (step_key IS NOT NULL))) NOT VALID;
