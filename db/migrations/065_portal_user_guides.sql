-- #322: which in-page guides a person has closed, per enterprise. Kept on the server so
-- the same person on another device does not see them again. Closing a guide is a
-- preference, not business data, so it is not audited and a sealed year does not block it.
CREATE TABLE portal_user_guides (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  guide_key text NOT NULL CHECK (guide_key ~ '^[a-z][a-z0-9:-]{1,47}$'),
  dismissed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, guide_key)
);
