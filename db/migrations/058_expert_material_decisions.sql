-- Expert questions and default-value judgements are append-only, with named actors.
CREATE TABLE expert_material_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  material_request_id uuid NOT NULL REFERENCES portal_project_records(id),
  question text NOT NULL CHECK (char_length(question) BETWEEN 2 AND 2000),
  opened_by uuid NOT NULL REFERENCES users(id),
  opened_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_expert_material_questions_project ON expert_material_questions(project_id, created_at DESC);

CREATE TABLE expert_material_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  question_id uuid NOT NULL REFERENCES expert_material_questions(id),
  kind text NOT NULL CHECK (kind IN ('ANSWER', 'CLOSED')),
  text text NOT NULL CHECK (char_length(text) BETWEEN 2 AND 2000),
  evidence_id uuid REFERENCES portal_evidence(id),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  actor_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'ANSWER' OR evidence_id IS NULL)
);
CREATE INDEX idx_expert_material_events_question ON expert_material_events(question_id, created_at);

CREATE TABLE cbam_default_path_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  snapshot_id uuid NOT NULL REFERENCES service_input_snapshots(id),
  estimate_sha256 char(64) NOT NULL CHECK (estimate_sha256 ~ '^[0-9a-f]{64}$'),
  product_record_id uuid NOT NULL REFERENCES portal_project_records(id),
  facility_record_id uuid NOT NULL REFERENCES portal_project_records(id),
  precursor_index integer NOT NULL CHECK (precursor_index >= 0),
  product_name text NOT NULL,
  precursor_cn_code text NOT NULL,
  precursor_supplier text NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 2000),
  proposed_by uuid NOT NULL REFERENCES users(id),
  proposer_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_cbam_default_paths_project ON cbam_default_path_proposals(project_id, snapshot_id, estimate_sha256, created_at DESC);

CREATE TABLE cbam_default_path_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  proposal_id uuid NOT NULL UNIQUE REFERENCES cbam_default_path_proposals(id),
  decision text NOT NULL CHECK (decision IN ('APPROVED', 'RETURNED')),
  note text CHECK (char_length(note) <= 2000),
  reviewer_user_id uuid NOT NULL REFERENCES users(id),
  reviewer_name text NOT NULL,
  same_person_reason text CHECK (char_length(same_person_reason) BETWEEN 2 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (decision = 'APPROVED' OR char_length(coalesce(note, '')) >= 2)
);

CREATE FUNCTION reject_expert_decision_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'expert questions and decisions are immutable';
END;
$$;
CREATE TRIGGER expert_material_questions_immutable BEFORE UPDATE OR DELETE ON expert_material_questions FOR EACH ROW EXECUTE FUNCTION reject_expert_decision_mutation();
CREATE TRIGGER expert_material_events_immutable BEFORE UPDATE OR DELETE ON expert_material_events FOR EACH ROW EXECUTE FUNCTION reject_expert_decision_mutation();
CREATE TRIGGER cbam_default_path_proposals_immutable BEFORE UPDATE OR DELETE ON cbam_default_path_proposals FOR EACH ROW EXECUTE FUNCTION reject_expert_decision_mutation();
CREATE TRIGGER cbam_default_path_reviews_immutable BEFORE UPDATE OR DELETE ON cbam_default_path_reviews FOR EACH ROW EXECUTE FUNCTION reject_expert_decision_mutation();
