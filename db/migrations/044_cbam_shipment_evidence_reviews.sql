-- A named customer compares a declared shipment with one clean customs original.
-- Each attempt is retained; the newest attempt is the current human comparison.
CREATE UNIQUE INDEX cbam_shipments_tenant_project_id ON cbam_export_shipments(tenant_id, project_id, id);
CREATE UNIQUE INDEX portal_evidence_tenant_project_id ON portal_evidence(tenant_id, project_id, id);

CREATE TABLE cbam_shipment_evidence_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  evidence_sha256 char(64) NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  source_locator text NOT NULL CHECK (char_length(source_locator) BETWEEN 2 AND 120),
  observed_ref text NOT NULL CHECK (char_length(observed_ref) BETWEEN 2 AND 200),
  observed_cn_code text NOT NULL CHECK (observed_cn_code ~ '^[0-9]{8}([0-9]{2})?$'),
  observed_quantity numeric(18,3) NOT NULL CHECK (observed_quantity > 0),
  observed_unit text NOT NULL CHECK (observed_unit IN ('T', 'KG')),
  product_cn_code_at_review text NOT NULL,
  matched boolean NOT NULL,
  reviewed_by uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, shipment_id) REFERENCES cbam_export_shipments(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, evidence_id) REFERENCES portal_evidence(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE INDEX cbam_shipment_reviews_latest ON cbam_shipment_evidence_reviews(tenant_id, shipment_id, reviewed_at DESC, id DESC);

-- Historical comparisons are append-only. Corrections create another attempt.
CREATE TRIGGER cbam_shipment_reviews_immutable BEFORE UPDATE OR DELETE ON cbam_shipment_evidence_reviews
  FOR EACH ROW EXECUTE FUNCTION reject_evidence_derivative_mutation();
