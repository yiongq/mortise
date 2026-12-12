import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { request as nodeRequest, type IncomingHttpHeaders } from "node:http";
import { z } from "zod";
import { afterAll, expect, test, vi } from "vitest";
import type {
  ApprovalDesk,
  Connector,
  Governance,
  Principal,
  ToolSpec,
} from "../../packages/core/src/index.js";
import type { LoadedRequestConfig } from "../../packages/server/src/config.js";
import { createHttpApp, createHttpServer } from "../../packages/server/src/http.js";
import { actorUserId, serviceUserId } from "../../packages/server/src/identity.js";
import { claims, signed } from "./identity-fixture.js";
import {
  accessClaims,
  casdoorSign,
  ISSUER,
  oauthFixture,
  RESOURCE,
  SUB_A,
} from "./oauth-fixture.js";

// spec 12 第 2 步：PRM、401/403 的头和 /mcp 上的身份分流，经真的 Node 服务发 HTTP。核心是替身，
// 真核心和真库那几条（验收 4、10、13）在 oauth-mcp.pg.test.ts。
const fixture = oauthFixture();
afterAll(() => rmSync(fixture.dir, { recursive: true, force: true }));
/** A hand-written platform credential with two dots: on /mcp it is routed to OAuth (D6). */
const DOTTED = "synthetic.dotted.credential";
fixture.raw.integrations.push({
  id: "integration-dotted",
  credentialSha256: createHash("sha256").update(DOTTED).digest("hex"),
  tenantIds: ["tenant-a"],
  tools: ["read"],
  issuers: [],
  serviceAccount: { tenantId: "tenant-a", userId: "dotted-service", role: "member" },
});
/** integration-a's platform credential; it has a service account. */
const credential = fixture.credential;
const withoutOAuth = { ...fixture.raw, oauth: undefined };
const PRM = "/.well-known/oauth-protected-resource/mcp";
const PRM_ROOT = "/.well-known/oauth-protected-resource";
const METADATA = `resource_metadata="http://127.0.0.1:18080${PRM}"`;
const MISSING = `Bearer ${METADATA}, scope="mortise.mcp"`;
const INVALID = `Bearer ${METADATA}, scope="mortise.mcp", error="invalid_token"`;
const INSUFFICIENT = `Bearer error="insufficient_scope", scope="mortise.mcp", ${METADATA}`;

const spec: ToolSpec = {
  name: "read",
  description: "Synthetic read",
  input: z.strictObject({ id: z.string().min(1) }),
  output: z.unknown(),
  effect: "read",
};
const connector: Connector = {
  system: "synthetic",
  tools: () => [spec],
  execute: async () => ({ data: {} }),
};

async function start(raw: unknown = fixture.raw) {
  const loaded = fixture.load(raw);
  const hosts = [...loaded.allowedHosts];
  const config: LoadedRequestConfig = { ...loaded, allowedHosts: hosts };
  const principals: Principal[] = [];
  const governance: Governance = {
    allowedTools: () => [spec],
    invoke: async (_connector, principal) => {
      principals.push(principal);
      return { kind: "ok", data: { safe: true }, maskedFields: [] };
    },
  };
  const approvals: ApprovalDesk = {
    getApproval: async () => null,
    listPending: async () => [],
    decide: async () => ({ kind: "refusal", reason: "not_found" }),
  };
  const server = createHttpServer({ config, connectors: [connector], governance, approvals });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  hosts.push(`127.0.0.1:${address.port}`);
  return {
    base: `http://127.0.0.1:${address.port}`,
    principals,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}
/** A Casdoor access token valid right now; each override changes exactly one claim. */
function access(overrides: Record<string, unknown> = {}, key = "cert-demo-org"): string {
  const t = now();
  return casdoorSign(
    { ...accessClaims(), iat: t, nbf: t, auth_time: t, exp: t + 900, ...overrides },
    undefined,
    key,
  );
}
function actorToken(): string {
  const t = now();
  return signed(claims({ iat: t, exp: t + 900 }));
}

const LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const CALL = {
  jsonrpc: "2.0",
  id: 2,
  method: "tools/call",
  params: { name: "read", arguments: { id: "x" } },
};
function post(base: string, headers: Record<string, string>, body: unknown = LIST, path = "/mcp") {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}
/** Raw Node request, for duplicate headers, a foreign Host and GET bodies. */
function raw(
  base: string,
  method: string,
  path: string,
  headers: string[],
  body = "",
): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
  const url = new URL(path, base);
  const host = headers.some((h, i) => i % 2 === 0 && h.toLowerCase() === "host")
    ? []
    : ["Host", url.host];
  return new Promise((resolve, reject) => {
    const req = nodeRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method,
        headers: [...host, ...headers, "content-length", String(Buffer.byteLength(body))],
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
/** The fixed 02 error body: code, fixed text and the response's own traceId, nothing else. */
async function fixedBody(response: Response, code: string): Promise<string> {
  const text = await response.text();
  expect(JSON.parse(text)).toEqual({
    code,
    message: "Request failed",
    traceId: response.headers.get("x-trace-id"),
  });
  return text;
}
function captureStdout() {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  return {
    records: () =>
      lines
        .flatMap((line) => line.split("\n"))
        .filter((line) => line.startsWith('{"time":'))
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    restore: () => spy.mockRestore(),
  };
}

test("12 验收 1: 没配 oauth 时 well-known 404 且 401 只带 Bearer", async () => {
  const f = await start(withoutOAuth);
  const out = captureStdout();
  try {
    for (const path of [PRM, PRM_ROOT]) {
      const response = await fetch(`${f.base}${path}`);
      expect(response.status, path).toBe(404);
      expect(response.headers.get("www-authenticate"), path).toBeNull();
      await fixedBody(response, "not_found");
    }
    // Without the oauth block a three-segment Bearer is just an unmatched platform credential.
    const variants: Record<string, string>[] = [{}, { authorization: `Bearer ${access()}` }];
    for (const headers of variants) {
      const response = await post(f.base, headers);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      await fixedBody(response, "authentication_failed");
    }
    // Control: the same server serves a platform caller.
    expect((await post(f.base, { authorization: `Bearer ${credential}` })).status).toBe(200);
    expect(
      out
        .records()
        .filter((record) => record.status === 404)
        .map((record) => record.route),
    ).toEqual(["unmatched", "unmatched"]);
  } finally {
    out.restore();
    await f.close();
  }
});

test("12 验收 2: 两个 well-known 地址回同一份 PRM，Host 不在白名单 403，非 GET 405", async () => {
  const f = await start();
  const out = captureStdout();
  try {
    const expected = {
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      scopes_supported: ["mortise.mcp"],
      bearer_methods_supported: ["header"],
      resource_name: "mortise",
    };
    const texts: string[] = [];
    for (const path of [PRM, PRM_ROOT]) {
      // No identity is read, and forwarding headers cannot shape the document.
      const response = await fetch(`${f.base}${path}`, {
        headers: {
          authorization: "Bearer not.a.token",
          "x-forwarded-host": "evil.example",
          forwarded: "host=evil.example;proto=https",
          origin: "https://example.test",
        },
      });
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-type"), path).toBe("application/json");
      expect(response.headers.get("access-control-allow-origin"), path).toBeNull();
      const text = await response.text();
      expect(JSON.parse(text), path).toEqual(expected);
      texts.push(text);
    }
    expect(texts[1]).toBe(texts[0]);
    // The shared boundary still runs first: foreign Host, foreign Origin, oversized GET body.
    expect((await raw(f.base, "GET", PRM, ["Host", "evil.example:18080"])).status).toBe(403);
    const origin = await fetch(`${f.base}${PRM}`, { headers: { origin: "http://evil.example" } });
    expect(origin.status).toBe(403);
    await origin.arrayBuffer();
    expect((await raw(f.base, "GET", PRM, [], "x".repeat(1024 * 1024 + 1))).status).toBe(413);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"])
      for (const path of [PRM, PRM_ROOT]) {
        const response = await fetch(`${f.base}${path}`, { method });
        expect(response.status, `${method} ${path}`).toBe(405);
        expect(response.headers.get("allow"), `${method} ${path}`).toBe("GET");
        expect(response.headers.get("access-control-allow-origin")).toBeNull();
        await response.arrayBuffer();
      }
    const served = out.records().filter((record) => record.status === 200);
    expect(served.map((record) => record.route)).toEqual([PRM, PRM_ROOT]);
    expect(served.some((record) => "integrationId" in record)).toBe(false);
  } finally {
    out.restore();
    await f.close();
  }
});

test("12 验收 3: 哪些 401 带 resource_metadata、哪些只带 Bearer", async () => {
  const f = await start();
  try {
    // Control: a valid access token passes.
    const control = await post(f.base, { authorization: `Bearer ${access()}` });
    expect(control.status).toBe(200);
    await control.arrayBuffer();
    const missing = await post(f.base, {});
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe(MISSING);
    await fixedBody(missing, "authentication_failed");
    const t = now();
    const invalid: [string, string][] = [
      ["别的钥匙", access({}, "attacker")],
      ["过期", access({ iat: t - 1000, nbf: t - 1000, exp: t - 100 })],
      ["别的资源", access({ aud: ["http://127.0.0.1:18080/other"] })],
      ["未映射组织", access({ owner: "demo-org-c" })],
      ["不是 JWT", "a.b.c"],
      ["三个空段", ".."],
    ];
    for (const [name, token] of invalid)
      for (const scheme of ["Bearer", "bearer"]) {
        const response = await post(f.base, { authorization: `${scheme} ${token}` });
        expect(response.status, name).toBe(401);
        expect(response.headers.get("www-authenticate"), name).toBe(INVALID);
        expect(await fixedBody(response, "authentication_failed"), name).not.toContain(token);
      }
    // Each differs from the control in one place and must not reach OAuth verification: the
    // Bearer value is anchored at both ends, one space after the scheme. An empty Authorization
    // counts as present (02), so it gets the plain challenge, not the missing one.
    const plain: [string, string][] = [
      ["坏平台凭证", "Bearer synthetic-wrong-credential"],
      ["两段", "Bearer a.b"],
      ["四段", `Bearer ${access()}.d`],
      ["别的方案", `Basic ${Buffer.from("user:pass").toString("base64")}`],
      ["合法令牌后跟平台凭证", `Bearer ${access()}, Bearer ${credential}`],
      ["Bearer 后两个空格", `Bearer  ${access()}`],
      ["Tab 分隔", `Bearer\t${access()}`],
      ["合法令牌后带逗号内容", `Bearer ${access()}, extra`],
      ["空的 Authorization", ""],
    ];
    for (const [name, authorization] of plain) {
      const response = await post(f.base, { authorization });
      expect(response.status, name).toBe(401);
      expect(response.headers.get("www-authenticate"), name).toBe("Bearer");
      await fixedBody(response, "authentication_failed");
    }
    // The raw Node boundary answers before routing, with 02's plain challenge only.
    const json = [
      "accept",
      "application/json, text/event-stream",
      "content-type",
      "application/json",
    ];
    const duplicate = await raw(
      f.base,
      "POST",
      "/mcp",
      ["Authorization", `Bearer ${access()}`, "authorization", `Bearer ${access()}`, ...json],
      JSON.stringify(LIST),
    );
    const oversized = await raw(
      f.base,
      "POST",
      "/mcp",
      ["X-Actor-Token", "x".repeat(8 * 1024 + 1), ...json],
      JSON.stringify(LIST),
    );
    for (const response of [duplicate, oversized]) {
      expect(response.status).toBe(401);
      expect(response.headers["www-authenticate"]).toBe("Bearer");
      expect(JSON.parse(response.text)).toMatchObject({ code: "authentication_failed" });
    }
    // Routes other than /mcp keep 02's plain challenge.
    for (const [method, path] of [
      ["POST", "/api/v1/tools/read"],
      ["GET", "/api/openapi-3.1.json"],
      ["GET", "/api/v1/approvals/synthetic-id"],
    ]) {
      const response = await fetch(`${f.base}${path}`, {
        method,
        ...(method === "POST"
          ? { headers: { "content-type": "application/json" }, body: "{}" }
          : {}),
      });
      expect(response.status, path).toBe(401);
      expect(response.headers.get("www-authenticate"), path).toBe("Bearer");
      await response.arrayBuffer();
    }
    expect(f.principals).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("12 验收 11: scope 不够的 403 带 insufficient_scope、所需 scope 和 resource_metadata，角色对不上照 02 不带头", async () => {
  const f = await start();
  try {
    const control = await post(f.base, { authorization: `Bearer ${access()}` }, CALL);
    expect(control.status).toBe(200);
    await control.arrayBuffer();
    expect(f.principals).toHaveLength(1);
    const scope = await post(
      f.base,
      { authorization: `Bearer ${access({ scope: "openid" })}` },
      CALL,
    );
    expect(scope.status).toBe(403);
    expect(scope.headers.get("www-authenticate")).toBe(INSUFFICIENT);
    await fixedBody(scope, "access_denied");
    const role = await post(f.base, { authorization: `Bearer ${access({ roles: [] })}` }, CALL);
    expect(role.status).toBe(403);
    expect(role.headers.get("www-authenticate")).toBeNull();
    await fixedBody(role, "access_denied");
    expect(f.principals).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test("12 验收 12: 三段 Bearer 不回落服务账号、带 X-Actor-Token 401、旧路径不变", async () => {
  const f = await start();
  const out = captureStdout();
  try {
    // Control: the dotted value is a working platform credential whose integration has a
    // service account, as /api/v1/tools shows.
    const api = await post(
      f.base,
      { authorization: `Bearer ${DOTTED}` },
      { id: "x" },
      "/api/v1/tools/read",
    );
    expect(api.status).toBe(200);
    await api.arrayBuffer();
    expect(f.principals.at(-1)?.userId).toBe(serviceUserId("integration-dotted", "dotted-service"));
    // On /mcp it is a three-segment Bearer: OAuth only, never compared, never a fallback.
    const dotted = await post(f.base, { authorization: `Bearer ${DOTTED}` }, CALL);
    expect(dotted.status).toBe(401);
    expect(dotted.headers.get("www-authenticate")).toBe(INVALID);
    await dotted.arrayBuffer();
    // The scheme is case-insensitive (RFC 7235) on both paths: lowercase still works on
    // /api/v1/tools, and on /mcp it is still OAuth only.
    const lowerApi = await post(
      f.base,
      { authorization: `bearer ${DOTTED}` },
      { id: "x" },
      "/api/v1/tools/read",
    );
    expect(lowerApi.status).toBe(200);
    await lowerApi.arrayBuffer();
    const lower = await post(f.base, { authorization: `bearer ${DOTTED}` }, CALL);
    expect(lower.status).toBe(401);
    expect(lower.headers.get("www-authenticate")).toBe(INVALID);
    await lower.arrayBuffer();
    // Control: the OAuth token alone passes; any X-Actor-Token beside it, even empty, is a 401.
    const token = access();
    const alone = await post(f.base, { authorization: `Bearer ${token}` }, CALL);
    expect(alone.status).toBe(200);
    await alone.arrayBuffer();
    expect(f.principals.at(-1)?.userId).toBe(actorUserId(ISSUER, SUB_A));
    const calls = f.principals.length;
    for (const actor of [actorToken(), "synthetic", ""]) {
      const response = await raw(
        f.base,
        "POST",
        "/mcp",
        [
          "Authorization",
          `Bearer ${token}`,
          "X-Actor-Token",
          actor,
          "accept",
          "application/json, text/event-stream",
          "content-type",
          "application/json",
        ],
        JSON.stringify(CALL),
      );
      expect(response.status, JSON.stringify(actor)).toBe(401);
      expect(response.headers["www-authenticate"], JSON.stringify(actor)).toBe("Bearer");
    }
    // The actor check runs before verification: whatever the token alone gets (401 invalid_token,
    // 403 insufficient_scope, 403 without a challenge), with X-Actor-Token beside it it is a
    // plain 401, never a 403 and never a pointer to the metadata.
    const refused: [string, string, number, string | null][] = [
      ["无效的三段令牌", access({}, "attacker"), 401, INVALID],
      ["scope 不够", access({ scope: "openid" }), 403, INSUFFICIENT],
      ["角色对不上", access({ roles: [] }), 403, null],
    ];
    for (const [name, bad, status, challenge] of refused) {
      const control = await post(f.base, { authorization: `Bearer ${bad}` }, CALL);
      expect(control.status, name).toBe(status);
      expect(control.headers.get("www-authenticate"), name).toBe(challenge);
      await control.arrayBuffer();
      const paired = await post(
        f.base,
        { authorization: `Bearer ${bad}`, "x-actor-token": actorToken() },
        CALL,
      );
      expect(paired.status, name).toBe(401);
      expect(paired.headers.get("www-authenticate"), name).toBe("Bearer");
      await fixedBody(paired, "authentication_failed");
    }
    // An OAuth token is for /mcp only; elsewhere it is an unmatched platform credential.
    const elsewhere = [
      await post(f.base, { authorization: `Bearer ${token}` }, { id: "x" }, "/api/v1/tools/read"),
      await fetch(`${f.base}/api/openapi-3.1.json`, {
        headers: { authorization: `Bearer ${token}` },
      }),
      await fetch(`${f.base}/api/v1/approvals/synthetic-id`, {
        headers: { authorization: `Bearer ${token}` },
      }),
    ];
    for (const response of elsewhere) {
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      await response.arrayBuffer();
    }
    expect(f.principals).toHaveLength(calls);
    // 02 paths unchanged: platform credential plus caller token, and the service account.
    const actor = await post(
      f.base,
      { authorization: `Bearer ${credential}`, "x-actor-token": actorToken() },
      CALL,
    );
    expect(actor.status).toBe(200);
    await actor.arrayBuffer();
    expect(f.principals.at(-1)).toEqual({
      tenantId: "tenant-a",
      userId: actorUserId("issuer-a", "user"),
      role: "member",
      via: "integration-a",
    });
    const service = await post(f.base, { authorization: `Bearer ${credential}` }, CALL);
    expect(service.status).toBe(200);
    await service.arrayBuffer();
    expect(f.principals.at(-1)?.userId).toBe(serviceUserId("integration-a", "user"));
    const tools = await post(
      f.base,
      { authorization: `Bearer ${credential}` },
      { id: "x" },
      "/api/v1/tools/read",
    );
    expect(tools.status).toBe(200);
    await tools.arrayBuffer();
    expect(
      out
        .records()
        .filter((record) => record.route === "/mcp" && record.status === 200)
        .map((record) => record.integrationId),
    ).toEqual(["casdoor-mcp", "integration-a", "integration-a"]);
  } finally {
    out.restore();
    await f.close();
  }
});

test("12 验收 2: 启动时由 SDK 生成并核对 PRM，资源地址、签发方或工具范围不合格不开端口", () => {
  // These configs skip parseRequestConfig on purpose: the HTTP layer checks again at startup.
  const loaded = fixture.load();
  const oauth = loaded.oauth!;
  const app = (config: LoadedRequestConfig) =>
    createHttpApp({
      config,
      connectors: [connector],
      governance: {
        allowedTools: () => [spec],
        invoke: async () => ({ kind: "ok", data: {}, maskedFields: [] }),
      },
      approvals: {
        getApproval: async () => null,
        listPending: async () => [],
        decide: async () => ({ kind: "refusal", reason: "not_found" }),
      },
    });
  // Control: the loaded configuration starts.
  expect(() => app(loaded)).not.toThrow();
  const broken: [string, Record<string, unknown>][] = [
    ["未注册的工具", { tools: ["missing_tool"] }],
    ["路径不是 /mcp", { resource: "http://127.0.0.1:18080/other" }],
    ["不是规范写法", { resource: "HTTP://127.0.0.1:18080/mcp" }],
    ["SDK 只放行 localhost 和 127.0.0.1 的 http", { issuer: "http://[::1]:18081" }],
    ["回环以外的 http", { issuer: "http://casdoor.example" }],
  ];
  for (const [name, change] of broken)
    expect(() => app({ ...loaded, oauth: { ...oauth, ...change } }), name).toThrow();
});
