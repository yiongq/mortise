import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import type { Connector, ToolSpec } from "../../packages/core/src/index.js";
import { createHttpApp, compileToolRegistry } from "../../packages/server/src/http.js";
import { buildOpenApi, type OpenApiDialect } from "../../packages/server/src/openapi.js";
import type { IntegrationConfig } from "../../packages/server/src/config.js";

const input = z.strictObject({
  title: z.string().min(1).max(4).describe("标题"),
  count: z.int().min(0).max(10),
  ratio: z.number().min(-1).max(1),
  enabled: z.boolean(),
  mode: z.enum(["read", "write"]),
  tag: z.literal(["a", "b"]),
  const: z.literal("literal"),
  literalNumber: z.literal(2),
  literalBoolean: z.literal(true),
  nested: z.strictObject({ note: z.string().optional() }),
  items: z
    .array(z.strictObject({ id: z.string() }))
    .min(1)
    .max(2),
  optional: z.number().optional(),
});
const specs: ToolSpec[] = ["read", "write"].map((name) => ({
  name,
  description: `Synthetic ${name}`,
  effect: name === "read" ? "read" : "write",
  input,
  output: z.unknown(),
}));
const connector: Connector = {
  system: "synthetic",
  tools: () => specs,
  execute: async () => ({ data: null }),
};
const registry = compileToolRegistry([connector]);
const credential = "synthetic-openapi-platform";
const otherCredential = "synthetic-other-platform";
const integration: IntegrationConfig = {
  id: "one",
  credentialSha256: createHash("sha256").update(credential).digest("hex"),
  tenantIds: ["tenant"],
  tools: ["read", "write"],
  issuers: [],
};
const otherIntegration: IntegrationConfig = {
  ...integration,
  id: "two",
  credentialSha256: createHash("sha256").update(otherCredential).digest("hex"),
  tools: ["read"],
  serviceAccount: { tenantId: "tenant", userId: "service", role: "member" },
};
// JSON fixtures intentionally have an open structure; assertions below validate it.
type Doc = Record<string, any>;
const document = (dialect: OpenApiDialect, target = integration): Doc =>
  buildOpenApi(dialect, registry, target, "https://configured.example/approvals");
const schemaAt = (op: Doc, status: string): Doc =>
  op.responses[status].content["application/json"].schema;
function validator(doc: Doc, schema: Doc, dialect: OpenApiDialect) {
  const ajv = dialect === "3.1" ? new Ajv2020({ strict: false }) : new Ajv({ strict: false });
  return ajv.compile({ ...schema, components: doc.components });
}
function assertOperations(doc: Doc, dialect: OpenApiDialect, target: IntegrationConfig) {
  expect(doc.servers).toEqual([{ url: "https://configured.example" }]);
  expect(doc.components.securitySchemes.PlatformBearer).toEqual({ type: "http", scheme: "bearer" });
  expect(Object.keys(doc.paths).sort()).toEqual(
    target.tools.map((name) => `/api/v1/tools/${name}`).sort(),
  );
  for (const [path, item] of Object.entries(doc.paths) as [string, Doc][]) {
    expect(path.startsWith("/api/v1/")).toBe(true);
    expect(Object.keys(item)).toEqual(["post"]);
    const op = item.post;
    const spec = registry.get(op.operationId)!.spec;
    expect(path).toBe(`/api/v1/tools/${spec.name}`);
    expect(op.description).toContain(spec.description);
    expect(op.security).toEqual([{ PlatformBearer: [] }]);
    expect(op.parameters.map((p: Doc) => p.name).sort()).toEqual(
      (spec.effect === "write"
        ? ["X-Actor-Token", "traceparent", "Idempotency-Key"]
        : ["X-Actor-Token", "traceparent"]
      ).sort(),
    );
    const actor = op.parameters.find((p: Doc) => p.name === "X-Actor-Token");
    expect(actor).toMatchObject({
      in: "header",
      required: !target.serviceAccount,
      schema: { type: "string" },
    });
    expect(actor.description).toContain("invalid tokens are rejected");
    expect(op.parameters.find((p: Doc) => p.name === "traceparent")).toMatchObject({
      in: "header",
      required: false,
      schema: { type: "string" },
    });
    if (spec.effect === "write") {
      const key = op.parameters.find((p: Doc) => p.name === "Idempotency-Key");
      expect(key).toMatchObject({ in: "header", required: false });
      const valid = validator(doc, key.schema, dialect);
      for (const value of ["", " \t ", " \tkey\t ", "x".repeat(128), "!~"])
        expect(valid(value), JSON.stringify(value)).toBe(true);
      for (const value of ["a b", "a\tb", "a,b", "é", "\n", "\x7f", "x".repeat(129)])
        expect(valid(value), JSON.stringify(value)).toBe(false);
    }
    expect(op.requestBody.required).toBe(true);
    const expected =
      dialect === "3.1"
        ? registry.get(spec.name)!.compiled.jsonSchema
        : z.toJSONSchema(spec.input, {
            io: "input",
            target: "openapi-3.0",
            cycles: "throw",
            reused: "inline",
          });
    const { $schema: _ignored, ...schema } = expected;
    expect(op.requestBody.content["application/json"].schema).toEqual(schema);
    expect(Object.keys(op.responses).sort()).toEqual(
      ["200", "400", "401", "403", "404", "409", "413", "415", "500"].sort(),
    );
    for (const status of Object.keys(op.responses)) {
      const responseSchema = schemaAt(op, status);
      const resolved = responseSchema.$ref
        ? doc.components.schemas[responseSchema.$ref.split("/").at(-1)]
        : responseSchema;
      expect(resolved.type).toBe("object");
    }
    const success = validator(doc, schemaAt(op, "200"), dialect);
    expect(success({ kind: "ok", data: null, maskedFields: [] })).toBe(true);
    expect(success({ kind: "error", message: "工具执行失败", traceId: "trace" })).toBe(false);
    const failure = validator(doc, schemaAt(op, "500"), dialect);
    expect(failure({ kind: "error", message: "工具执行失败", traceId: "trace" })).toBe(true);
    expect(
      failure({ code: "internal_error", message: "Request failed", traceId: "1".repeat(32) }),
    ).toBe(true);
    expect(failure({ kind: "ok", data: null, maskedFields: [] })).toBe(false);
    for (const [status, code] of Object.entries({
      "400": "invalid_request",
      "401": "authentication_failed",
      "403": "access_denied",
      "404": "not_found",
      "409": "idempotency_conflict",
      "413": "payload_too_large",
      "415": "unsupported_media_type",
    })) {
      const validate = validator(doc, schemaAt(op, status), dialect);
      const validError = { code, message: "Request failed", traceId: "a".repeat(32) };
      expect(validate(validError)).toBe(true);
      expect(validate({ ...validError, code: "wrong" })).toBe(false);
      expect(validate({ ...validError, message: "leaked" })).toBe(false);
      expect(validate({ ...validError, traceId: "bad" })).toBe(false);
    }
  }
}

describe("03 验收 4: OpenAPI 有效同源、security和头约束", () => {
  test.each(["3.1", "3.0"] as const)(
    "03 验收 4: %s 每个 operation 的 200 接受四种正常结果并拒绝 error",
    (dialect) => {
      const doc = document(dialect);
      const results = [
        { kind: "ok", data: null, maskedFields: [] },
        { kind: "refusal", reason: "row_denied", rule: "owner" },
        {
          kind: "pending",
          reason: "approval_required",
          approvalId: "synthetic-approval",
          approvalUrl: "https://example.invalid/approvals/synthetic-approval",
          expiresAt: "2026-11-16T09:00:00.000Z",
        },
        { kind: "replayed", data: null, firstSeenAt: "2026-11-16T08:00:00.000Z" },
      ];
      for (const [path, item] of Object.entries(doc.paths) as [string, Doc][]) {
        const success = validator(doc, schemaAt(item.post, "200"), dialect);
        for (const result of results)
          expect(success(result), `${dialect} ${path} 200 accepts ${result.kind}`).toBe(true);
        expect(success({ kind: "error", message: "工具执行失败", traceId: "trace" })).toBe(false);
      }
    },
  );

  test.each(["3.1", "3.0"] as const)(
    "%s 完整文档通过 Redocly 和 swagger-parser，逐操作契约匹配",
    (dialect) => {
      const doc = document(dialect);
      assertOperations(doc, dialect, integration);
      assertOperations(document(dialect, otherIntegration), dialect, otherIntegration);
      const dir = mkdtempSync(join(tmpdir(), "mortise-openapi-"));
      try {
        const file = join(dir, "openapi.json");
        writeFileSync(file, JSON.stringify(doc));
        // Validators are pinned server development tools. Use their actual package
        // context; neither validation command resolves remote references or sends stats.
        const cwd = resolve("packages/server");
        const redocly = execFileSync(
          process.execPath,
          [
            "node_modules/@redocly/cli/bin/cli.js",
            "lint",
            file,
            "--extends",
            "minimal",
            "--skip-rule",
            "info-license",
            "--skip-rule",
            "operation-summary",
            "--skip-rule",
            "no-unused-components",
          ],
          {
            cwd,
            encoding: "utf8",
            env: { ...process.env, REDOCLY_TELEMETRY: "off" },
            stdio: "pipe",
          },
        );
        expect(redocly).not.toContain("ERROR");
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            'import Parser from "@apidevtools/swagger-parser"; await Parser.validate(process.argv[1], { resolve: { external: false } });',
            file,
          ],
          { cwd, encoding: "utf8", stdio: "pipe" },
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test.each(["3.1", "3.0"] as const)(
    "%s 删头/清空security/匿名替代/错状态分支都不能通过契约检查",
    (dialect) => {
      for (const mutate of [
        (op: Doc) => {
          op.security = [];
        },
        (op: Doc) => {
          op.security = [{ PlatformBearer: [] }, {}];
        },
        (op: Doc) => {
          delete op.security;
        },
        (op: Doc) => {
          op.parameters = op.parameters.filter((p: Doc) => p.name !== "X-Actor-Token");
        },
        (op: Doc) => {
          op.parameters = op.parameters.filter((p: Doc) => p.name !== "Idempotency-Key");
        },
        (op: Doc) => {
          op.parameters = op.parameters.filter((p: Doc) => p.name !== "traceparent");
        },
        (op: Doc) => {
          op.parameters.find((p: Doc) => p.name === "X-Actor-Token").required = false;
        },
        (op: Doc) => {
          op.responses["200"].content["application/json"].schema = {
            $ref: "#/components/schemas/ToolResult",
          };
        },
      ]) {
        const bad = document(dialect);
        mutate(bad.paths["/api/v1/tools/write"].post);
        expect(() => assertOperations(bad, dialect, integration)).toThrow();
      }
    },
  );
});

function assertMapping(doc: Doc, dialect: OpenApiDialect) {
  const kinds = ["ok", "refusal", "pending", "replayed", "error"];
  const result = doc.components.schemas.ToolResult;
  expect(result.discriminator.propertyName).toBe("kind");
  expect(Object.keys(result.discriminator.mapping)).toEqual(kinds);
  expect(result.oneOf).toHaveLength(5);
  expect(new Set(result.oneOf.map((part: Doc) => part.$ref)).size).toBe(5);
  for (const kind of kinds) {
    const ref = result.discriminator.mapping[kind];
    expect(result.oneOf).toContainEqual({ $ref: ref });
    expect(ref).toBe(`#/components/schemas/ToolResult${kind[0].toUpperCase()}${kind.slice(1)}`);
    const branch = doc.components.schemas[ref.split("/").at(-1)];
    expect(branch.required).toContain("kind");
    expect(branch.properties.kind).toEqual(dialect === "3.0" ? { enum: [kind] } : { const: kind });
  }
}

describe("03 验收 5: 方言矩阵、mapping 与文档鉴权", () => {
  test("两方言输入与 Zod 正反接受集一致，包含业务 const、Unicode、严格对象和边界", () => {
    const good = {
      title: "😀",
      count: 10,
      ratio: 0.5,
      enabled: true,
      mode: "write",
      tag: "b",
      const: "literal",
      literalNumber: 2,
      literalBoolean: true,
      nested: {},
      items: [{ id: "1" }],
    };
    const positive = [
      good,
      { ...good, title: "😀😀😀😀" },
      { ...good, optional: -0.5 },
      { ...good, title: "é", count: 0, ratio: -1 },
    ];
    const negative = [
      null,
      [],
      {},
      { ...good, title: "" },
      { ...good, title: "😀😀😀😀😀" },
      { ...good, title: "abcde" },
      { ...good, count: 10.5 },
      { ...good, count: 11 },
      { ...good, count: -1 },
      { ...good, ratio: 1.1 },
      { ...good, enabled: "true" },
      { ...good, mode: "other" },
      { ...good, tag: "c" },
      { ...good, const: "other" },
      { ...good, literalNumber: 3 },
      { ...good, literalBoolean: false },
      { ...good, nested: { extra: true } },
      { ...good, items: [] },
      { ...good, items: [{ id: 1 }] },
      { ...good, items: [{ id: "1", extra: true }] },
      { ...good, items: [{ id: "1" }, { id: "2" }, { id: "3" }] },
      { ...good, extra: "secret" },
    ];
    for (const dialect of ["3.1", "3.0"] as const) {
      const doc = document(dialect);
      const validate = validator(
        doc,
        doc.paths["/api/v1/tools/write"].post.requestBody.content["application/json"].schema,
        dialect,
      );
      for (const [samples, expected] of [
        [positive, true],
        [negative, false],
      ] as const)
        for (const sample of samples) {
          expect(input.safeParse(sample).success, JSON.stringify(sample)).toBe(expected);
          expect(validate(sample), JSON.stringify(sample)).toBe(expected);
          if (expected) expect(registry.get("write")!.compiled.parse(sample)).toEqual(sample);
          else expect(() => registry.get("write")!.compiled.parse(sample)).toThrow();
        }
    }
  });

  test.each(["3.1", "3.0"] as const)(
    "%s 五分支、failed 禁 response、unknown JSON 与 mapping 正反例",
    (dialect) => {
      const doc = document(dialect);
      assertMapping(doc, dialect);
      const validate = validator(doc, { $ref: "#/components/schemas/ToolResult" }, dialect);
      const good = [
        ...[null, false, 3, "text", [], { nested: [null] }].map((data) => ({
          kind: "ok",
          data,
          maskedFields: [],
        })),
        { kind: "refusal", reason: "row_denied", rule: "owner" },
        {
          kind: "pending",
          reason: "approval_required",
          approvalId: "a",
          approvalUrl: "https://example.invalid/a",
          expiresAt: "2026-01-01",
        },
        { kind: "replayed", data: null, firstSeenAt: "2026-01-01" },
        { kind: "error", message: "工具执行失败", traceId: "trace" },
      ];
      for (const value of good) {
        expect(validate(value)).toBe(true);
        expect(validate({ ...value, extra: true })).toBe(false);
        expect(validate({ ...value, kind: "wrong" })).toBe(false);
      }
      for (const kind of ["ok", "replayed"])
        for (const status of ["delivered", "queued", "failed"]) {
          const base =
            kind === "ok"
              ? { kind, data: null, maskedFields: [] }
              : { kind, data: null, firstSeenAt: "date" };
          const write = { outboxId: "o", system: "synthetic", status };
          expect(validate({ ...base, writes: [write] })).toBe(true);
          expect(validate({ ...base, writes: [{ ...write, response: null }] })).toBe(
            status !== "failed",
          );
        }
      for (const value of [
        { kind: "ok", data: null },
        { kind: "refusal", reason: "other", rule: "x" },
        { kind: "pending", reason: "other", approvalId: "a", approvalUrl: "u", expiresAt: "d" },
        { kind: "replayed", data: null },
        { kind: "error", message: "leak", traceId: "t" },
      ])
        expect(validate(value)).toBe(false);
      for (const mutation of ["missing", "swapped", "property"]) {
        const bad = document(dialect);
        const discriminator = bad.components.schemas.ToolResult.discriminator;
        if (mutation === "missing") discriminator.mapping.ok = "#/components/schemas/Missing";
        if (mutation === "swapped") discriminator.mapping.ok = discriminator.mapping.error;
        if (mutation === "property") discriminator.propertyName = "other";
        expect(() => assertMapping(bad, dialect)).toThrow();
      }
    },
  );

  test("文档仅凭平台认证、按集成过滤、每次响应禁止缓存；Cookie/坏Bearer不能读目录", async () => {
    const app = createHttpApp({
      config: {
        integrations: [integration, otherIntegration],
        issuers: [],
        allowedHosts: ["configured.example"],
        allowedOrigins: [],
        approvalBaseUrl: "https://configured.example/approvals",
      },
      connectors: [connector],
      governance: {
        allowedTools: () => [],
        invoke: async () => {
          throw new Error("must not invoke");
        },
      },
      approvals: {
        getApproval: async () => null,
        listPending: async () => [],
        decide: async () => ({ kind: "refusal", reason: "not_found" }),
      },
    });
    for (const dialect of ["3.1", "3.0"] as const) {
      const request = (headers: Record<string, string>) =>
        app.request(`https://configured.example/api/openapi-${dialect}.json`, {
          headers: { host: "configured.example", ...headers },
        });
      for (const headers of [
        {},
        { cookie: "__Host-mortise-session=forged" },
        { authorization: "Bearer bad" },
      ] as Record<string, string>[]) {
        const response = await request(headers);
        expect(response.status).toBe(401);
        expect(await response.text()).not.toContain("Synthetic");
      }
      for (const [bearer, target] of [
        [credential, integration],
        [otherCredential, otherIntegration],
        [credential, integration],
      ] as const) {
        const response = await request({
          authorization: `Bearer ${bearer}`,
          "x-actor-token": "invalid-but-irrelevant-to-document",
          forwarded: "host=evil.example",
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("vary")).toBe("Authorization");
        assertOperations(await response.json(), dialect, target);
      }
    }
  });

  test("未证明的 JSON Schema 构造在启动时拒绝，不静默丢约束", () => {
    for (const keyword of [
      "if",
      "unevaluatedProperties",
      "patternProperties",
      "$ref",
      "nullable",
    ]) {
      const changed = compileToolRegistry([connector]);
      changed.get("read")!.compiled.jsonSchema[keyword] = {};
      expect(() =>
        buildOpenApi("3.1", changed, integration, "https://configured.example/approvals"),
      ).toThrow("Unsupported OpenAPI schema");
    }
    const unsupported: Connector = {
      ...connector,
      tools: () => [
        { ...specs[0], input: z.strictObject({ field: z.string().transform((v) => v.trim()) }) },
      ],
    };
    expect(() => compileToolRegistry([unsupported])).toThrow("工具参数模式不受支持");
  });
});
