-- 08: the approved deliverable sent to an importer, recorded by the coordinator: to whom
-- and on which day. One approved version may go to several importers.
CREATE TABLE deliverable_dispatches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  approval_id uuid NOT NULL REFERENCES deliverable_approvals(id),
  importer text NOT NULL CHECK (char_length(importer) BETWEEN 2 AND 200),
  sent_on date NOT NULL,
  note text CHECK (char_length(note) <= 500),
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorder_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_deliverable_dispatches_project ON deliverable_dispatches(tenant_id, project_id, created_at DESC);
