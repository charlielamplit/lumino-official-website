-- A lead opened as a customer: which enterprise it became, and when. The enterprise's
-- first project can then start from what the lead said (the trial's CN code).
ALTER TABLE leads ADD COLUMN converted_tenant_id uuid REFERENCES tenants(id);
ALTER TABLE leads ADD COLUMN converted_at timestamptz;
CREATE UNIQUE INDEX idx_leads_converted_tenant ON leads(converted_tenant_id) WHERE converted_tenant_id IS NOT NULL;
