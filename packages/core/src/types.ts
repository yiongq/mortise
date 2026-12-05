import type { ZodType } from "zod";
import type { ApprovalView } from "./approvals.js";

// 工具调用的五种结果，见 00-foundation 规格「接口」节的结果格式。
export type ToolResult =
  | {
      kind: "ok";
      data: unknown;
      maskedFields: string[];
      writes?: Array<{
        outboxId: string;
        system: string;
        status: "delivered" | "queued" | "failed";
        response?: unknown;
      }>;
    }
  | {
      kind: "refusal";
      reason: "unknown_role" | "tool_not_allowed" | "row_denied" | "approval_denied";
      rule: string;
    }
  | {
      kind: "pending";
      reason: "approval_required";
      approvalId: string;
      approvalUrl: string;
      expiresAt: string;
    }
  | {
      kind: "replayed";
      data: unknown;
      firstSeenAt: string;
      writes?: Array<{
        outboxId: string;
        system: string;
        status: "delivered" | "queued" | "failed";
        response?: unknown;
      }>;
    }
  | { kind: "error"; message: string; traceId: string };

// 调用者身份及其所属租户、角色和平台集成。
export interface Principal {
  tenantId: string;
  userId: string;
  role: string;
  rolesBySystem?: Record<string, string>;
  via: string;
}

// 工具的名称、输入输出模式及读写效果声明。
export interface ToolSpec {
  name: string;
  description: string;
  input: ZodType;
  output: ZodType;
  effect: "read" | "write";
}

// 一次工具调用的参数、可选幂等键和追踪标识。
export interface ToolCall {
  tool: string;
  args: Record<string, unknown>;
  idempotencyKey?: string;
  traceId: string;
}

// 连接器只在调用期间使用核心管理的事务。
export interface Tx {
  readonly tenantId: string;
  readonly readOnly: boolean;
  query<R = Record<string, unknown>>(
    text: string,
    params: readonly unknown[],
  ): Promise<{ rows: R[]; rowCount: number }>;
  enqueue(m: {
    system: string;
    operation: string;
    payload: unknown;
  }): Promise<{ outboxId: string }>;
}

// 业务系统连接器，提供工具列表、可选写前快照和事务内执行入口。
export interface Connector {
  system: string;
  tools(): ToolSpec[];
  preimage?(c: ToolCall, p: Principal, tx: Tx): Promise<unknown>;
  approvalSignals?(c: ToolCall, p: Principal, tx: Tx): Promise<Record<string, number>>;
  execute(c: ToolCall, p: Principal, tx: Tx): Promise<{ data: unknown }>;
  deliver?(m: OutboxDelivery, o: { deadline: Date; signal: AbortSignal }): Promise<DeliveryOutcome>;
}

export interface OutboxDelivery {
  outboxId: string;
  tenantId: string;
  system: string;
  operation: string;
  payload: unknown;
  idempotencyKey: string;
  attempt: number;
}
export type DeliveryOutcome =
  | { kind: "delivered"; response: unknown }
  | { kind: "retryable"; message: string; response?: unknown }
  | { kind: "rejected"; message: string; response?: unknown };

// 核心治理入口，按调用者身份列出可用工具并治理工具调用。
export interface Governance {
  allowedTools(c: Connector, p: Principal): ToolSpec[];
  invoke(c: Connector, p: Principal, call: ToolCall): Promise<ToolResult>;
}

// 一条审批同步消息：建单或决定的事务里写进发件箱，只由后台进程按操作名投递。
export interface ApprovalSyncMessage {
  operation: `approval_sync.${string}`;
  /** Together with the approval id it makes the outbox idempotency key. */
  key: string;
  payload: unknown;
  /** Not delivered before this time. */
  notBefore?: Date;
  /** Before delivering, read the approval: skip when it is already approved or denied. */
  onlyIfUndecided?: boolean;
}
// 建单、决定时要同步什么：只读内存，不调外部系统；返回空数组表示不同步。
export interface ApprovalSync {
  onPending(tenantId: string, a: ApprovalView): ApprovalSyncMessage[];
  onDecided(tenantId: string, a: ApprovalView): ApprovalSyncMessage[];
}
