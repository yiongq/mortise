CREATE TABLE biz.approvals (
  tenant_id text NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  system text NOT NULL,
  tool text NOT NULL,
  args jsonb NOT NULL,
  args_hash text NOT NULL CHECK (args_hash ~ '^[0-9a-f]{64}$'),
  initiator_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'expired')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  approver_id text,
  consumed_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX approvals_pending ON biz.approvals
  (tenant_id, initiator_id, system, tool, args_hash) WHERE status = 'pending';

CREATE TABLE biz.idempotency_records (
  tenant_id text NOT NULL,
  caller_id text NOT NULL,
  key text NOT NULL,
  tool text NOT NULL,
  request_hash text NOT NULL,
  result jsonb,
  writes jsonb,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, caller_id, key)
);

CREATE TABLE biz.outbox (
  tenant_id text NOT NULL,
  id uuid NOT NULL DEFAULT uuidv7(),
  system text NOT NULL,
  operation text NOT NULL,
  payload jsonb NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL,
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE biz.outbox_attempts (
  tenant_id text NOT NULL,
  outbox_id uuid NOT NULL,
  attempt integer NOT NULL,
  phase text NOT NULL CHECK (phase IN ('sent', 'result')),
  request jsonb,
  request_hash text,
  outcome text,
  response jsonb,
  response_hash text,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, outbox_id, attempt, phase),
  FOREIGN KEY (tenant_id, outbox_id) REFERENCES biz.outbox (tenant_id, id)
);

CREATE TABLE biz.audit_records (
  tenant_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  prev_hash text NOT NULL,
  hash text NOT NULL,
  key_id text NOT NULL,
  sig text NOT NULL,
  event jsonb NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);

CREATE TABLE biz.audit_heads (
  tenant_id text PRIMARY KEY,
  seq bigint NOT NULL,
  hash text NOT NULL
);

CREATE TABLE biz.audit_anchors (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  head_hash text NOT NULL,
  authority text NOT NULL,
  response bytea NOT NULL,
  gen_time timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, seq, authority),
  FOREIGN KEY (tenant_id, seq) REFERENCES biz.audit_records (tenant_id, seq)
);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'approvals', 'idempotency_records', 'outbox', 'outbox_attempts',
    'audit_records', 'audit_heads', 'audit_anchors'
  ] LOOP
    EXECUTE format('ALTER TABLE biz.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE biz.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      $policy$CREATE POLICY tenant ON biz.%I
        USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
        WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''))$policy$,
      table_name
    );
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE ON biz.approvals, biz.idempotency_records, biz.outbox, biz.audit_heads TO biz_app;
GRANT SELECT, INSERT ON biz.outbox_attempts, biz.audit_records TO biz_app;
GRANT SELECT ON biz.audit_anchors TO biz_app;

GRANT SELECT ON biz.outbox TO biz_worker;
GRANT UPDATE (status, attempts, next_at, lease_token, lease_until) ON biz.outbox TO biz_worker;
GRANT SELECT, INSERT ON biz.outbox_attempts, biz.audit_records, biz.audit_heads, biz.audit_anchors TO biz_worker;
GRANT UPDATE (seq, hash) ON biz.audit_heads TO biz_worker;

CREATE POLICY worker_read ON biz.outbox FOR SELECT TO biz_worker USING (true);
CREATE POLICY worker_update ON biz.outbox FOR UPDATE TO biz_worker USING (true) WITH CHECK (true);
CREATE POLICY worker_read ON biz.audit_heads FOR SELECT TO biz_worker USING (true);
CREATE POLICY worker_read ON biz.audit_anchors FOR SELECT TO biz_worker USING (true);
CREATE POLICY worker_insert ON biz.audit_anchors FOR INSERT TO biz_worker WITH CHECK (true);
