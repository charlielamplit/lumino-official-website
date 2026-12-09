-- A customer's named decision that the reviewed annual intensity represents
-- one shipment's identified production batch. Every source version is pinned.
CREATE TABLE cbam_shipment_emission_applicability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  reporting_period_id uuid NOT NULL,
  source_project_id uuid NOT NULL,
  source_product_record_id uuid NOT NULL,
  source_facility_record_id uuid NOT NULL,
  source_snapshot_id uuid NOT NULL,
  source_estimate_id uuid NOT NULL,
  source_estimate_sha256 char(64) NOT NULL CHECK (source_estimate_sha256 ~ '^[0-9a-f]{64}$'),
  source_review_id uuid NOT NULL,
  source_see numeric(20,6) NOT NULL CHECK (source_see >= 0),
  quantity_t numeric(15,3) NOT NULL CHECK (quantity_t > 0),
  embedded_tco2e numeric(24,6) GENERATED ALWAYS AS (round(source_see * quantity_t, 6)) STORED,
  applicability_note text NOT NULL CHECK (char_length(applicability_note) BETWEEN 20 AND 1000),
  revision integer NOT NULL CHECK (revision > 0),
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, shipment_id) REFERENCES cbam_export_shipments(tenant_id, project_id, id),
  FOREIGN KEY (reporting_period_id) REFERENCES cbam_shipment_reporting_periods(id),
  FOREIGN KEY (tenant_id, source_project_id) REFERENCES portal_annual_projects(tenant_id, id),
  FOREIGN KEY (tenant_id, source_project_id, source_product_record_id) REFERENCES portal_project_records(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, source_project_id, source_facility_record_id) REFERENCES portal_project_records(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, source_snapshot_id) REFERENCES service_input_snapshots(tenant_id, id),
  FOREIGN KEY (source_estimate_id) REFERENCES cbam_estimates(id),
  FOREIGN KEY (source_review_id) REFERENCES cbam_reviews(id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES tenant_memberships(tenant_id, user_id),
  UNIQUE (shipment_id, revision)
);
CREATE INDEX cbam_shipment_emission_applicability_latest
  ON cbam_shipment_emission_applicability(tenant_id, project_id, shipment_id, revision DESC);
CREATE TRIGGER cbam_shipment_emission_applicability_immutable
  BEFORE UPDATE OR DELETE ON cbam_shipment_emission_applicability
  FOR EACH ROW EXECUTE FUNCTION reject_evidence_derivative_mutation();
