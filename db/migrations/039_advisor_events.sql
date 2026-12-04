-- Public advisor usage, kept so operations can see what it brings in. Counts only: no
-- question text, no answer text, no address or identity of the visitor.
CREATE TABLE advisor_events (
  id bigserial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('request', 'client', 'cta')),
  topic_id text CHECK (topic_id ~ '^[a-z0-9_-]{1,40}$'),
  answer_mode text CHECK (char_length(answer_mode) <= 40),
  handoff text CHECK (char_length(handoff) <= 40),
  cta_type text CHECK (char_length(cta_type) <= 40),
  ok boolean NOT NULL DEFAULT true,
  model_failed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_advisor_events_created ON advisor_events(created_at DESC);
