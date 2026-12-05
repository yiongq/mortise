import type { ToolResult } from "../../core/src/types.js";

const FAILED_MESSAGE = "工具执行失败";
const INPUT_MESSAGE = "参数错误";

const writeSchema = {
  type: "object",
  properties: {
    outboxId: { type: "string" },
    system: { type: "string" },
    status: { enum: ["delivered", "queued", "failed"] },
    response: {},
  },
  required: ["outboxId", "system", "status"],
  additionalProperties: false,
  not: {
    allOf: [
      { properties: { status: { const: "failed" } }, required: ["status"] },
      { required: ["response"] },
    ],
  },
} as const;

function variant(
  kind: ToolResult["kind"],
  fields: Record<string, unknown>,
  required: string[],
): Record<string, unknown> {
  return {
    type: "object",
    properties: { kind: { const: kind }, ...fields },
    required: ["kind", ...required],
    additionalProperties: false,
  };
}

const errorFields = {
  message: { enum: [FAILED_MESSAGE, INPUT_MESSAGE] },
  traceId: { type: "string" },
};

export const TOOL_RESULT_SCHEMA: Record<string, unknown> = {
  type: "object",
  oneOf: [
    variant(
      "ok",
      {
        data: {},
        maskedFields: { type: "array", items: { type: "string" } },
        writes: { type: "array", items: writeSchema },
      },
      ["data", "maskedFields"],
    ),
    variant(
      "refusal",
      {
        reason: { enum: ["unknown_role", "tool_not_allowed", "row_denied", "approval_denied"] },
        rule: { type: "string" },
      },
      ["reason", "rule"],
    ),
    variant(
      "pending",
      {
        reason: { const: "approval_required" },
        approvalId: { type: "string" },
        approvalUrl: { type: "string" },
        expiresAt: { type: "string" },
      },
      ["reason", "approvalId", "approvalUrl", "expiresAt"],
    ),
    variant(
      "replayed",
      { data: {}, firstSeenAt: { type: "string" }, writes: { type: "array", items: writeSchema } },
      ["data", "firstSeenAt"],
    ),
    variant("error", errorFields, ["message", "traceId"]),
  ],
};

/** The MCP output schema: the same five results, with an optional `code` on errors. OpenAPI keeps TOOL_RESULT_SCHEMA. */
export const MCP_TOOL_RESULT_SCHEMA: Record<string, unknown> = {
  ...TOOL_RESULT_SCHEMA,
  oneOf: (TOOL_RESULT_SCHEMA.oneOf as Record<string, unknown>[]).map((item) =>
    (item.properties as { kind: { const: string } }).kind.const === "error"
      ? variant("error", { ...errorFields, code: { const: "idempotency_conflict" } }, [
          "message",
          "traceId",
        ])
      : item,
  ),
};

type SafeResult = Exclude<ToolResult, { kind: "error" }> | Extract<ToolResult, { kind: "error" }>;

function jsonValue(value: unknown, active: Set<object>): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error();
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== "object") throw new Error();
  if (active.has(value)) throw new Error();
  active.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) throw new Error();
      if (
        Reflect.ownKeys(value).some(
          (key) =>
            typeof key !== "string" ||
            (key !== "length" && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)),
        )
      )
        throw new Error();
      return Array.from({ length: value.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) throw new Error();
        return jsonValue(descriptor.value, active);
      });
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new Error();
    const output: Record<string, unknown> = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") throw new Error();
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) throw new Error();
      output[key] = jsonValue(descriptor.value, active);
    }
    return output;
  } finally {
    active.delete(value);
  }
}

function requiredString(value: unknown): string {
  if (typeof value !== "string") throw new Error();
  return value;
}

function writes(value: unknown): Extract<ToolResult, { kind: "ok" }>["writes"] {
  if (value === undefined) return undefined;
  const checked = jsonValue(value, new Set());
  if (!Array.isArray(checked)) throw new Error();
  return checked.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error();
    if (
      Reflect.ownKeys(entry).some(
        (key) => !["outboxId", "system", "status", "response"].includes(String(key)),
      )
    )
      throw new Error();
    const status = entry.status;
    if (status !== "delivered" && status !== "queued" && status !== "failed") throw new Error();
    if (status === "failed" && Object.hasOwn(entry, "response")) throw new Error();
    return {
      outboxId: requiredString(entry.outboxId),
      system: requiredString(entry.system),
      status,
      ...(Object.hasOwn(entry, "response") ? { response: entry.response } : {}),
    };
  });
}

function checkedResult(result: ToolResult, traceId: string): SafeResult {
  if (!result || typeof result !== "object") throw new Error();
  switch (result.kind) {
    case "ok": {
      if (
        !Array.isArray(result.maskedFields) ||
        result.maskedFields.some((field) => typeof field !== "string")
      )
        throw new Error();
      if (Object.hasOwn(result, "writes") && result.writes === undefined) throw new Error();
      const mappedWrites = writes(result.writes);
      return {
        kind: "ok",
        data: jsonValue(result.data, new Set()),
        maskedFields: [...result.maskedFields],
        ...(mappedWrites === undefined ? {} : { writes: mappedWrites }),
      };
    }
    case "refusal":
      if (
        !["unknown_role", "tool_not_allowed", "row_denied", "approval_denied"].includes(
          result.reason,
        )
      )
        throw new Error();
      return { kind: "refusal", reason: result.reason, rule: requiredString(result.rule) };
    case "pending":
      if (result.reason !== "approval_required") throw new Error();
      return {
        kind: "pending",
        reason: "approval_required",
        approvalId: requiredString(result.approvalId),
        approvalUrl: requiredString(result.approvalUrl),
        expiresAt: requiredString(result.expiresAt),
      };
    case "replayed": {
      if (Object.hasOwn(result, "writes") && result.writes === undefined) throw new Error();
      const mappedWrites = writes(result.writes);
      return {
        kind: "replayed",
        data: jsonValue(result.data, new Set()),
        firstSeenAt: requiredString(result.firstSeenAt),
        ...(mappedWrites === undefined ? {} : { writes: mappedWrites }),
      };
    }
    case "error":
      return {
        kind: "error",
        message: result.message === INPUT_MESSAGE ? INPUT_MESSAGE : FAILED_MESSAGE,
        traceId,
      };
    default:
      throw new Error();
  }
}

export function safeToolResult(result: ToolResult, traceId: string): SafeResult {
  try {
    return checkedResult(result, traceId);
  } catch {
    return { kind: "error", message: FAILED_MESSAGE, traceId };
  }
}

export function toMcpToolResult(
  result: ToolResult,
  traceId: string,
  code?: "idempotency_conflict",
): {
  structuredContent: Record<string, unknown>;
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
} {
  const checked = safeToolResult(result, traceId);
  const safe = code !== undefined && checked.kind === "error" ? { ...checked, code } : checked;
  const text = JSON.stringify(safe);
  return {
    structuredContent: safe,
    content: [{ type: "text", text }],
    isError: safe.kind === "error",
  };
}
