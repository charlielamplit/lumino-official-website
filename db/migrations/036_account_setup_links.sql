-- One-time links to set a password: an invitation to a new member, a reset for a member
-- who forgot theirs, or the first login of a new enterprise's administrator. Only the
-- hash of the token is kept; a link works once, within 72 hours, and a newer link for
-- the same person and enterprise replaces older ones.
CREATE TABLE account_setup_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash char(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL CHECK (purpose IN ('INVITE', 'RESET', 'ONBOARD')),
  created_by uuid REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  replaced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_account_setup_links_user ON account_setup_links(tenant_id, user_id, created_at DESC);
