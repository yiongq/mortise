import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import {
  loadMintConfig,
  loadRequestConfig,
  MAX_IDENTITY_FILE_BYTES,
  normalizeHost,
  normalizeOrigin,
} from "../../packages/server/src/config.js";
import { loadJwks } from "../../packages/server/src/jwks.js";
import { authenticateRequest, generateCredential } from "../../packages/server/src/principal.js";
import { IdentityFailure } from "../../packages/server/src/token.js";
import { ec, identityFixture } from "./identity-fixture.js";

const fixture = identityFixture();
afterAll(() => rmSync(fixture.dir, { recursive: true, force: true }));
const registry = { registeredTools: ["read"], systems: ["synthetic"], baseDirectory: fixture.dir };
test("02 验收 1: 配置严格拒绝歧义、未知引用、额外字段和无效服务账号", () => {
  const invalid: Array<(v: any) => void> = [
    (v) => {
      v.unknown = "synthetic-private-unknown";
    },
    (v) => {
      v.version = 99;
    },
    (v) => {
      delete v.allowedHosts;
    },
    (v) => {
      v.integrations[0].id = "";
    },
    (v) => {
      v.integrations[1].id = v.integrations[0].id;
    },
    (v) => {
      v.integrations[1].credentialSha256 = v.integrations[0].credentialSha256;
    },
    (v) => {
      v.integrations[0].credentialSha256 = "A".repeat(64);
    },
    (v) => {
      v.integrations[0].credentialSha256 = "not-a-digest";
    },
    (v) => {
      v.integrations[0].issuers = ["unknown"];
    },
    (v) => {
      v.issuers[1].issuer = v.issuers[0].issuer;
    },
    (v) => {
      v.issuers[0].audience = "";
    },
    (v) => {
      v.issuers[0].jwksFile = "missing-file";
    },
    (v) => {
      v.integrations[0].tools = ["*"];
    },
    (v) => {
      v.integrations[0].tools = ["unknown_tool"];
    },
    (v) => {
      v.integrations[0].tools = ["Read"];
    },
    (v) => {
      v.integrations[0].tools = ["a".repeat(65)];
    },
    (v) => {
      v.integrations[0].tenantIds = ["a".repeat(129)];
    },
    (v) => {
      v.integrations[0].tenantIds = ["bad\0id"];
    },
    (v) => {
      v.integrations[0].tenantIds = ["\ud800"];
    },
    (v) => {
      v.integrations[0].tenantIds = [];
    },
    (v) => {
      v.integrations[0].serviceAccount.tenantId = "tenant-b";
    },
    (v) => {
      v.integrations[0].serviceAccount.userId = "x".repeat(400);
    },
    (v) => {
      v.integrations[0].serviceAccount.rolesBySystem = null;
    },
    (v) => {
      v.integrations[0].serviceAccount.rolesBySystem = JSON.parse('{"__proto__":"member"}');
    },
    (v) => {
      v.integrations[0].serviceAccount.extra = "private";
    },
    (v) => {
      v.allowedHosts = ["user@host"];
    },
    (v) => {
      v.allowedHosts = ["example.test", "example.test:80"];
    },
    (v) => {
      v.allowedOrigins = ["null"];
    },
    (v) => {
      v.allowedOrigins = ["https://example.test/path"];
    },
    (v) => {
      v.approvalBaseUrl = "javascript:alert(1)";
    },
  ];
  for (const mutate of invalid) {
    const raw = structuredClone(fixture.raw);
    mutate(raw);
    expect(() => loadRequestConfig(JSON.stringify(raw), registry)).toThrow(
      "Invalid request configuration.",
    );
  }
  expect(() => loadRequestConfig("{synthetic-private-json", registry)).toThrow(
    "Invalid request configuration.",
  );
  expect(() =>
    loadRequestConfig(JSON.stringify(fixture.raw), {
      ...registry,
      registeredTools: ["read", "read"],
    }),
  ).toThrow();
  expect(() =>
    loadRequestConfig(JSON.stringify(fixture.raw), { ...registry, registeredTools: ["bad-name"] }),
  ).toThrow();
  expect(() =>
    loadRequestConfig(JSON.stringify(fixture.raw), { ...registry, systems: ["系".repeat(43)] }),
  ).toThrow();
  expect(
    loadRequestConfig(JSON.stringify(fixture.raw), {
      ...registry,
      systems: ["系".repeat(42) + "ab"],
    }),
  ).toBeDefined();
  expect(normalizeHost("EXAMPLE.test:80")).toBe("example.test");
  expect(normalizeOrigin("https://EXAMPLE.test:443")).toBe("https://example.test");
});

test("02 验收 1、3: 启动快照、固定长度摘要凭证和重载吊销", () => {
  const old = fixture.load();
  const authorize = (config: typeof old, credential: string) =>
    authenticateRequest(config, { authorization: `Bearer ${credential}` });
  const first = authorize(old, fixture.credential).principal;
  const next = generateCredential();
  expect(Buffer.from(next.credential, "base64url").length).toBeGreaterThanOrEqual(32);
  expect(createHash("sha256").update(next.credential).digest("hex")).toBe(next.credentialSha256);
  fixture.raw.integrations[0].credentialSha256 = next.credentialSha256;
  const fresh = fixture.load();
  expect(authorize(old, fixture.credential).principal).toEqual(first);
  expect(() => authorize(fresh, fixture.credential)).toThrow(IdentityFailure);
  expect(authorize(fresh, next.credential).principal).toEqual(first);
  expect(() => {
    old.integrations[0].serviceAccount!.userId = "replacement";
  }).toThrow();
  expect(() => {
    old.integrations[0].tenantIds.push("other");
  }).toThrow();
  expect(authorize(old, fixture.credential).principal).toEqual(first);
  for (const authorization of [
    undefined,
    "",
    "Basic opaque",
    "Bearer ",
    "Bearer invalid",
    "Bearer a,b",
    ["Bearer a", "Bearer b"],
  ])
    expect(() => authenticateRequest(old, { authorization })).toThrow(IdentityFailure);
  const noService = structuredClone(fixture.raw);
  delete (noService.integrations[0] as Partial<(typeof noService.integrations)[0]>).serviceAccount;
  const config = loadRequestConfig(JSON.stringify(noService), registry);
  expect(() => authenticateRequest(config, { authorization: `Bearer ${next.credential}` })).toThrow(
    IdentityFailure,
  );
});

test("02 验收 1、2: JWKS拒绝私钥、重复kid、非规范坐标、坏曲线及真实弱RSA", () => {
  const publicJwk = { ...ec.publicKey.export({ format: "jwk" }), kid: "ES256" };
  const invalid = [
    { keys: [] },
    { keys: [publicJwk, publicJwk] },
    { keys: [publicJwk], extra: true },
    { keys: [{ ...publicJwk, d: "not-public" }] },
    { keys: [{ ...publicJwk, alg: "RS256" }] },
    { keys: [{ ...publicJwk, crv: "P-384" }] },
    { keys: [{ ...publicJwk, use: "enc" }] },
    { keys: [{ ...publicJwk, key_ops: ["sign"] }] },
    { keys: [{ ...publicJwk, kid: "" }] },
    { keys: [{ ...publicJwk, x: publicJwk.x + "=" }] },
    {
      keys: [
        {
          ...publicJwk,
          x: Buffer.alloc(32).toString("base64url"),
          y: Buffer.alloc(32).toString("base64url"),
        },
      ],
    },
    {
      keys: [
        {
          ...generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey.export({
            format: "jwk",
          }),
          kid: "weak",
        },
      ],
    },
    {
      keys: [
        {
          kty: "RSA",
          kid: "fake-size",
          n: Buffer.concat([Buffer.from([0]), Buffer.alloc(256, 1)]).toString("base64url"),
          e: "AQAB",
        },
      ],
    },
  ];
  for (const jwks of invalid)
    expect(() => loadJwks(JSON.stringify(jwks))).toThrow("Invalid identity public key set.");
  const old = fixture.load();
  writeFileSync(join(fixture.dir, "jwks.json"), "synthetic-private-bad-keyset");
  expect(old.issuers[0].jwks.keys).toHaveLength(2);
  expect(() => fixture.load()).toThrow("Invalid request configuration.");
});

test("04 验收 9: 身份配置和 JWKS 文件最多读 1 MiB，恰好 1 MiB 照常加载，多一个字节就拒绝", () => {
  const dir = mkdtempSync(join(tmpdir(), "mortise-identity-size-"));
  const configFile = join(dir, "identity.json");
  const jwksFile = join(dir, "jwks.json");
  // The fixture's own jwks.json is overwritten by the case before; use the key set itself.
  const jwks = JSON.stringify(fixture.jwks);
  const padded = (text: string | Buffer, size: number) =>
    Buffer.concat([Buffer.from(text), Buffer.alloc(size - Buffer.byteLength(text), " ")]);
  try {
    const identity = JSON.stringify(fixture.raw);
    writeFileSync(jwksFile, jwks);
    writeFileSync(configFile, padded(identity, MAX_IDENTITY_FILE_BYTES));
    expect(loadMintConfig(configFile).integrations).toHaveLength(2);
    writeFileSync(configFile, padded(identity, MAX_IDENTITY_FILE_BYTES + 1));
    expect(() => loadMintConfig(configFile)).toThrow("Invalid signing configuration.");
    writeFileSync(configFile, identity);
    writeFileSync(jwksFile, padded(jwks, MAX_IDENTITY_FILE_BYTES));
    expect(loadMintConfig(configFile).issuers[0]!.jwks.keys).toHaveLength(2);
    writeFileSync(jwksFile, padded(jwks, MAX_IDENTITY_FILE_BYTES + 1));
    expect(() => loadMintConfig(configFile)).toThrow("Invalid signing configuration.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
