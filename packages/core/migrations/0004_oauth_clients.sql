-- Registrations exist before an employee chooses an organization. No business
-- tenant can read them. The registry has a single, dedicated RLS namespace.
CREATE TABLE mortise.oauth_clients (
  tenant_id text NOT NULL DEFAULT 'mortise:oauth:registry' CHECK (tenant_id = 'mortise:oauth:registry'),
  id text NOT NULL,
  client_name text NOT NULL CHECK (char_length(client_name) BETWEEN 1 AND 100),
  redirect_uris text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  authorized_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX oauth_clients_recent ON mortise.oauth_clients (created_at);
CREATE INDEX oauth_clients_waiting ON mortise.oauth_clients (created_at) WHERE authorized_at IS NULL;
ALTER TABLE mortise.oauth_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE mortise.oauth_clients FORCE ROW LEVEL SECURITY;
CREATE POLICY registry_app ON mortise.oauth_clients FOR ALL TO mortise_app
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY registry_expired ON mortise.oauth_clients FOR ALL TO mortise_worker
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND authorized_at IS NULL AND created_at <= statement_timestamp() - interval '24 hours');
GRANT SELECT, INSERT, UPDATE (authorized_at) ON mortise.oauth_clients TO mortise_app;
GRANT SELECT (created_at, authorized_at), DELETE ON mortise.oauth_clients TO mortise_worker;
