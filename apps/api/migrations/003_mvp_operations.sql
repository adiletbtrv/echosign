BEGIN;

CREATE INDEX counter_session_analytics_idx ON echosign.counter_session (tenant_id, created_at);

CREATE TABLE echosign.inference_measurement (
  tenant_id uuid NOT NULL,
  sector text NOT NULL CHECK (sector IN ('public_service', 'healthcare', 'banking')),
  completed_at timestamptz NOT NULL,
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  windows integer NOT NULL CHECK (windows > 0),
  uncertain_windows integer NOT NULL CHECK (uncertain_windows BETWEEN 0 AND windows),
  PRIMARY KEY (tenant_id, completed_at, sector, latency_ms)
);

CREATE TABLE echosign.uncertain_gesture (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  sector text NOT NULL CHECK (sector IN ('public_service', 'healthcare', 'banking')),
  locale text NOT NULL CHECK (locale IN ('ru', 'ky')),
  reason text NOT NULL CHECK (reason IN ('low_confidence', 'out_of_scope')),
  confidence double precision NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  model_version varchar(64) NOT NULL,
  created_at timestamptz NOT NULL,
  resolution text CHECK (resolution IN ('capture_example', 'out_of_scope', 'duplicate_signal')),
  version integer NOT NULL DEFAULT 1 CHECK (version IN (1, 2)),
  CHECK ((version = 1) = (resolution IS NULL))
);
CREATE INDEX uncertain_gesture_list_idx ON echosign.uncertain_gesture (tenant_id, created_at DESC, id DESC);
CREATE INDEX uncertain_gesture_expiry_idx ON echosign.uncertain_gesture (created_at);

CREATE TABLE echosign.contribution (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  owner_kind text NOT NULL CHECK (owner_kind IN ('staff', 'mobile')),
  owner_id uuid NOT NULL,
  sector text NOT NULL CHECK (sector IN ('public_service', 'healthcare', 'banking')),
  phrase_id varchar(64) NOT NULL,
  withdrawal_digest text NOT NULL,
  sample jsonb,
  removed_at timestamptz,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  review_reason text CHECK (review_reason IN ('valid_sample', 'wrong_gesture', 'low_quality', 'duplicate_sample')),
  version integer NOT NULL DEFAULT 1 CHECK (version IN (1, 2)),
  CHECK ((version = 1) = (review_reason IS NULL)),
  CHECK ((removed_at IS NULL) = (sample IS NOT NULL))
);
CREATE INDEX contribution_list_idx ON echosign.contribution (tenant_id, created_at DESC, id DESC);
CREATE INDEX contribution_owner_list_idx ON echosign.contribution (tenant_id, owner_id, created_at DESC, id DESC);
CREATE INDEX contribution_expiry_idx ON echosign.contribution (expires_at);

CREATE TABLE echosign.contribution_sample_audit (
  contribution_id uuid NOT NULL REFERENCES echosign.contribution (id) ON DELETE CASCADE,
  reviewer_id uuid NOT NULL REFERENCES echosign.staff (id),
  accessed_at timestamptz NOT NULL
);
CREATE INDEX contribution_sample_audit_idx ON echosign.contribution_sample_audit (contribution_id);

CREATE TABLE echosign.session_message (
  session_id uuid NOT NULL REFERENCES echosign.counter_session (id) ON DELETE CASCADE,
  id uuid NOT NULL,
  ordinal bigint GENERATED ALWAYS AS IDENTITY,
  source text NOT NULL CHECK (source IN ('sign', 'typed', 'stt', 'quick_phrase')),
  operator_locale text NOT NULL CHECK (operator_locale IN ('ru', 'ky')),
  mobile_locale text NOT NULL CHECK (mobile_locale IN ('ru', 'ky')),
  operator_text varchar(1000) NOT NULL,
  mobile_text varchar(1000) NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, id)
);
CREATE INDEX session_message_order_idx ON echosign.session_message (session_id, ordinal);
CREATE INDEX session_message_expiry_idx ON echosign.session_message (created_at);

COMMIT;
