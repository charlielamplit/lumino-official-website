-- Products and facilities get a tenant-level identity that outlives one annual
-- project. A project pins one immutable version; names and CN codes never merge masters.
CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_project_records_tenant_project ON portal_project_records(tenant_id, project_id, id);

CREATE TABLE enterprise_masters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('product', 'facility')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_memberships(tenant_id, user_id)
);

CREATE TABLE enterprise_master_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  master_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  parent_version_id uuid REFERENCES enterprise_master_versions(id),
  payload jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (master_id, revision),
  UNIQUE (tenant_id, master_id, id),
  FOREIGN KEY (tenant_id, master_id) REFERENCES enterprise_masters(tenant_id, id)
);
CREATE FUNCTION reject_enterprise_master_version_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'enterprise master versions are immutable';
END;
$$;
CREATE TRIGGER enterprise_master_versions_immutable
  BEFORE UPDATE OR DELETE ON enterprise_master_versions
  FOR EACH ROW EXECUTE FUNCTION reject_enterprise_master_version_mutation();

CREATE TABLE project_master_links (
  record_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  master_id uuid NOT NULL,
  version_id uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, master_id),
  FOREIGN KEY (tenant_id, project_id, record_id) REFERENCES portal_project_records(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, master_id, version_id) REFERENCES enterprise_master_versions(tenant_id, master_id, id)
);
CREATE INDEX idx_project_master_links_master ON project_master_links(tenant_id, master_id);

-- Every existing record becomes its own master. Same-named records in different
-- years stay separate until a person says otherwise.
INSERT INTO enterprise_masters (id, tenant_id, kind, created_by, created_at)
SELECT r.id, r.tenant_id, r.kind, r.created_by, r.created_at
FROM portal_project_records r JOIN tenants t ON t.id = r.tenant_id AND NOT t.is_demo
WHERE r.kind IN ('product', 'facility');
INSERT INTO enterprise_master_versions (tenant_id, master_id, revision, payload, created_by, created_at)
SELECT r.tenant_id, r.id, 1, r.payload, r.created_by, r.created_at
FROM portal_project_records r JOIN enterprise_masters m ON m.id = r.id;
INSERT INTO project_master_links (record_id, tenant_id, project_id, master_id, version_id)
SELECT r.id, r.tenant_id, r.project_id, v.master_id, v.id
FROM portal_project_records r JOIN enterprise_master_versions v ON v.master_id = r.id;

ALTER TABLE activity_facts ADD COLUMN facility_master_id uuid;
ALTER TABLE activity_facts ADD CONSTRAINT activity_facts_facility_master
  FOREIGN KEY (tenant_id, facility_master_id) REFERENCES enterprise_masters(tenant_id, id);
UPDATE activity_facts f SET facility_master_id = l.master_id FROM project_master_links l WHERE l.record_id = f.facility_record_id;
CREATE INDEX idx_activity_facts_master ON activity_facts(tenant_id, facility_master_id, data_item_code);
-- Versions confirmed before this migration are immutable and stay NULL.
ALTER TABLE activity_fact_versions ADD COLUMN facility_master_version_id uuid REFERENCES enterprise_master_versions(id);
