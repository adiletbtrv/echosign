BEGIN;

DO $roles$
DECLARE
  api_role constant text := 'echosign_api';
  client_role text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = api_role) THEN
    CREATE ROLE echosign_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (
    SELECT FROM pg_roles WHERE rolname = api_role
      AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = api_role
  ) THEN
    RAISE EXCEPTION 'Existing echosign_api role must be an unprivileged login without role memberships';
  END IF;

  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = client_role) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA echosign FROM %I', client_role);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA echosign FROM %I', client_role);
    END IF;
  END LOOP;
END;
$roles$;

REVOKE ALL ON SCHEMA echosign FROM PUBLIC, echosign_api;
REVOKE ALL ON ALL TABLES IN SCHEMA echosign FROM PUBLIC, echosign_api;
GRANT USAGE ON SCHEMA echosign TO echosign_api;
GRANT SELECT ON echosign.staff TO echosign_api;
GRANT SELECT, INSERT ON echosign.staff_access TO echosign_api;
GRANT SELECT, INSERT, UPDATE ON echosign.staff_login, echosign.staff_refresh,
  echosign.counter_session, echosign.idempotency TO echosign_api;
GRANT SELECT, INSERT, DELETE, UPDATE (digest) ON echosign.stream_ticket TO echosign_api;
GRANT SELECT, INSERT, UPDATE (windows, uncertain_windows) ON echosign.inference_measurement TO echosign_api;
GRANT SELECT, INSERT, DELETE, UPDATE (resolution, version) ON echosign.uncertain_gesture TO echosign_api;
GRANT SELECT, INSERT, DELETE, UPDATE (review_reason, version, removed_at, sample) ON echosign.contribution TO echosign_api;
GRANT SELECT, INSERT ON echosign.contribution_sample_audit TO echosign_api;
GRANT SELECT, INSERT, DELETE ON echosign.session_message TO echosign_api;

COMMIT;
