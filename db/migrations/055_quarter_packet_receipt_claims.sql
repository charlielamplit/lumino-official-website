-- Customer-recorded importer acknowledgements are evidence claims, not confirmed receipts.
-- Only an importer-controlled confirmation may turn a packet into "received".
CREATE UNIQUE INDEX cbam_quarter_packet_shares_scope ON cbam_quarter_packet_shares(tenant_id, project_id, id);
CREATE TABLE cbam_quarter_packet_receipt_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  share_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  evidence_sha256 char(64) NOT NULL,
  source_locator text NOT NULL CHECK (char_length(source_locator) BETWEEN 2 AND 300),
  received_at timestamptz NOT NULL,
  received_by text NOT NULL CHECK (char_length(received_by) BETWEEN 2 AND 200),
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, share_id) REFERENCES cbam_quarter_packet_shares(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, evidence_id) REFERENCES portal_evidence(tenant_id, id),
  FOREIGN KEY (tenant_id, recorded_by) REFERENCES tenant_memberships(tenant_id, user_id),
  UNIQUE (share_id, evidence_id, source_locator)
);
CREATE INDEX cbam_quarter_packet_receipt_claims_share ON cbam_quarter_packet_receipt_claims(tenant_id, share_id, recorded_at DESC);
CREATE TRIGGER cbam_quarter_packet_receipt_claims_immutable
  BEFORE UPDATE OR DELETE ON cbam_quarter_packet_receipt_claims
  FOR EACH ROW EXECUTE FUNCTION reject_evidence_derivative_mutation();
