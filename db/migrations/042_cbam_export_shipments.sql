-- Enterprise-declared EU export ledger. A row is not a verified customs fact.
-- A correction voids the old row and creates another, preserving the audit trail.
CREATE TABLE cbam_export_shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  product_record_id uuid NOT NULL,
  importer_id uuid NOT NULL,
  shipped_on date NOT NULL,
  quantity_t numeric(18,3) NOT NULL CHECK (quantity_t > 0),
  source_ref text NOT NULL CHECK (char_length(source_ref) BETWEEN 2 AND 200),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_by uuid,
  voided_at timestamptz,
  void_reason text CHECK (char_length(void_reason) BETWEEN 2 AND 500),
  FOREIGN KEY (tenant_id, project_id, product_record_id) REFERENCES portal_project_records(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, importer_id) REFERENCES cbam_importers(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES tenant_memberships(tenant_id, user_id),
  CHECK ((voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL) OR
         (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL))
);
CREATE UNIQUE INDEX cbam_export_shipments_active_ref ON cbam_export_shipments(project_id, product_record_id, importer_id, shipped_on, lower(source_ref)) WHERE voided_at IS NULL;
CREATE INDEX cbam_export_shipments_project_date ON cbam_export_shipments(tenant_id, project_id, shipped_on) WHERE voided_at IS NULL;
