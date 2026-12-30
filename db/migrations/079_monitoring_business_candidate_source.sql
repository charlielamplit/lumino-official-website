-- An Agent proposal is only a source for a named business-row confirmation.
-- The proposal itself never contributes to balances or emissions.
ALTER TABLE monitoring_business_values
  ADD COLUMN source_candidate_id uuid;
ALTER TABLE monitoring_business_values
  ADD CONSTRAINT monitoring_business_values_source_candidate_fk
    FOREIGN KEY (tenant_id, source_candidate_id) REFERENCES extraction_candidates(tenant_id, id);
