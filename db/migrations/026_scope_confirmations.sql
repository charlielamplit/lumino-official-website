-- A named editor confirms the year's scope: products, facilities, production links,
-- precursors and outsourcing answers, frozen as a hashed copy. Any later change makes
-- the confirmation outdated; it is never edited, only followed by a new revision.
CREATE TABLE scope_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  revision integer NOT NULL CHECK (revision > 0),
  content jsonb NOT NULL,
  content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  note text CHECK (char_length(note) <= 500),
  confirmed_by uuid NOT NULL REFERENCES users(id),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, revision)
);
CREATE INDEX idx_scope_confirmations_project ON scope_confirmations(tenant_id, project_id, revision DESC);
