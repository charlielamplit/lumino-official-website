-- Project-specific explanations of why a product is in or out of the EU export scope.
-- Product masters are reusable; these statements are not carried into another year.
CREATE TABLE cbam_product_scope_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  product_record_id uuid,
  excluded_name text,
  excluded_cn_code text,
  decision text NOT NULL CHECK (decision IN ('INCLUDED', 'EXCLUDED')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 500),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_by uuid,
  voided_at timestamptz,
  void_reason text CHECK (char_length(void_reason) BETWEEN 2 AND 500),
  FOREIGN KEY (tenant_id, project_id) REFERENCES portal_annual_projects(tenant_id, id),
  FOREIGN KEY (tenant_id, project_id, product_record_id) REFERENCES portal_project_records(tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES tenant_memberships(tenant_id, user_id),
  CHECK ((decision = 'INCLUDED' AND product_record_id IS NOT NULL AND excluded_name IS NULL AND excluded_cn_code IS NULL)
      OR (decision = 'EXCLUDED' AND product_record_id IS NULL AND excluded_name IS NOT NULL AND excluded_cn_code IS NOT NULL
          AND char_length(excluded_name) BETWEEN 2 AND 120 AND excluded_cn_code ~ '^[0-9]{8}([0-9]{2})?$')),
  CHECK ((voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL) OR
         (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL))
);
CREATE UNIQUE INDEX cbam_scope_included_current ON cbam_product_scope_statements(project_id, product_record_id)
  WHERE decision = 'INCLUDED' AND voided_at IS NULL;
CREATE UNIQUE INDEX cbam_scope_excluded_current ON cbam_product_scope_statements(project_id, lower(excluded_name), excluded_cn_code)
  WHERE decision = 'EXCLUDED' AND voided_at IS NULL;
CREATE INDEX cbam_scope_statements_project ON cbam_product_scope_statements(tenant_id, project_id, decision)
  WHERE voided_at IS NULL;
