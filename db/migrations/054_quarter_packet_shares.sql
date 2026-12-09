-- A named record of an actual transfer of one immutable packet version.
-- It is not evidence that the importer received or accepted the packet.
CREATE TABLE cbam_quarter_packet_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  version_id uuid NOT NULL,
  importer_name text NOT NULL,
  recipient text NOT NULL CHECK (char_length(recipient) BETWEEN 2 AND 200),
  recipient_contact text NOT NULL CHECK (char_length(recipient_contact) BETWEEN 3 AND 200),
  channel text NOT NULL CHECK (channel IN ('EMAIL', 'PORTAL', 'OTHER')),
  delivery_ref text NOT NULL CHECK (char_length(delivery_ref) BETWEEN 5 AND 500),
  shared_at timestamptz NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, package_id) REFERENCES cbam_quarter_packages(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, version_id) REFERENCES cbam_quarter_export_pack_versions(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, recorded_by) REFERENCES tenant_memberships(tenant_id, user_id),
  UNIQUE (version_id, channel, recipient_contact, delivery_ref)
);
CREATE INDEX cbam_quarter_packet_shares_package ON cbam_quarter_packet_shares(tenant_id, package_id, shared_at DESC);
CREATE TRIGGER cbam_quarter_packet_shares_immutable
  BEFORE UPDATE OR DELETE ON cbam_quarter_packet_shares
  FOR EACH ROW EXECUTE FUNCTION reject_evidence_derivative_mutation();
