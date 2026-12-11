CREATE TABLE mortise.web_sessions (
  tenant_id text NOT NULL,
  sid_hash text NOT NULL CHECK (length(sid_hash) = 64 AND sid_hash ~ '^[0-9a-f]{64}$'),
  principal jsonb NOT NULL CHECK ((jsonb_typeof(principal) = 'object' AND principal->>'tenantId' = tenant_id) IS TRUE),
  trust_digest text NOT NULL CHECK (length(trust_digest) = 64 AND trust_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  actor_expires_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, sid_hash),
  CHECK (created_at < expires_at AND expires_at <= actor_expires_at AND expires_at <= created_at + interval '15 minutes')
);

CREATE INDEX web_sessions_expiry ON mortise.web_sessions (expires_at);
ALTER TABLE mortise.web_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mortise.web_sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY web_sessions_app_select ON mortise.web_sessions FOR SELECT TO mortise_app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY web_sessions_app_insert ON mortise.web_sessions FOR INSERT TO mortise_app
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND revoked_at IS NULL);
CREATE POLICY web_sessions_app_revoke ON mortise.web_sessions FOR UPDATE TO mortise_app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND revoked_at IS NULL)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND revoked_at IS NOT NULL);

CREATE POLICY web_sessions_owner_select ON mortise.web_sessions FOR SELECT TO mortise_owner
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY web_sessions_owner_revoke ON mortise.web_sessions FOR UPDATE TO mortise_owner
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND revoked_at IS NULL)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND revoked_at IS NOT NULL);
CREATE POLICY web_sessions_owner_cleanup ON mortise.web_sessions FOR DELETE TO mortise_owner
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND expires_at <= clock_timestamp());

GRANT SELECT, INSERT, UPDATE (revoked_at) ON mortise.web_sessions TO mortise_app;
