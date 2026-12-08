-- Customer-owned destinations and quarterly delivery slots.
-- shortcut: a slot is only a plan; immutable calculated packages and receipts need separate records before delivery.
CREATE TABLE cbam_importers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id) REFERENCES portal_annual_projects(tenant_id, id),
  UNIQUE (tenant_id, project_id, id)
);
CREATE UNIQUE INDEX cbam_importers_name_unique ON cbam_importers(project_id, lower(name));

CREATE TABLE cbam_quarter_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  importer_id uuid NOT NULL,
  quarter integer NOT NULL CHECK (quarter BETWEEN 1 AND 4),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, importer_id) REFERENCES cbam_importers(tenant_id, project_id, id),
  UNIQUE (project_id, importer_id, quarter)
);
CREATE INDEX cbam_quarter_packages_tenant_project ON cbam_quarter_packages(tenant_id, project_id, quarter);
