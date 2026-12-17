import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import { mcpConsentFixture } from "./mcp-consent-fixture.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let appPool: Pool;
let fixture: ReturnType<typeof mcpConsentFixture>;
let request: ReturnType<ReturnType<typeof mcpConsentFixture>["start"]>;

beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  appPool = new Pool({ ...installed.configs.mortise_app, max: 8 });
  fixture = mcpConsentFixture(appPool);
  request = fixture.start();
});

beforeEach(async () => {
  await admin.query("DELETE FROM mortise.oauth_clients");
});

afterAll(async () => {
  await fixture?.close();
  await appPool?.end();
  await admin?.end();
  await installed?.cleanup();
});

const defaultMetadata = {
  client_name: "Synthetic MCP client",
  redirect_uris: ["https://client.example.test/callback"],
};

function register(
  metadata: Record<string, unknown> = defaultMetadata,
  body = JSON.stringify(metadata),
) {
  return request("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

async function registerClient(metadata = defaultMetadata): Promise<string> {
  const response = await register(metadata);
  expect(response.status).toBe(201);
  const body = await response.json();
  expect(body.client_id).toEqual(expect.any(String));
  expect(body.client_id).not.toBe("");
  expect(body).not.toHaveProperty("client_secret");
  return body.client_id;
}

async function clientCount(): Promise<number> {
  const result = await admin.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM mortise.oauth_clients",
  );
  return result.rows[0].count;
}

async function contendForLastSlot() {
  // Warm separate database connections so that establishing a connection does not
  // serialize the first registration ahead of the others.
  await Promise.all(Array.from({ length: 8 }, () => appPool.query("SELECT 1")));
  const responses = await Promise.all(Array.from({ length: 8 }, () => register()));
  expect(responses.map((response) => response.status).sort()).toEqual([
    201, 429, 429, 429, 429, 429, 429, 429,
  ]);
}

test("mcp-consent 验收 2: 无需登录，按 Unicode 字符计数，只注册公开客户端", async () => {
  const first = await registerClient({
    client_name: "🧪".repeat(100),
    redirect_uris: [
      "https://client.example.test/callback?x=1",
      "http://127.0.0.1:3210/callback",
      "http://localhost:3210/callback",
      "http://[::1]:3210/callback",
      "https://other-client.example.test/callback",
    ],
  });
  const response = await register({
    ...defaultMetadata,
    client_name: "a",
    token_endpoint_auth_method: "none",
    client_id: "untrusted-id-from-request",
    client_secret: "untrusted-secret-from-request",
    grant_types: ["unrecognized-field-value"],
  });
  expect(response.status).toBe(201);
  const { client_id: second, ...otherFields } = await response.json();
  expect(second).toEqual(expect.any(String));
  expect(second).not.toBe("");
  expect(second).not.toBe(first);
  expect(second).not.toBe("untrusted-id-from-request");
  expect(otherFields).not.toHaveProperty("client_secret");
  expect(await clientCount()).toBe(2);
});

test("mcp-consent 验收 2: 非法跳回地址和客户端资料返回 RFC 7591 错误", async () => {
  for (const uri of [
    "http://client.example.test/callback",
    "http://localhost.example.test/callback",
    "http://127.0.0.2:3210/callback",
    "http://127.1:3210/callback",
    "ftp://client.example.test/callback",
    "https://client.example.test/callback#fragment",
    "https://client.example.test/callback#",
    "http://[::1]:3210/callback#fragment",
    "/callback",
  ]) {
    // A valid entry must not make an invalid entry in the same list acceptable.
    const response = await register({
      ...defaultMetadata,
      redirect_uris: [...defaultMetadata.redirect_uris, uri],
    });
    expect(response.status, uri).toBe(400);
    expect(await response.json(), uri).toMatchObject({ error: "invalid_redirect_uri" });
  }

  for (const [label, metadata] of [
    ["缺少地址", { client_name: defaultMetadata.client_name }],
    ["没有地址", { ...defaultMetadata, redirect_uris: [] }],
    [
      "六个地址",
      {
        ...defaultMetadata,
        redirect_uris: Array.from(
          { length: 6 },
          (_, i) => `https://client.example.test/callback/${i}`,
        ),
      },
    ],
    ["空名字", { ...defaultMetadata, client_name: "" }],
    ["101 个字符", { ...defaultMetadata, client_name: "🧪".repeat(101) }],
    ["不支持的认证方式", { ...defaultMetadata, token_endpoint_auth_method: "client_secret_basic" }],
  ] as const) {
    const response = await register(metadata);
    expect(response.status, label).toBe(400);
    expect(await response.json(), label).toMatchObject({ error: "invalid_client_metadata" });
  }
  expect(await clientCount()).toBe(0);
});

test("mcp-consent 验收 2: 请求体按 UTF-8 字节限到 16 KiB", async () => {
  const empty = JSON.stringify({ ...defaultMetadata, ignored: "" });
  const exact = JSON.stringify({
    ...defaultMetadata,
    ignored: "x".repeat(16_384 - Buffer.byteLength(empty)),
  });
  expect(Buffer.byteLength(exact)).toBe(16_384);
  expect((await register(defaultMetadata, exact)).status).toBe(201);
  const oversizedByOne = exact + " ";
  expect(Buffer.byteLength(oversizedByOne)).toBe(16_385);
  expect((await register(defaultMetadata, oversizedByOne)).status).toBe(413);
  const oversizedUtf8 = JSON.stringify({ ...defaultMetadata, ignored: "界".repeat(6000) });
  expect((await register(defaultMetadata, oversizedUtf8)).status).toBe(413);
  expect(await clientCount()).toBe(1);
});

test("mcp-consent 验收 2: 60 分钟滑动窗口同时计入已授权和未授权的注册", async () => {
  const old = await registerClient();
  await admin.query(
    "UPDATE mortise.oauth_clients SET created_at = now() - interval '61 minutes' WHERE id = $1",
    [old],
  );
  // This flow starts at 59 in-window registrations and 60 total stored registrations.
  const recent = await registerClient();
  for (let i = 0; i < 58; i++) await registerClient();
  await admin.query("UPDATE mortise.oauth_clients SET authorized_at = now() WHERE id = $1", [
    recent,
  ]);
  await contendForLastSlot();
  expect(await clientCount()).toBe(61);

  await admin.query(
    "UPDATE mortise.oauth_clients SET created_at = now() - interval '61 minutes' WHERE id = $1",
    [recent],
  );
  await registerClient();
  expect((await register()).status).toBe(429);
  expect(await clientCount()).toBe(62);
});

test("mcp-consent 验收 2: 500 个未授权的容量上限在并发下仍然成立", async () => {
  const authorized = await registerClient();
  await admin.query("UPDATE mortise.oauth_clients SET authorized_at = now() WHERE id = $1", [
    authorized,
  ]);
  // Make each batch fall outside the hourly window while it still counts as pending.
  for (let offset = 0; offset < 499; offset += 50) {
    await admin.query("UPDATE mortise.oauth_clients SET created_at = now() - interval '2 hours'");
    for (let i = offset; i < Math.min(offset + 50, 499); i++) await registerClient();
  }
  await admin.query("UPDATE mortise.oauth_clients SET created_at = now() - interval '2 hours'");
  await contendForLastSlot();
  expect((await register()).status).toBe(429);
  expect(await clientCount()).toBe(501);
});

test("mcp-consent 验收 2: 注册的限量和过期删除", async () => {
  const expired = await registerClient();
  const withinDay = await registerClient();
  const previouslyAuthorized = await registerClient();
  await admin.query(
    "UPDATE mortise.oauth_clients SET created_at = now() - interval '24 hours 1 minute' WHERE id = $1",
    [expired],
  );
  await admin.query(
    "UPDATE mortise.oauth_clients SET created_at = now() - interval '23 hours 55 minutes' WHERE id = $1",
    [withinDay],
  );
  await admin.query(
    `UPDATE mortise.oauth_clients
      SET created_at = now() - interval '48 hours', authorized_at = now() - interval '36 hours'
      WHERE id = $1`,
    [previouslyAuthorized],
  );

  // 旧代码没有注册模块，单元门禁检查全项目类型时不应依赖它。
  const { cleanupOAuthClients } = await vi.importActual<{
    cleanupOAuthClients(pool: Pool): Promise<void>;
  }>("../../packages/server/src/oauth-registration.js");
  await cleanupOAuthClients(installed.pools.mortise_worker);

  const query = new URLSearchParams({
    client_id: expired,
    redirect_uri: defaultMetadata.redirect_uris[0],
    state: "test",
    resource: "https://mortise.example.test/mcp",
    response_type: "code",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
  });
  const response = await request("/oauth/authorize?" + query);
  expect(response.status).toBe(400);
  expect(response.headers.has("location")).toBe(false);
  const remaining = await admin.query<{ id: string }>("SELECT id FROM mortise.oauth_clients");
  expect(remaining.rows.map(({ id }) => id).sort()).toEqual(
    [withinDay, previouslyAuthorized].sort(),
  );
});

test("mcp-consent 验收 2: 注册表只能由限定的角色在注册空间访问", async () => {
  const id = await registerClient();
  const registry = "mortise:oauth:registry";
  const table = "mortise.oauth_clients";
  const worker = installed.pools.mortise_worker;
  await withTenantTx(appPool, "ordinary-tenant", async (client) => {
    expect((await client.query("SELECT id FROM mortise.oauth_clients")).rows).toEqual([]);
  });
  await withTenantTx(appPool, registry, async (client) => {
    expect((await client.query("SELECT id FROM mortise.oauth_clients")).rows).toEqual([{ id }]);
  });
  await expect(
    withTenantTx(appPool, registry, (client) =>
      client.query("UPDATE mortise.oauth_clients SET created_at = now() WHERE id = $1", [id]),
    ),
  ).rejects.toMatchObject({ code: "42501" });
  await withTenantTx(worker, registry, async (client) => {
    expect((await client.query("DELETE FROM mortise.oauth_clients")).rowCount).toBe(0);
  });

  for (const [role, tableGrants, columnGrants] of [
    ["mortise_app", ["SELECT", "INSERT"], ["UPDATE:authorized_at"]],
    ["mortise_worker", ["DELETE"], ["SELECT:created_at", "SELECT:authorized_at"]],
    ["mortise_importer", [], []],
  ] as const) {
    await expectPermissions(table, role, tableGrants, columnGrants);
  }
});

test("mcp-consent 验收 8、11、13: 授权与凭据表强制租户隔离，只给服务所需的列权限", async () => {
  for (const [name, columns] of [
    [
      "oauth_grants",
      ["principal", "encrypted_refresh", "checked_at", "last_used_at", "revoked_at"],
    ],
    ["oauth_authorization_codes", ["consumed_at"]],
    ["oauth_refresh_tokens", ["consumed_at"]],
    ["oauth_personal_tokens", []],
  ] as const) {
    const table = "mortise." + name;
    const policy = await admin.query(
      "SELECT relrowsecurity AND relforcerowsecurity AS enforced FROM pg_class WHERE oid=$1::regclass",
      [table],
    );
    expect(policy.rows).toEqual([{ enforced: true }]);
    await expectPermissions(
      table,
      "mortise_app",
      ["INSERT", "SELECT"],
      columns.map((c) => "UPDATE:" + c),
    );
    for (const role of ["mortise_worker", "mortise_importer"])
      await expectPermissions(table, role, [], []);
  }
});

async function expectPermissions(
  table: string,
  role: string,
  tableGrants: readonly string[],
  columnGrants: readonly string[],
) {
  const grants = await admin.query<{ privilege: string }>(
    `SELECT privilege
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'])
        AS p(privilege)
        WHERE has_table_privilege($1::name, $2::regclass, privilege)
        ORDER BY privilege`,
    [role, table],
  );
  expect(grants.rows.map((row) => row.privilege)).toEqual([...tableGrants].sort());
  const columns = await admin.query<{ column_grant: string }>(
    `SELECT privilege || ':' || attname AS column_grant
        FROM pg_attribute
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) AS p(privilege)
        WHERE attrelid = $2::regclass AND attnum > 0 AND NOT attisdropped
          AND has_column_privilege($1::name, $2::regclass, attnum, privilege)
          AND NOT has_table_privilege($1::name, $2::regclass, privilege)
        ORDER BY 1`,
    [role, table],
  );
  expect(columns.rows.map((row) => row.column_grant)).toEqual([...columnGrants].sort());
}
