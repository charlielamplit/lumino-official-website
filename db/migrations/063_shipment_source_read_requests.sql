-- Shipment reading runs automatically only for customs originals uploaded after it
-- was introduced (migration 045). An enterprise asks for an older file explicitly;
-- the request is kept so the worker can queue that file and the page can say who asked.
CREATE TABLE shipment_source_read_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  evidence_id uuid NOT NULL REFERENCES portal_evidence(id),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, evidence_id)
);
