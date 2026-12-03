import { expectTypeOf, test } from "vitest";
import type { ZodType } from "zod";
import type { exportAudit } from "../../packages/core/src/audit-export.js";
import type {
  Connector,
  OutboxDelivery,
  DeliveryOutcome,
  Governance,
  Principal,
  ToolCall,
  ToolResult,
  ToolSpec,
  Tx,
  RetryPolicy,
  VerifyResult,
} from "../../packages/core/src/index.js";

test("01 验收 10: core 公开导出 RetryPolicy 及完整退避配置", () => {
  expectTypeOf<RetryPolicy>().toEqualTypeOf<{
    firstDelayMs: number;
    maxDelayMs: number;
    maxAttempts: number;
  }>();
});

test("01 验收 14: core 公开导出 VerifyResult 及完整校验结果", () => {
  expectTypeOf<VerifyResult>().toEqualTypeOf<{
    ok: boolean;
    records: number;
    anchors: number;
    unanchoredTail: number;
    baselineChecked: boolean;
    brokenAt?: { seq: number; reason: string };
  }>();
});

test("01 验收 14: exportAudit 公开签名恰好接收三个参数", () => {
  expectTypeOf<Parameters<typeof exportAudit>["length"]>().toEqualTypeOf<3>();
});

test("00 验收 4: ToolResult 恰好包含五种结果及约定字段", () => {
  expectTypeOf<ToolResult["kind"]>().toEqualTypeOf<
    "ok" | "refusal" | "pending" | "replayed" | "error"
  >();
  expectTypeOf<Extract<ToolResult, { kind: "ok" }>>().toEqualTypeOf<{
    kind: "ok";
    data: unknown;
    maskedFields: string[];
    writes?: Array<{
      outboxId: string;
      system: string;
      status: "delivered" | "queued" | "failed";
      response?: unknown;
    }>;
  }>();
  expectTypeOf<Extract<ToolResult, { kind: "refusal" }>>().toEqualTypeOf<{
    kind: "refusal";
    reason: "unknown_role" | "tool_not_allowed" | "row_denied" | "approval_denied";
    rule: string;
  }>();
  expectTypeOf<Extract<ToolResult, { kind: "pending" }>>().toEqualTypeOf<{
    kind: "pending";
    reason: "approval_required";
    approvalId: string;
    approvalUrl: string;
    expiresAt: string;
  }>();
  expectTypeOf<Extract<ToolResult, { kind: "replayed" }>>().toEqualTypeOf<{
    kind: "replayed";
    data: unknown;
    firstSeenAt: string;
    writes?: Array<{
      outboxId: string;
      system: string;
      status: "delivered" | "queued" | "failed";
      response?: unknown;
    }>;
  }>();
  expectTypeOf<Extract<ToolResult, { kind: "error" }>>().toEqualTypeOf<{
    kind: "error";
    message: string;
    traceId: string;
  }>();
});

test("00 验收 4: Principal 保留身份字段和可选系统角色", () => {
  expectTypeOf<Principal>().toEqualTypeOf<{
    tenantId: string;
    userId: string;
    role: string;
    rolesBySystem?: Record<string, string>;
    via: string;
  }>();
});

test("00 验收 4: ToolSpec 声明模式且 effect 仅允许 read 或 write", () => {
  expectTypeOf<keyof ToolSpec>().toEqualTypeOf<
    "name" | "description" | "input" | "output" | "effect"
  >();
  expectTypeOf<ToolSpec["name"]>().toEqualTypeOf<string>();
  expectTypeOf<ToolSpec["description"]>().toEqualTypeOf<string>();
  expectTypeOf<ToolSpec["effect"]>().toEqualTypeOf<"read" | "write">();
  expectTypeOf<ToolSpec["input"]>().toEqualTypeOf<ZodType>();
  expectTypeOf<ToolSpec["output"]>().toEqualTypeOf<ZodType>();
  expectTypeOf<ToolSpec["input"]>().toEqualTypeOf<ToolSpec["output"]>();
  expectTypeOf<ToolSpec["input"]["parse"]>().parameter(0).toEqualTypeOf<unknown>();
  expectTypeOf<ToolSpec["output"]["parse"]>().returns.toEqualTypeOf<unknown>();
});

test("00 验收 4: ToolCall 保留参数、可选幂等键和追踪标识", () => {
  expectTypeOf<ToolCall>().toEqualTypeOf<{
    tool: string;
    args: Record<string, unknown>;
    idempotencyKey?: string;
    traceId: string;
  }>();
});

test("00 验收 4: Connector 执行接收 Tx 且 preimage 可选", () => {
  expectTypeOf<Connector>().toEqualTypeOf<{
    system: string;
    tools(): ToolSpec[];
    preimage?(c: ToolCall, p: Principal, tx: Tx): Promise<unknown>;
    approvalSignals?(c: ToolCall, p: Principal, tx: Tx): Promise<Record<string, number>>;
    execute(c: ToolCall, p: Principal, tx: Tx): Promise<{ data: unknown }>;
    deliver?(
      m: OutboxDelivery,
      o: { deadline: Date; signal: AbortSignal },
    ): Promise<DeliveryOutcome>;
  }>();
  expectTypeOf<Connector["execute"]>().parameter(2).toEqualTypeOf<Tx>();
  expectTypeOf<{}>().not.toExtend<Tx>();
});

test("01 验收 10: OutboxDelivery 的整个公开形状固定", () => {
  expectTypeOf<OutboxDelivery>().toEqualTypeOf<{
    outboxId: string;
    tenantId: string;
    system: string;
    operation: string;
    payload: unknown;
    idempotencyKey: string;
    attempt: number;
  }>();
});

test("01 验收 10: DeliveryOutcome 恰好包含三种结果及约定字段", () => {
  expectTypeOf<DeliveryOutcome>().toEqualTypeOf<
    | { kind: "delivered"; response: unknown }
    | { kind: "retryable"; message: string; response?: unknown }
    | { kind: "rejected"; message: string; response?: unknown }
  >();
});

test("00 验收 4: Governance 保留工具筛选和调用结果签名", () => {
  expectTypeOf<Governance>().toEqualTypeOf<{
    allowedTools(c: Connector, p: Principal): ToolSpec[];
    invoke(c: Connector, p: Principal, call: ToolCall): Promise<ToolResult>;
  }>();
});

test("01 验收 24: Tx 的整个公开形状固定", () => {
  expectTypeOf<Tx>().toEqualTypeOf<{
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
  }>();
});
