import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, test } from "vitest";
import { z, type ZodType } from "zod";
import type { ToolResult } from "../../packages/core/src/types.js";
import { compileToolInput, SafeToolInputError } from "../../packages/server/src/tool-schema.js";
import { TOOL_RESULT_SCHEMA, toMcpToolResult } from "../../packages/server/src/tool-results.js";

function validator(schema: Record<string, unknown>) {
  return new Ajv2020({ allErrors: true }).compile(schema);
}

describe("02 验收 7: 工具参数子集", () => {
  test("严格对象与标量、数组、枚举、literal、optional 的导出和解析同义", () => {
    const schema = z.strictObject({
      title: z.string().min(1).max(4).describe("标题"),
      count: z.int().min(0).max(10),
      ratio: z.number().min(-1).max(1),
      enabled: z.boolean(),
      mode: z.enum(["read", "write"]),
      tag: z.literal(["a", "b"]),
      nested: z.strictObject({ note: z.string().optional() }),
      items: z
        .array(z.strictObject({ id: z.string() }))
        .min(1)
        .max(2),
      optional: z.number().optional(),
    });
    const compiled = compileToolInput(schema);
    const validate = validator(compiled.jsonSchema);
    const base = {
      title: "😀",
      count: 10,
      ratio: 0.5,
      enabled: true,
      mode: "write",
      tag: "b",
      nested: {},
      items: [{ id: "1" }],
    };
    const valid = [base, { ...base, title: "é" }, { ...base, optional: -0.5 }];
    const invalid = [
      { ...base, title: "" },
      { ...base, title: "abcde" },
      { ...base, count: 10.5 },
      { ...base, count: Number.MAX_SAFE_INTEGER + 1 },
      { ...base, ratio: 1.1 },
      { ...base, nested: { extra: "hidden-key" } },
      { ...base, items: [] },
      { ...base, items: [{ id: "1", extra: true }] },
      { ...base, unexpected: "hidden-key" },
      { ...base, enabled: "true" },
      { ...base, mode: "other" },
      { ...base, tag: "c" },
      { count: 1 },
      null,
      [],
    ];
    for (const value of valid) {
      expect(validate(value), JSON.stringify(value)).toBe(true);
      expect(compiled.parse(value)).toEqual(schema.parse(value));
    }
    for (const value of invalid) {
      expect(validate(value), JSON.stringify(value)).toBe(false);
      expect(schema.safeParse(value).success).toBe(false);
      expect(() => compiled.parse(value)).toThrow(SafeToolInputError);
    }
    expect(compiled.jsonSchema).toMatchObject({ type: "object", additionalProperties: false });
    expect(JSON.stringify(compiled.jsonSchema)).toContain("additionalProperties");
  });

  test("Unicode 与安全整数边界由 Zod 和 JSON Schema 一致判定", () => {
    const schema = z.strictObject({ text: z.string().min(1).max(1), n: z.int() });
    const compiled = compileToolInput(schema);
    const validate = validator(compiled.jsonSchema);
    for (const value of [
      { text: "汉", n: Number.MAX_SAFE_INTEGER },
      { text: "😀", n: Number.MIN_SAFE_INTEGER },
      { text: "é", n: 1 },
      { text: "a", n: Number.MAX_SAFE_INTEGER + 1 },
      { text: "a", n: 0.1 },
    ]) {
      expect(validate(value)).toBe(schema.safeParse(value).success);
    }
  });

  test("启动时拒绝未批准构造、检查、默认值、元数据和非严格对象", () => {
    const rejected: ZodType[] = [
      z.object({ x: z.string() }),
      z.strictObject({ x: z.object({ y: z.string() }) }),
      z.strictObject({ x: z.coerce.boolean() }),
      z.strictObject({ x: z.preprocess((v) => v, z.string()) }),
      z.strictObject({ x: z.string().transform((v) => v.trim()) }),
      z.strictObject({ x: z.string().refine((v) => v.length > 0, "private custom error") }),
      z.strictObject({ x: z.string().default("default") }),
      z.strictObject({ x: z.string().catch("fallback") }),
      z.strictObject({ x: z.tuple([z.string(), z.number()]) }),
      z.strictObject({ x: z.union([z.string(), z.number()]) }),
      z.strictObject({ x: z.record(z.string(), z.string()) }),
      z.strictObject({ x: z.string().nullable() }),
      z.strictObject({ x: z.string().regex(/private-regex/) }),
      z.strictObject({ x: z.string().email() }),
      z.strictObject({ x: z.string().length(2) }),
      z.strictObject({ x: z.string().trim() }),
      z.strictObject({ x: z.number().multipleOf(0.1) }),
      z.strictObject({ x: z.number().gt(0) }),
      z.strictObject({ x: z.number().lt(10) }),
      z.strictObject({ x: z.string().min(1, "private custom error") }),
      z.strictObject({ x: z.string().meta({ examples: ["private input"] }) }),
      z.strictObject({ x: z.string().meta({ id: "private-id" }) }),
      z.strictObject({ x: z.literal(null) }),
      z.strictObject({ x: z.coerce.number() }),
      z.strictObject({ x: z.lazy(() => z.string()) }),
      z.string(),
    ];
    for (const schema of rejected) {
      try {
        compileToolInput(schema);
        throw new Error("unexpectedly accepted");
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe("工具参数模式不受支持");
      }
    }
  });

  test("参数异常只返回固定文本", () => {
    const input = compileToolInput(z.strictObject({ secret: z.string().min(3) }));
    for (const value of [{ secret: "x" }, { secret: "abc", privateUnknownKey: "secret" }]) {
      try {
        input.parse(value);
        throw new Error("unexpectedly accepted");
      } catch (error) {
        expect(error).toBeInstanceOf(SafeToolInputError);
        expect((error as Error).message).toBe("参数错误");
      }
    }
  });
});

describe("02 验收 8: 安全结果映射", () => {
  test("完整五类信封被 JSON Schema 接受且文本与 structuredContent 同值", () => {
    const results: ToolResult[] = [
      {
        kind: "ok",
        data: { public: "yes" },
        maskedFields: ["private"],
        writes: [
          { outboxId: "1", system: "demo", status: "delivered", response: { accepted: true } },
          { outboxId: "2", system: "demo", status: "queued" },
          { outboxId: "3", system: "demo", status: "failed" },
        ],
      },
      { kind: "refusal", reason: "row_denied", rule: "ownership" },
      {
        kind: "pending",
        reason: "approval_required",
        approvalId: "a1",
        approvalUrl: "https://example.invalid/a1",
        expiresAt: "2026-11-15T00:00:00Z",
      },
      {
        kind: "replayed",
        data: { public: "yes" },
        firstSeenAt: "2026-11-15T00:00:00Z",
        writes: [{ outboxId: "3", system: "demo", status: "failed" }],
      },
      { kind: "error", message: "执行失败", traceId: "untrusted" },
    ];
    const validate = validator(TOOL_RESULT_SCHEMA);
    expect(
      validate({
        kind: "ok",
        data: {},
        maskedFields: [],
        writes: [{ outboxId: "x", system: "demo", status: "failed", response: {} }],
      }),
    ).toBe(false);
    for (const result of results) {
      const mapped = toMcpToolResult(result, "current-trace");
      expect(validate(mapped.structuredContent), JSON.stringify(validate.errors)).toBe(true);
      expect(JSON.parse(mapped.content[0]!.text)).toEqual(mapped.structuredContent);
      expect(mapped.isError).toBe(result.kind === "error");
      if (result.kind === "error")
        expect(mapped.structuredContent).toEqual({
          kind: "error",
          message: "工具执行失败",
          traceId: "current-trace",
        });
      else expect(mapped.structuredContent).toEqual(result);
    }
    expect(JSON.stringify(toMcpToolResult(results[0]!, "t"))).not.toContain('private":');
  });

  test("参数错误只保留安全文案和当前追踪标识", () => {
    expect(
      toMcpToolResult({ kind: "error", message: "参数错误", traceId: "untrusted" }, "current")
        .structuredContent,
    ).toEqual({ kind: "error", message: "参数错误", traceId: "current" });
  });

  test("非 JSON、循环、failed response 均回固定错误且不泄露异常", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const sparse: unknown[] = [1, 2, 3];
    Reflect.deleteProperty(sparse, "1");
    const invalid: ToolResult[] = [
      { kind: "ok", data: BigInt(1), maskedFields: [] },
      { kind: "ok", data: NaN, maskedFields: [] },
      { kind: "ok", data: Infinity, maskedFields: [] },
      { kind: "ok", data: { nested: [1, NaN] }, maskedFields: [] },
      { kind: "ok", data: cyclic, maskedFields: [] },
      { kind: "ok", data: undefined, maskedFields: [] },
      { kind: "ok", data: { nested: undefined }, maskedFields: [] },
      { kind: "ok", data: { value: new Date() }, maskedFields: [] },
      { kind: "ok", data: sparse, maskedFields: [] },
      { kind: "ok", data: {}, maskedFields: [], writes: sparse as never },
      {
        kind: "ok",
        data: {},
        maskedFields: [],
        writes: [
          { outboxId: "x", system: "demo", status: "failed", response: { private: "secret" } },
        ],
      },
      {
        kind: "replayed",
        data: {},
        firstSeenAt: "now",
        writes: [{ outboxId: "x", system: "demo", status: "queued", response: undefined }],
      },
    ];
    for (const result of invalid) {
      const mapped = toMcpToolResult(result, "safe-trace");
      expect(mapped.structuredContent).toEqual({
        kind: "error",
        message: "工具执行失败",
        traceId: "safe-trace",
      });
      expect(mapped.content[0]!.text).toBe(JSON.stringify(mapped.structuredContent));
      expect(mapped.isError).toBe(true);
    }
  });
});
