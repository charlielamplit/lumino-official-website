-- A delivered in-app reminder belongs to one real user and one deadline version.
-- The worker may run more than once without creating duplicate notifications.
CREATE TABLE portal_deadline_notifications (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES portal_annual_projects(id),
  target_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('material', 'quarter_pack')),
  due_date date NOT NULL,
  stage text NOT NULL CHECK (stage ~ '^(SOON|DUE|OVERDUE_[0-9]+)$'),
  recipient_user_id uuid NOT NULL REFERENCES users(id),
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  UNIQUE (target_id, recipient_user_id, due_date, stage)
);
CREATE INDEX portal_deadline_notifications_recipient ON portal_deadline_notifications
  (tenant_id, recipient_user_id, created_at DESC) WHERE read_at IS NULL;
-- A sealed year takes no new reminders (the worker skips it); the guard keeps it that way.
CREATE TRIGGER annual_project_write_guard BEFORE INSERT OR UPDATE OR DELETE ON portal_deadline_notifications
  FOR EACH ROW EXECUTE FUNCTION reject_sealed_project_write();
