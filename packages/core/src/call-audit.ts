import { createHash } from "node:crypto";
import { argsHash } from "./approvals.js";
import type { Principal, ToolCall } from "./types.js";

export type ErrorCategory = "execution_failed" | "lock_timeout" | "audit_failed" | "unknown_tool";
/** Only core-created wrappers carry these categories; never trust connector exception messages. */
export class CallAuditError extends Error {
  constructor(
    readonly category: "audit_failed" | "unknown_tool",
    readonly original?: unknown,
  ) {
    super(errorMessage(category));
  }
}
export function classifyError(err: unknown): { category: ErrorCategory; sqlstate?: string } {
  const source = err instanceof CallAuditError ? err.original : err;
  const code = source && typeof source === "object" && "code" in source ? source.code : undefined;
  const sqlstate = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
  return {
    category:
      sqlstate === "55P03"
        ? "lock_timeout"
        : err instanceof CallAuditError
          ? err.category
          : "execution_failed",
    ...(sqlstate ? { sqlstate } : {}),
  };
}
export function errorMessage(category: ErrorCategory): string {
  return {
    execution_failed: "执行失败",
    audit_failed: "审计写入失败",
    lock_timeout: "等锁超时",
    unknown_tool: "未知工具",
  }[category];
}
export function callAuditEvent(o: {
  now: Date;
  principal: Principal & { clientId?: string };
  call: ToolCall;
  system: string;
  effect?: "read" | "write";
  decision: "ALLOW" | "DENY" | "REPLAYED" | "CONFLICT" | "ERROR" | "PENDING";
  approvalId?: string;
  reason?: string;
  rule?: string;
  key?: string;
  error?: ReturnType<typeof classifyError>;
}): Record<string, unknown> {
  return {
    kind: "tool_call",
    ts: o.now.toISOString(),
    trace_id: o.call.traceId,
    user_id: o.principal.userId,
    role: o.principal.role,
    via: o.principal.via,
    ...(o.principal.clientId !== undefined ? { clientId: o.principal.clientId } : {}),
    system: o.system,
    tool: o.call.tool,
    ...(o.effect ? { effect: o.effect } : {}),
    decision: o.decision,
    ...(o.approvalId !== undefined ? { approval_id: o.approvalId } : {}),
    ...(o.reason !== undefined ? { reason: o.reason } : {}),
    ...(o.rule !== undefined ? { rule: o.rule } : {}),
    args_hash: argsHash(o.call.args),
    ...(o.key !== undefined
      ? { idempotency_key_hash: createHash("sha256").update(o.key).digest("hex") }
      : {}),
    ...(o.decision === "ERROR" && o.error
      ? {
          error_category: o.error.category,
          ...(o.error.sqlstate ? { sqlstate: o.error.sqlstate } : {}),
        }
      : {}),
  };
}
