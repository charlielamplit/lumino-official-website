-- A one-time invitation is scoped to one actual packet share. The link holder
-- gets a short external session, never a tenant membership or Portal workspace.
CREATE TABLE cbam_importer_packet_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  share_id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE,
  recipient_email text NOT NULL,
  issued_by uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id, project_id, share_id) REFERENCES cbam_quarter_packet_shares(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, issued_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE INDEX cbam_importer_packet_links_share ON cbam_importer_packet_links(tenant_id, share_id, issued_at DESC);

CREATE TABLE cbam_importer_packet_sessions (
  token_hash char(64) PRIMARY KEY,
  link_id uuid NOT NULL REFERENCES cbam_importer_packet_links(id),
  recipient_name text NOT NULL CHECK (char_length(recipient_name) BETWEEN 2 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX cbam_importer_packet_sessions_link ON cbam_importer_packet_sessions(link_id);

CREATE TABLE cbam_importer_packet_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  share_id uuid NOT NULL UNIQUE,
  link_id uuid NOT NULL REFERENCES cbam_importer_packet_links(id),
  version_id uuid NOT NULL,
  packet_sha256 char(64) NOT NULL,
  recipient_name text NOT NULL,
  recipient_email text NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, share_id) REFERENCES cbam_quarter_packet_shares(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, version_id) REFERENCES cbam_quarter_export_pack_versions(tenant_id, project_id, id)
);
CREATE INDEX cbam_importer_packet_receipts_tenant ON cbam_importer_packet_receipts(tenant_id, project_id, confirmed_at DESC);
CREATE TRIGGER cbam_importer_packet_receipts_immutable
  BEFORE UPDATE OR DELETE ON cbam_importer_packet_receipts
  FOR EACH ROW EXECUTE FUNCTION reject_evidence_derivative_mutation();
