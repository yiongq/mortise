import { afterAll, expect, test } from "vitest";
import { Pool } from "../../packages/core/test/postgres.js";
import { ISSUER } from "./oauth-fixture.js";
import { mcpConsentFixture, mcpConsentOrigin } from "./mcp-consent-fixture.js";

// Discovery and the unauthenticated challenge need no database connection.
const pool = new Pool({
  connectionString: "postgresql://synthetic@127.0.0.1:1/synthetic",
  connectionTimeoutMillis: 1000,
});
const fixture = mcpConsentFixture(pool);
afterAll(async () => {
  await fixture.close();
  await pool.end();
});

const protectedResourcePath = "/.well-known/oauth-protected-resource/mcp";
const authorizationServerPath = "/.well-known/oauth-authorization-server";

test("mcp-consent 验收 1: 发现和元数据", async () => {
  const request = fixture.start();
  const missing = await request("/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  expect(missing.status).toBe(401);
  const challenge = missing.headers.get("www-authenticate");
  expect(challenge).toMatch(/^Bearer\b/i);
  expect(challenge).toContain(`resource_metadata="${mcpConsentOrigin}${protectedResourcePath}"`);

  const resource = await request(protectedResourcePath);
  expect(resource.status).toBe(200);
  expect(await resource.json()).toMatchObject({
    resource: `${mcpConsentOrigin}/mcp`,
    authorization_servers: [mcpConsentOrigin],
  });

  const metadata = await request(authorizationServerPath);
  expect(metadata.status).toBe(200);
  const body = await metadata.json();
  expect(body).toMatchObject({
    issuer: mcpConsentOrigin,
    registration_endpoint: `${mcpConsentOrigin}/oauth/register`,
    authorization_endpoint: `${mcpConsentOrigin}/oauth/authorize`,
    token_endpoint: `${mcpConsentOrigin}/oauth/token`,
    code_challenge_methods_supported: ["S256"],
  });
  expect(body).not.toHaveProperty("client_id_metadata_document_supported");
  expect(body.grant_types_supported).toHaveLength(2);
  expect(body.grant_types_supported).toEqual(
    expect.arrayContaining(["authorization_code", "refresh_token"]),
  );
  expect(body).not.toHaveProperty("device_authorization_endpoint");
});

test("mcp-consent 验收 1: 旧配置仍发现 Casdoor", async () => {
  const request = fixture.start(false);
  const resource = await request(protectedResourcePath);
  expect(resource.status).toBe(200);
  expect(await resource.json()).toMatchObject({
    resource: `${mcpConsentOrigin}/mcp`,
    authorization_servers: [ISSUER],
  });
  expect((await request(authorizationServerPath)).status).toBe(404);
});

test("mcp-consent 验收 13: 个人令牌名单只能含已注册的读工具，可以为空", () => {
  for (const name of ["demo_write", "mortise_approval_status", "absent"])
    expect(() => fixture.start(true, [name])).toThrow();
  expect(() => fixture.start(true, [])).not.toThrow();
});
