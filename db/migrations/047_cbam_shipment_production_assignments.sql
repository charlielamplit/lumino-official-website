-- A shipment's production facility is a named enterprise decision. Keep every revision;
-- never infer a facility from a CN code or silently transfer an emission intensity.
CREATE TABLE cbam_shipment_production_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  facility_record_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, shipment_id) REFERENCES cbam_export_shipments(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, facility_record_id) REFERENCES portal_project_records(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, assigned_by) REFERENCES tenant_memberships(tenant_id, user_id),
  UNIQUE (shipment_id, revision),
  UNIQUE (tenant_id, project_id, id)
);
CREATE INDEX cbam_shipment_production_assignments_latest
  ON cbam_shipment_production_assignments(tenant_id, project_id, shipment_id, revision DESC);

CREATE TRIGGER cbam_shipment_production_assignments_immutable
  BEFORE UPDATE OR DELETE ON cbam_shipment_production_assignments
  FOR EACH ROW EXECUTE FUNCTION reject_evidence_derivative_mutation();
