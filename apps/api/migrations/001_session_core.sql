BEGIN;

CREATE SCHEMA echosign;
REVOKE ALL ON SCHEMA echosign FROM PUBLIC;

CREATE TABLE echosign.staff (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('operator', 'reviewer')),
  disabled boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, id)
);

CREATE TABLE echosign.staff_login (
  id uuid PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES echosign.staff (id),
  expires_at timestamptz NOT NULL,
  revoked boolean NOT NULL DEFAULT false
);
CREATE INDEX staff_login_staff_idx ON echosign.staff_login (staff_id);

CREATE TABLE echosign.staff_access (
  digest text PRIMARY KEY,
  login_id uuid NOT NULL REFERENCES echosign.staff_login (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX staff_access_login_idx ON echosign.staff_access (login_id);

CREATE TABLE echosign.staff_refresh (
  digest text PRIMARY KEY,
  login_id uuid NOT NULL REFERENCES echosign.staff_login (id) ON DELETE CASCADE,
  consumed boolean NOT NULL DEFAULT false
);
CREATE INDEX staff_refresh_login_idx ON echosign.staff_refresh (login_id);

CREATE TABLE echosign.counter_session (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  operator_id uuid NOT NULL,
  sector text NOT NULL CHECK (sector IN ('public_service', 'healthcare', 'banking')),
  operator_locale text NOT NULL CHECK (operator_locale IN ('ru', 'ky')),
  mobile_locale text CHECK (mobile_locale IN ('ru', 'ky')),
  operator_history boolean NOT NULL,
  mobile_history boolean NOT NULL DEFAULT false,
  mobile_digest text UNIQUE,
  qr_digest text UNIQUE,
  qr_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  closed_at timestamptz,
  FOREIGN KEY (tenant_id, operator_id) REFERENCES echosign.staff (tenant_id, id),
  CHECK ((mobile_locale IS NULL) = (mobile_digest IS NULL)),
  CHECK (NOT mobile_history OR mobile_locale IS NOT NULL),
  CHECK (qr_digest IS NULL OR (closed_at IS NULL AND mobile_digest IS NULL)),
  CHECK (qr_expires_at <= expires_at)
);
CREATE INDEX counter_session_operator_idx ON echosign.counter_session (tenant_id, operator_id);

CREATE TABLE echosign.idempotency (
  scope text PRIMARY KEY,
  fingerprint text NOT NULL,
  response bytea NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX idempotency_expiry_idx ON echosign.idempotency (expires_at);

REVOKE ALL ON ALL TABLES IN SCHEMA echosign FROM PUBLIC;
COMMIT;
