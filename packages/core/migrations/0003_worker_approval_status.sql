-- feishu-approval: the worker reads whether an approval is still undecided before it mirrors it,
-- and when it expires. Only these four columns; the existing `tenant` policy on mortise.approvals
-- (0001, no TO clause, so it covers mortise_worker too) keeps it inside the transaction's tenant.
GRANT SELECT (tenant_id, id, status, expires_at) ON mortise.approvals TO mortise_worker;
