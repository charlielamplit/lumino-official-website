-- Upload order is not a document revision. A replacement is explicit and
-- remains a separate immutable evidence object.
ALTER TABLE portal_evidence ADD COLUMN IF NOT EXISTS declared_document_type text NOT NULL DEFAULT 'UNCLASSIFIED'
  CHECK (declared_document_type IN ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'OTHER'));
ALTER TABLE portal_evidence ADD COLUMN IF NOT EXISTS supersedes_evidence_id uuid REFERENCES portal_evidence(id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_evidence_tenant_id ON portal_evidence(tenant_id, id);
ALTER TABLE portal_evidence ADD CONSTRAINT portal_evidence_supersedes_same_tenant
  FOREIGN KEY (tenant_id, supersedes_evidence_id) REFERENCES portal_evidence(tenant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_evidence_one_active_replacement
  ON portal_evidence(supersedes_evidence_id)
  WHERE supersedes_evidence_id IS NOT NULL AND status IN ('PENDING', 'STORED');

-- The collection purpose is a controlled classification hint, never proof of
-- the uploaded document's actual contents.
CREATE TABLE IF NOT EXISTS enterprise_asset_taxonomy (
  class_code text PRIMARY KEY,
  asset_type text NOT NULL CHECK (asset_type IN ('EVIDENCE')),
  data_domain text NOT NULL,
  data_item_code text NOT NULL UNIQUE,
  label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO enterprise_asset_taxonomy (class_code, asset_type, data_domain, data_item_code, label)
VALUES ('energy.natural_gas.usage', 'EVIDENCE', 'ENERGY', 'NATURAL_GAS_NM3', '天然气用量资料')
ON CONFLICT (class_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS enterprise_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  asset_type text NOT NULL CHECK (asset_type IN ('EVIDENCE')),
  source_evidence_id uuid NOT NULL UNIQUE,
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  material_request_id uuid NOT NULL REFERENCES portal_project_records(id),
  facility_record_id uuid NOT NULL REFERENCES portal_project_records(id),
  requested_period text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, source_evidence_id) REFERENCES portal_evidence(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_enterprise_assets_tenant_created ON enterprise_assets(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_enterprise_assets_facility_period ON enterprise_assets(tenant_id, facility_record_id, requested_period);

CREATE TABLE IF NOT EXISTS enterprise_asset_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  parent_version_id uuid REFERENCES enterprise_asset_versions(id),
  class_code text NOT NULL REFERENCES enterprise_asset_taxonomy(class_code),
  classification_status text NOT NULL CHECK (classification_status IN ('PROPOSED', 'CONFIRMED')),
  classification_source text NOT NULL CHECK (classification_source IN ('MATERIAL_REQUEST')),
  declared_document_type text NOT NULL CHECK (declared_document_type IN ('UNCLASSIFIED', 'ENERGY_INVOICE', 'METER_RECORD', 'USAGE_LEDGER', 'OTHER')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset_id, revision),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES enterprise_assets(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_enterprise_asset_versions_current ON enterprise_asset_versions(asset_id, revision DESC);

CREATE FUNCTION reject_enterprise_asset_version_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'enterprise asset versions are immutable';
END;
$$;
CREATE TRIGGER enterprise_asset_versions_immutable
  BEFORE UPDATE OR DELETE ON enterprise_asset_versions
  FOR EACH ROW EXECUTE FUNCTION reject_enterprise_asset_version_mutation();

-- Backfill only successfully stored real-customer evidence. No model task or
-- confirmation is triggered by migration.
INSERT INTO enterprise_assets (tenant_id, asset_type, source_evidence_id,
  project_id, material_request_id, facility_record_id,
  requested_period, created_by, created_at)
SELECT e.tenant_id, 'EVIDENCE', e.id,
       e.project_id, e.material_request_id, (r.payload->>'facilityId')::uuid,
       r.payload->>'period', e.created_by, coalesce(e.stored_at, e.created_at)
FROM portal_evidence e
JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id AND r.project_id = e.project_id
JOIN tenants tenant ON tenant.id = e.tenant_id AND NOT tenant.is_demo
JOIN enterprise_asset_taxonomy taxonomy ON taxonomy.data_item_code = r.payload->>'dataItemCode'
WHERE e.status = 'STORED' AND r.kind = 'material_request'
  AND r.payload->>'facilityId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND r.payload->>'period' IS NOT NULL
ON CONFLICT (source_evidence_id) DO NOTHING;

INSERT INTO enterprise_asset_versions (tenant_id, asset_id, revision, class_code,
  classification_status, classification_source, declared_document_type, created_by, created_at)
SELECT a.tenant_id, a.id, 1, taxonomy.class_code, 'PROPOSED', 'MATERIAL_REQUEST',
       e.declared_document_type, e.created_by, a.created_at
FROM enterprise_assets a
JOIN portal_evidence e ON e.id = a.source_evidence_id AND e.tenant_id = a.tenant_id
JOIN portal_project_records r ON r.id = a.material_request_id AND r.tenant_id = a.tenant_id
JOIN enterprise_asset_taxonomy taxonomy ON taxonomy.data_item_code = r.payload->>'dataItemCode'
WHERE NOT EXISTS (SELECT 1 FROM enterprise_asset_versions v WHERE v.asset_id = a.id)
ON CONFLICT (asset_id, revision) DO NOTHING;
