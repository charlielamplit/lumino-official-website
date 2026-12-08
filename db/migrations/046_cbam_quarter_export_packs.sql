-- Immutable export-evidence packets, scoped to one importer and quarter.
-- These packets contain declared shipments and source reviews, not a CBAM emissions declaration.
CREATE UNIQUE INDEX cbam_quarter_packages_tenant_project_id
  ON cbam_quarter_packages(tenant_id, project_id, id);

CREATE TABLE cbam_quarter_export_pack_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  content jsonb NOT NULL,
  content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, package_id)
    REFERENCES cbam_quarter_packages(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_memberships(tenant_id, user_id),
  UNIQUE (package_id, revision),
  UNIQUE (tenant_id, project_id, id)
);
CREATE INDEX cbam_quarter_export_pack_versions_latest
  ON cbam_quarter_export_pack_versions(tenant_id, project_id, package_id, revision DESC);

CREATE TRIGGER cbam_quarter_export_pack_versions_immutable
  BEFORE UPDATE OR DELETE ON cbam_quarter_export_pack_versions
  FOR EACH ROW EXECUTE FUNCTION reject_evidence_derivative_mutation();
