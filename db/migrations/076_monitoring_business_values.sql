-- A value is a reviewed business movement, never an emissions input by itself.
-- Corrections append a new immutable revision against the same exact source link.
ALTER TABLE monitoring_data_evidence DROP CONSTRAINT monitoring_data_evidence_record_type_check;
ALTER TABLE monitoring_data_evidence ADD CONSTRAINT monitoring_data_evidence_record_type_check CHECK (record_type IN (
  'PURCHASE', 'RECEIPT', 'ISSUE', 'OPENING_STOCK', 'CLOSING_STOCK', 'RETURN', 'SCRAP', 'RECONCILIATION',
  'FINISHED_RECEIPT', 'FINISHED_DISPATCH', 'CUSTOMS_EXPORT', 'FINISHED_STOCK',
  'FINISHED_OPENING_STOCK', 'FINISHED_CLOSING_STOCK',
  'OUTSOURCE_SEND', 'OUTSOURCE_RETURN', 'OUTSOURCE_LOSS',
  'METER_READING', 'ENERGY_INVOICE', 'SELF_GENERATION', 'GRID_EXPORT'));

CREATE TABLE monitoring_business_values (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  link_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  subject_key text NOT NULL CHECK (char_length(subject_key) BETWEEN 2 AND 500),
  batch_ref text NOT NULL CHECK (char_length(batch_ref) BETWEEN 2 AND 120),
  occurred_on date NOT NULL,
  quantity_t numeric(20,6) NOT NULL CHECK (quantity_t >= 0),
  correction_reason text,
  confirmed_by uuid NOT NULL REFERENCES users(id),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (link_id, revision),
  UNIQUE (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, link_id) REFERENCES monitoring_data_evidence(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES tenant_memberships(tenant_id, user_id),
  CHECK ((revision = 1 AND correction_reason IS NULL) OR (revision > 1 AND char_length(correction_reason) BETWEEN 10 AND 500))
);
CREATE INDEX idx_monitoring_business_values_link ON monitoring_business_values(link_id, revision DESC);
CREATE TRIGGER monitoring_business_values_immutable BEFORE UPDATE OR DELETE ON monitoring_business_values
  FOR EACH ROW EXECUTE FUNCTION reject_monitoring_control_evidence_mutation();
CREATE TRIGGER annual_project_write_guard BEFORE INSERT OR UPDATE OR DELETE ON monitoring_business_values
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
