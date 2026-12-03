-- Explicit local demo install only. Never run as a production migration.
-- Run as the local test administrator after the core biz_* roles exist.
BEGIN;
CREATE SCHEMA demo AUTHORIZATION biz_owner;
CREATE TABLE demo.records (
  tenant_id text NOT NULL,
  id text NOT NULL,
  owner text NOT NULL,
  value text NOT NULL,
  secret text NOT NULL,
  PRIMARY KEY (tenant_id, id)
);
ALTER TABLE demo.records OWNER TO biz_owner;
ALTER TABLE demo.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo.records FORCE ROW LEVEL SECURITY;
CREATE POLICY demo_tenant ON demo.records TO biz_app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT USAGE ON SCHEMA demo TO biz_app;
GRANT SELECT, INSERT ON demo.records TO biz_app;
COMMIT;
