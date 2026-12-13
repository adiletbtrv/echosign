-- Only invoked by the disposable local PostgreSQL runner.
\getenv runtime_password ECHOSIGN_LOCAL_ROLE_PASSWORD
ALTER ROLE echosign_api PASSWORD :'runtime_password';
