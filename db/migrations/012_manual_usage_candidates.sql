-- A person may propose usage from a checked original when parsing or extraction
-- cannot. It is still only a candidate until a named confirmer applies it.
ALTER TABLE extraction_candidates ALTER COLUMN job_id DROP NOT NULL;
ALTER TABLE extraction_candidates ALTER COLUMN execution_id DROP NOT NULL;
ALTER TABLE extraction_candidates ADD COLUMN origin text NOT NULL DEFAULT 'MODEL' CHECK (origin IN ('MODEL', 'MANUAL'));
ALTER TABLE extraction_candidates ADD COLUMN entered_by uuid;
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_entered_by_member
  FOREIGN KEY (tenant_id, entered_by) REFERENCES tenant_memberships(tenant_id, user_id);
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_evidence_same_tenant
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES portal_evidence(tenant_id, id);
ALTER TABLE extraction_candidates ADD CONSTRAINT extraction_candidates_origin_source CHECK (
  (origin = 'MODEL' AND job_id IS NOT NULL AND execution_id IS NOT NULL AND entered_by IS NULL)
  OR (origin = 'MANUAL' AND job_id IS NULL AND execution_id IS NULL AND entered_by IS NOT NULL));
CREATE UNIQUE INDEX idx_manual_candidate_open ON extraction_candidates(evidence_id, period_start, period_end, value)
  WHERE origin = 'MANUAL' AND status = 'READY_FOR_REVIEW';
