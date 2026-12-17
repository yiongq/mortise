-- The registry is shared. Grants and every credential belong to the employee's tenant.
CREATE TABLE mortise.oauth_grants (
  tenant_id text NOT NULL,
  id text NOT NULL,
  -- Global client registration is checked and marked authorized in the same transaction.
  client_id text NOT NULL,
  redirect_uri text,
  organization text NOT NULL,
  principal jsonb NOT NULL CHECK ((
    jsonb_typeof(principal) = 'object' AND principal->>'tenantId' = tenant_id
    AND length(principal->>'userId') > 0 AND length(principal->>'role') > 0
  ) IS TRUE),
  encrypted_refresh bytea,
  created_at timestamptz NOT NULL,
  checked_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK ((client_id = 'personal') = (redirect_uri IS NULL)),
  CHECK ((encrypted_refresh IS NULL) = (revoked_at IS NOT NULL))
);
CREATE INDEX oauth_grants_account ON mortise.oauth_grants (tenant_id, (principal->>'userId'))
  WHERE revoked_at IS NULL;

CREATE TABLE mortise.oauth_authorization_codes (
  tenant_id text NOT NULL,
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  grant_id text NOT NULL,
  challenge text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  PRIMARY KEY (tenant_id, token_hash),
  UNIQUE (tenant_id, grant_id),
  FOREIGN KEY (tenant_id, grant_id) REFERENCES mortise.oauth_grants (tenant_id, id)
);

-- Keep consumed digests so even an older generation can revoke its successors.
CREATE TABLE mortise.oauth_refresh_tokens (
  tenant_id text NOT NULL,
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  grant_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  PRIMARY KEY (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, grant_id) REFERENCES mortise.oauth_grants (tenant_id, id)
);
CREATE UNIQUE INDEX oauth_one_refresh ON mortise.oauth_refresh_tokens (tenant_id, grant_id)
  WHERE consumed_at IS NULL;

CREATE TABLE mortise.oauth_personal_tokens (
  tenant_id text NOT NULL,
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  grant_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, token_hash),
  UNIQUE (tenant_id, grant_id),
  FOREIGN KEY (tenant_id, grant_id) REFERENCES mortise.oauth_grants (tenant_id, id)
);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'oauth_grants', 'oauth_authorization_codes', 'oauth_refresh_tokens', 'oauth_personal_tokens'
  ] LOOP
    EXECUTE format('ALTER TABLE mortise.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE mortise.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      $policy$CREATE POLICY tenant ON mortise.%I
        USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
        WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''))$policy$,
      table_name
    );
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE (principal, encrypted_refresh, checked_at, last_used_at, revoked_at)
  ON mortise.oauth_grants TO mortise_app;
GRANT SELECT, INSERT, UPDATE (consumed_at)
  ON mortise.oauth_authorization_codes, mortise.oauth_refresh_tokens TO mortise_app;
GRANT SELECT, INSERT ON mortise.oauth_personal_tokens TO mortise_app;

-- A consumed credential or revoked grant cannot be restored, even by a second app transaction.
CREATE POLICY oauth_grants_live ON mortise.oauth_grants AS RESTRICTIVE FOR UPDATE TO mortise_app
  USING (revoked_at IS NULL) WITH CHECK (true);
CREATE POLICY oauth_codes_live ON mortise.oauth_authorization_codes AS RESTRICTIVE FOR UPDATE TO mortise_app
  USING (consumed_at IS NULL) WITH CHECK (consumed_at IS NOT NULL);
CREATE POLICY oauth_refresh_live ON mortise.oauth_refresh_tokens AS RESTRICTIVE FOR UPDATE TO mortise_app
  USING (consumed_at IS NULL) WITH CHECK (consumed_at IS NOT NULL);
