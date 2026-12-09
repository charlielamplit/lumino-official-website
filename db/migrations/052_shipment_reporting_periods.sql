-- A named assertion about the actual production date, anchored to a scanned
-- production record and the facility attribution current at the decision.
CREATE TABLE cbam_shipment_reporting_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  production_assignment_id uuid NOT NULL,
  production_on date NOT NULL CHECK (production_on >= DATE '2026-01-01'),
  source_evidence_id uuid NOT NULL,
  source_sha256 char(64) NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  source_locator text NOT NULL CHECK (char_length(source_locator) BETWEEN 2 AND 120),
  source_quote text NOT NULL CHECK (char_length(source_quote) BETWEEN 4 AND 500),
  batch_ref text NOT NULL CHECK (char_length(batch_ref) BETWEEN 2 AND 120),
  traceability_note text NOT NULL CHECK (char_length(traceability_note) BETWEEN 10 AND 500),
  product_cn_code text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  decided_by uuid NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, shipment_id) REFERENCES cbam_export_shipments(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, production_assignment_id) REFERENCES cbam_shipment_production_assignments(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, source_evidence_id) REFERENCES portal_evidence(tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES tenant_memberships(tenant_id, user_id),
  UNIQUE (shipment_id, revision)
);
CREATE INDEX cbam_shipment_reporting_periods_latest
  ON cbam_shipment_reporting_periods(tenant_id, project_id, shipment_id, revision DESC);
CREATE TRIGGER cbam_shipment_reporting_periods_immutable
  BEFORE UPDATE OR DELETE ON cbam_shipment_reporting_periods
  FOR EACH ROW EXECUTE FUNCTION reject_evidence_derivative_mutation();
