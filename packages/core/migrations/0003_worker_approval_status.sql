-- feishu-approval: the worker reads whether an approval is still undecided before it mirrors it,
-- and when it expires. Only these four columns; the existing `tenant` policy on biz.approvals
-- (0001, no TO clause, so it covers biz_worker too) keeps it inside the transaction's tenant.
GRANT SELECT (tenant_id, id, status, expires_at) ON biz.approvals TO biz_worker;
