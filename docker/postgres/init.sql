-- Development bootstrap. In production create these roles through your infra tooling
-- with secrets from a vault.
-- erp_owner (POSTGRES_USER) owns schemas and runs migrations.
-- erp_app is what the API uses: no ownership, no BYPASSRLS, so RLS policies apply to it.
CREATE ROLE erp_app LOGIN PASSWORD 'erp_app_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO erp_app;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
