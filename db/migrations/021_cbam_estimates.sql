-- An internal estimate belongs to one locked snapshot and one data pack. Running it
-- again on the same inputs gives the same row; it is never edited.
CREATE TABLE cbam_estimates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  engine_version text NOT NULL CHECK (engine_version ~ '^[0-9a-z.-]{1,40}$'),
  data_pack text NOT NULL CHECK (char_length(data_pack) BETWEEN 1 AND 200),
  content text NOT NULL,
  content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (snapshot_id, engine_version, content_sha256),
  FOREIGN KEY (tenant_id, snapshot_id) REFERENCES service_input_snapshots(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_memberships(tenant_id, user_id)
);
CREATE FUNCTION reject_cbam_estimate_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'estimates are immutable';
END;
$$;
CREATE TRIGGER cbam_estimates_immutable BEFORE UPDATE OR DELETE ON cbam_estimates
  FOR EACH ROW EXECUTE FUNCTION reject_cbam_estimate_mutation();
