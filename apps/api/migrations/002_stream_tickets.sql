BEGIN;

CREATE TABLE echosign.stream_ticket (
  digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
  bearer_digest text NOT NULL CHECK (bearer_digest ~ '^[a-f0-9]{64}$'),
  session_id uuid NOT NULL REFERENCES echosign.counter_session (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX stream_ticket_session_idx ON echosign.stream_ticket (session_id);
CREATE INDEX stream_ticket_expiry_idx ON echosign.stream_ticket (expires_at);

REVOKE ALL ON echosign.stream_ticket FROM PUBLIC;
COMMIT;
