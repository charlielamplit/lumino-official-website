-- Explanations and expert decisions pin the exact current source-value set.
-- A corrected or voided source leaves the old decision visible as history.
CREATE TABLE monitoring_business_balance_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  plan_id uuid NOT NULL,
  balance_key char(64) NOT NULL CHECK (balance_key ~ '^[0-9a-f]{64}$'),
  source_sha256 char(64) NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  stage text NOT NULL CHECK (stage IN ('CUSTOMER_EXPLANATION', 'EXPERT_ACCEPT', 'EXPERT_RETURN')),
  note text NOT NULL CHECK (char_length(note) BETWEEN 10 AND 1000),
  explanation_id uuid REFERENCES monitoring_business_balance_decisions(id),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id, plan_id) REFERENCES monitoring_plans(tenant_id, project_id, id),
  CHECK ((stage = 'CUSTOMER_EXPLANATION' AND explanation_id IS NULL)
    OR (stage <> 'CUSTOMER_EXPLANATION' AND explanation_id IS NOT NULL)),
  UNIQUE (explanation_id)
);
CREATE INDEX idx_monitoring_business_balance_decisions ON monitoring_business_balance_decisions
  (tenant_id, project_id, plan_id, balance_key, source_sha256, created_at DESC);
CREATE TRIGGER monitoring_business_balance_decisions_immutable BEFORE UPDATE OR DELETE ON monitoring_business_balance_decisions
  FOR EACH ROW EXECUTE FUNCTION reject_monitoring_control_evidence_mutation();
CREATE TRIGGER annual_project_write_guard BEFORE INSERT OR UPDATE OR DELETE ON monitoring_business_balance_decisions
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
