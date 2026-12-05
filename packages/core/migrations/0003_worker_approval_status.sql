-- feishu-approval: the worker reads whether an approval is still undecided before it mirrors it,
-- and when it expires. Only these four columns, and only within the tenant of the transaction.
GRANT SELECT (tenant_id, id, status, expires_at) ON biz.approvals TO biz_worker;
CREATE POLICY worker_read ON biz.approvals FOR SELECT TO biz_worker
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
