import { createPublicKey, sign, verify } from "node:crypto";
import { rmSync } from "node:fs";
import { afterAll, expect, test } from "vitest";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { actorUserId, decodeBase64url, serviceUserId } from "../../packages/server/src/identity.js";
import { authenticateRequest } from "../../packages/server/src/principal.js";
import {
  IdentityFailure,
  mintIdentityTokenEs256,
  ROLES_CLAIM,
  TENANT_CLAIM,
  verifyIdentityTokenJwks,
} from "../../packages/server/src/token.js";
import { claims, clock, ec, identityFixture, signed } from "./identity-fixture.js";

const fixture = identityFixture();
afterAll(() => rmSync(fixture.dir, { recursive: true, force: true }));
const config = fixture.load();
const integration = config.integrations[0];
function status(token: string, now = clock) {
  try {
    verifyIdentityTokenJwks(config, integration, token, now);
    return 200;
  } catch (error) {
    return error instanceof IdentityFailure ? error.status : 500;
  }
}

test("02 验收 2: 独立ES256/RS256签名及D23固定向量通过", () => {
  for (const alg of ["ES256", "RS256"] as const) {
    expect(verifyIdentityTokenJwks(config, integration, signed(claims(), {}, alg), clock)).toEqual({
      tenantId: "tenant-a",
      userId: "actor:WyJpc3N1ZXItYSIsInVzZXIiXQ",
      role: "member",
      via: "integration-a",
    });
  }
  const token = mintIdentityTokenEs256(
    config,
    ec.privateKey.export({ format: "pem", type: "pkcs8" }),
    "ES256",
    claims(),
    clock,
  );
  const [h, p, s] = token.split(".");
  expect(
    verify(
      "sha256",
      Buffer.from(`${h}.${p}`),
      {
        key: createPublicKey(ec.privateKey),
        dsaEncoding: "ieee-p1363",
      },
      Buffer.from(s, "base64url"),
    ),
  ).toBe(true);
  expect(status(token)).toBe(200);
});

test("02 验收 2: 必填声明及类型严格，角色表不得默默回落", () => {
  for (const field of [
    "iss",
    "aud",
    "sub",
    "iat",
    "exp",
    "jti",
    "client_id",
    TENANT_CLAIM,
    "urn:mortise:role",
  ]) {
    const value: Record<string, unknown> = { ...claims() };
    delete value[field];
    expect(status(signed(value)), field).toBe(401);
    expect(status(signed({ ...claims(), [field]: null })), field).toBe(401);
  }
  for (const value of [
    [],
    null,
    "role",
    { system: "" },
    { "": "member" },
    { system: 1 },
    JSON.parse('{"__proto__":"member"}'),
    { constructor: "member" },
    { prototype: "member" },
  ])
    expect(status(signed(claims({ [ROLES_CLAIM]: value })))).toBe(401);
  expect(
    verifyIdentityTokenJwks(
      config,
      integration,
      signed(claims({ [ROLES_CLAIM]: { synthetic: "reviewer" } })),
      clock,
    ).rolesBySystem,
  ).toEqual({ synthetic: "reviewer" });
  for (const value of ["", ["mortise"], 1])
    expect(status(signed(claims({ aud: value })))).toBe(401);
});

test("02 验收 2: 临界秒、未来宽限和一小时上限不被放宽", () => {
  expect(status(signed(), clock + 899)).toBe(200);
  expect(status(signed(), clock + 900)).toBe(401);
  expect(status(signed(claims({ iat: clock + 30, exp: clock + 3600, nbf: clock + 30 })))).toBe(200);
  expect(status(signed(claims({ iat: clock - 3600 + 1, exp: clock + 1 })))).toBe(200);
  for (const override of [
    { iat: clock + 31, exp: clock + 900 },
    { nbf: clock + 31 },
    { nbf: clock - 1 },
    { nbf: clock + 901 },
    { iat: clock + 0.5 },
    { exp: clock + 0.5 },
    { nbf: clock + 0.5 },
    { iat: Number.MAX_SAFE_INTEGER + 1 },
    { exp: Number.MAX_SAFE_INTEGER + 1 },
    { exp: clock },
    { exp: clock - 1 },
    { exp: clock + 3601 },
  ])
    expect(status(signed(claims(override)))).toBe(401);
});

test("02 验收 2、3: 签名或绑定失败401，签名有效且越租户才403", () => {
  for (const override of [{ iss: "untrusted" }, { aud: "other" }, { client_id: "integration-b" }])
    expect(status(signed(claims(override)))).toBe(401);
  expect(status(signed(claims({ [TENANT_CLAIM]: "tenant-b" })))).toBe(403);
  const badTenant = signed(claims({ [TENANT_CLAIM]: "tenant-b" }));
  const [h, p, s] = badTenant.split(".");
  const bytes = Buffer.from(s, "base64url");
  bytes[0] ^= 1;
  expect(status(`${h}.${p}.${bytes.toString("base64url")}`)).toBe(401);
  for (const header of [
    { alg: "none" },
    { alg: "HS256" },
    { alg: "RS256" },
    { alg: "unknown" },
    { kid: "unknown" },
    { kid: "" },
    { typ: "JWT" },
    { typ: null },
    { crit: ["extension"] },
    { zip: "DEF" },
    { b64: false },
  ])
    expect(status(signed(claims(), header))).toBe(401);
});

test("02 验收 2: 严格三段、规范base64url、UTF8与JSON对象", () => {
  const token = signed();
  const parts = token.split(".");
  for (const malformed of [
    "",
    token + ".extra",
    parts.slice(0, 2).join("."),
    "." + parts.slice(1).join("."),
    token + "=",
    token + "\n",
    token.replace(".", "=."),
    token.replace(".", " ."),
    "x".repeat(8193),
    "a.a.a",
  ])
    expect(status(malformed)).toBe(401);
  expect(() => decodeBase64url("Zh")).toThrow();
  for (const value of [[], null, 1, "text", Buffer.from([0xc0, 0x80]), Buffer.from("{bad-json")])
    expect(status(signed(value))).toBe(401);
  const h = Buffer.from("[]").toString("base64url");
  const body = parts[1];
  const signature = sign("sha256", Buffer.from(`${h}.${body}`), {
    key: ec.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  expect(status(`${h}.${body}.${signature.toString("base64url")}`)).toBe(401);
  const der = sign("sha256", Buffer.from(parts.slice(0, 2).join(".")), ec.privateKey);
  expect(status(`${parts[0]}.${parts[1]}.${der.toString("base64url")}`)).toBe(401);
});

test("02 验收 2: 非规范段重新真实签名仍拒绝，非法UTF8不能替换后授权", () => {
  const independentSign = (h: string, p: string) => {
    const signature = sign("sha256", Buffer.from(`${h}.${p}`), {
      key: ec.privateKey,
      dsaEncoding: "ieee-p1363",
    });
    expect(
      verify(
        "sha256",
        Buffer.from(`${h}.${p}`),
        { key: ec.publicKey, dsaEncoding: "ieee-p1363" },
        signature,
      ),
    ).toBe(true);
    return `${h}.${p}.${signature.toString("base64url")}`;
  };
  const [h, p] = signed().split(".");
  for (const [header, payload] of [
    [h + "=", p],
    [h, p + "="],
    [h + " ", p],
    [h, p + "\n"],
  ])
    expect(status(independentSign(header, payload))).toBe(401);
  const withUnusedBit = (json: string) => {
    let raw = json;
    while (Buffer.byteLength(raw) % 3 === 0) raw += " ";
    const canonical = Buffer.from(raw).toString("base64url");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const changed = canonical.slice(0, -1) + alphabet[alphabet.indexOf(canonical.at(-1)!) | 1];
    // Same decoded bytes, so permissive base64url parsing would otherwise authenticate.
    expect(Buffer.from(changed, "base64url").equals(Buffer.from(canonical, "base64url"))).toBe(
      true,
    );
    return changed;
  };
  const headerJson = JSON.stringify({ alg: "ES256", typ: "mortise-actor+jwt", kid: "ES256" });
  expect(status(independentSign(withUnusedBit(headerJson), p))).toBe(401);
  const nonCanonicalPayload = withUnusedBit(JSON.stringify(claims()));
  expect(status(independentSign(h, nonCanonicalPayload))).toBe(401);
  const invalidUtf8 = (json: string) => {
    const [before, after] = json.split("MALFORMED_UTF8");
    return Buffer.concat([
      Buffer.from(before),
      Buffer.from([0xc0, 0x80]),
      Buffer.from(after),
    ]).toString("base64url");
  };
  expect(
    status(independentSign(h, invalidUtf8(JSON.stringify(claims({ sub: "MALFORMED_UTF8" }))))),
  ).toBe(401);
  expect(
    status(
      independentSign(
        invalidUtf8(
          JSON.stringify({
            alg: "ES256",
            typ: "mortise-actor+jwt",
            kid: "ES256",
            extra: "MALFORMED_UTF8",
          }),
        ),
        p,
      ),
    ),
  ).toBe(401);
});

test("02 验收 2: 8192字节合法签名令牌可用，8193字节合法签名令牌拒绝", () => {
  function tokenAtBytes(target: number) {
    for (let pad = 0; pad < 3; pad++) {
      for (let length = Math.floor(target * 0.75) - 600; length < target * 0.75; length++) {
        const header = {
          alg: "ES256",
          typ: "mortise-actor+jwt",
          kid: "ES256",
          pad: "x".repeat(pad),
        };
        const payload = claims({ jti: "x".repeat(length) });
        const estimated =
          Buffer.from(JSON.stringify(header)).toString("base64url").length +
          Buffer.from(JSON.stringify(payload)).toString("base64url").length +
          88;
        if (estimated === target) return signed(payload, { pad: header.pad });
      }
    }
    throw new Error("Unable to construct boundary token.");
  }
  const maximum = tokenAtBytes(8192);
  const excessive = tokenAtBytes(8193);
  expect(Buffer.byteLength(maximum)).toBe(8192);
  expect(Buffer.byteLength(excessive)).toBe(8193);
  expect(status(maximum)).toBe(200);
  expect(status(excessive)).toBe(401);
});

test("02 验收 2、3: 重复JSON键只按单次解析的最后值完成绑定", () => {
  const raw = JSON.stringify(claims()).replace(
    '"client_id":"integration-a"',
    '"client_id":"integration-b","client_id":"integration-a"',
  );
  expect(status(signed(Buffer.from(raw)))).toBe(200);
  expect(
    status(
      signed(
        Buffer.from(raw.replace('"client_id":"integration-a"', '"client_id":"integration-b"')),
      ),
    ),
  ).toBe(401);
});

test("02 验收 2: 映射后512字节边界覆盖长sub、非ASCII签发方及128字节租户", () => {
  for (const [issuer, sub] of [
    ["i", "x".repeat(371)],
    ["发".repeat(50), "x".repeat(222)],
  ]) {
    const raw = structuredClone(fixture.raw);
    raw.issuers[0].issuer = issuer;
    raw.integrations[0].issuers = [issuer];
    raw.integrations[1].issuers = [issuer];
    const tenant = "租".repeat(42) + "ab";
    raw.integrations[0].tenantIds = [tenant];
    raw.integrations[0].serviceAccount.tenantId = tenant;
    const local = loadRequestConfig(JSON.stringify(raw), {
      registeredTools: ["read"],
      systems: ["s"],
      baseDirectory: fixture.dir,
    });
    const good = claims({ iss: issuer, sub, [TENANT_CLAIM]: tenant });
    expect(Buffer.byteLength(actorUserId(issuer, sub))).toBe(512);
    expect(
      verifyIdentityTokenJwks(local, local.integrations[0], signed(good), clock).tenantId,
    ).toBe(tenant);
    expect(() =>
      verifyIdentityTokenJwks(
        local,
        local.integrations[0],
        signed({ ...good, sub: sub + "x" }),
        clock,
      ),
    ).toThrow(IdentityFailure);
    expect(() =>
      mintIdentityTokenEs256(
        local,
        ec.privateKey.export({ format: "pem", type: "pkcs8" }),
        "ES256",
        { ...good, sub: sub + "x" },
        clock,
      ),
    ).toThrow();
    expect(() =>
      verifyIdentityTokenJwks(
        local,
        local.integrations[0],
        signed({ ...good, [TENANT_CLAIM]: tenant + "x" }),
        clock,
      ),
    ).toThrow(IdentityFailure);
  }
  for (const sub of ["bad\0name", "\ud800", "\udc00"])
    expect(status(signed(claims({ sub })))).toBe(401);
  expect(Buffer.byteLength(serviceUserId("a", "x".repeat(370)))).toBe(512);
  expect(() => serviceUserId("a", "x".repeat(371))).toThrow();
});

test("02 验收 3: 服务账号只在解析空值回退，坏令牌永不降级且每次新建Principal", () => {
  const auth = (actorToken?: string | string[]) =>
    authenticateRequest(
      config,
      {
        authorization: `Bearer ${fixture.credential}`,
        actorToken,
      },
      clock,
    );
  expect(auth().principal.userId).toBe("service:WyJpbnRlZ3JhdGlvbi1hIiwidXNlciJd");
  expect(auth("").principal.userId).toBe("service:WyJpbnRlZ3JhdGlvbi1hIiwidXNlciJd");
  for (const value of [" ", "{{actor}}", "bad-token", [signed(), signed()]])
    expect(() => auth(value)).toThrow(IdentityFailure);
  const first = auth(signed()).principal;
  first.userId = "changed";
  expect(auth(signed()).principal.userId).toBe("actor:WyJpc3N1ZXItYSIsInVzZXIiXQ");
  expect(auth(signed(claims({ iss: "issuer-b" }))).principal.userId).not.toBe(
    auth(signed()).principal.userId,
  );
  expect(auth(signed(claims({ jti: "new-jti", exp: clock + 1000 }))).principal.userId).toBe(
    auth(signed()).principal.userId,
  );
  expect(auth().principal.userId).not.toBe(auth(signed()).principal.userId);
});
