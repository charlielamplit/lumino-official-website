-- A service uses one exact fact version. Bindings never drift to a newer version,
-- and a snapshot freezes the inputs and scope a later calculation will run on.
CREATE UNIQUE INDEX IF NOT EXISTS idx_activity_fact_versions_tenant_fact ON activity_fact_versions(tenant_id, fact_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_annual_projects_tenant ON portal_annual_projects(tenant_id, id);

CREATE TABLE service_asset_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  service_id text NOT NULL CHECK (service_id IN ('CBAM')),
  project_id uuid NOT NULL,
  fact_id uuid NOT NULL,
  fact_version_id uuid NOT NULL,
  usage_purpose text NOT NULL CHECK (usage_purpose IN ('FUEL_CONSUMPTION')),
  replaces_binding_id uuid REFERENCES service_asset_bindings(id),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'WITHDRAWN')),
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_by uuid,
  withdrawn_at timestamptz,
  CHECK ((status = 'WITHDRAWN') = (withdrawn_by IS NOT NULL AND withdrawn_at IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES portal_annual_projects(tenant_id, id),
  FOREIGN KEY (tenant_id, fact_id, fact_version_id) REFERENCES activity_fact_versions(tenant_id, fact_id, id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES tenant_memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, withdrawn_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE UNIQUE INDEX idx_service_binding_active ON service_asset_bindings(service_id, project_id, fact_id) WHERE status = 'ACTIVE';
CREATE INDEX idx_service_binding_fact ON service_asset_bindings(tenant_id, fact_id);

CREATE FUNCTION guard_service_binding_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'ACTIVE' AND NEW.status = 'WITHDRAWN'
    AND to_jsonb(NEW) - ARRAY['status', 'withdrawn_by', 'withdrawn_at'] = to_jsonb(OLD) - ARRAY['status', 'withdrawn_by', 'withdrawn_at'] THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'service bindings may only be withdrawn';
END;
$$;
CREATE TRIGGER service_asset_bindings_guard BEFORE UPDATE OR DELETE ON service_asset_bindings
  FOR EACH ROW EXECUTE FUNCTION guard_service_binding_mutation();

-- content is the exact text that was hashed; jsonb would reorder it.
CREATE TABLE service_input_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  service_id text NOT NULL CHECK (service_id IN ('CBAM')),
  project_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  content text NOT NULL,
  content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_id, project_id, revision),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES portal_annual_projects(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE TABLE service_input_snapshot_items (
  snapshot_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  fact_id uuid NOT NULL,
  fact_version_id uuid NOT NULL,
  PRIMARY KEY (snapshot_id, binding_id),
  FOREIGN KEY (tenant_id, snapshot_id) REFERENCES service_input_snapshots(tenant_id, id),
  FOREIGN KEY (tenant_id, binding_id) REFERENCES service_asset_bindings(tenant_id, id),
  FOREIGN KEY (tenant_id, fact_id, fact_version_id) REFERENCES activity_fact_versions(tenant_id, fact_id, id)
);
CREATE FUNCTION reject_service_snapshot_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'service input snapshots are immutable';
END;
$$;
CREATE TRIGGER service_input_snapshots_immutable BEFORE UPDATE OR DELETE ON service_input_snapshots
  FOR EACH ROW EXECUTE FUNCTION reject_service_snapshot_mutation();
CREATE TRIGGER service_input_snapshot_items_immutable BEFORE UPDATE OR DELETE ON service_input_snapshot_items
  FOR EACH ROW EXECUTE FUNCTION reject_service_snapshot_mutation();
