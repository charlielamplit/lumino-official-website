-- A signed data-method item may cite an exact original. The link records the
-- source and its purpose; it does not confirm a quantity or a reconciliation.
CREATE TABLE monitoring_data_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  plan_id uuid NOT NULL,
  item_key text NOT NULL CHECK (char_length(item_key) BETWEEN 3 AND 500),
  facility_record_id uuid NOT NULL REFERENCES portal_project_records(id),
  asset_id uuid NOT NULL,
  asset_version_id uuid NOT NULL,
  evidence_sha256 char(64) NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  record_type text NOT NULL CHECK (record_type IN (
    'PURCHASE', 'RECEIPT', 'ISSUE', 'OPENING_STOCK', 'CLOSING_STOCK', 'RETURN', 'SCRAP', 'RECONCILIATION',
    'FINISHED_RECEIPT', 'FINISHED_DISPATCH', 'CUSTOMS_EXPORT', 'FINISHED_STOCK',
    'OUTSOURCE_SEND', 'OUTSOURCE_RETURN', 'OUTSOURCE_LOSS',
    'METER_READING', 'ENERGY_INVOICE', 'SELF_GENERATION', 'GRID_EXPORT')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  source_locator text NOT NULL CHECK (char_length(source_locator) BETWEEN 2 AND 200),
  note text CHECK (char_length(note) <= 500),
  registered_by uuid NOT NULL REFERENCES users(id),
  registered_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  UNIQUE (plan_id, item_key, asset_version_id, record_type, source_locator),
  UNIQUE (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, plan_id) REFERENCES monitoring_plans(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, asset_id, asset_version_id) REFERENCES enterprise_asset_versions(tenant_id, asset_id, id),
  FOREIGN KEY (tenant_id, registered_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE INDEX idx_monitoring_data_evidence_item ON monitoring_data_evidence(tenant_id, project_id, plan_id, item_key);
CREATE TRIGGER monitoring_data_evidence_immutable BEFORE UPDATE OR DELETE ON monitoring_data_evidence
  FOR EACH ROW EXECUTE FUNCTION reject_monitoring_control_evidence_mutation();
CREATE TRIGGER annual_project_write_guard BEFORE INSERT OR UPDATE OR DELETE ON monitoring_data_evidence
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();

CREATE TABLE monitoring_data_evidence_voids (
  link_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500),
  voided_by uuid NOT NULL REFERENCES users(id),
  voided_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, link_id) REFERENCES monitoring_data_evidence(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE TRIGGER monitoring_data_evidence_voids_immutable BEFORE UPDATE OR DELETE ON monitoring_data_evidence_voids
  FOR EACH ROW EXECUTE FUNCTION reject_monitoring_control_evidence_mutation();
CREATE TRIGGER annual_project_write_guard BEFORE INSERT OR UPDATE OR DELETE ON monitoring_data_evidence_voids
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
