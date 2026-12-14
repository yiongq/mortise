import { rmSync } from "node:fs";
import { afterAll, expect, test } from "vitest";
import { actorUserId } from "../../packages/server/src/identity.js";
import {
  IdentityFailure,
  InsufficientScope,
  verifyOAuthAccessToken,
} from "../../packages/server/src/token.js";
import {
  accessClaims,
  accessHeader,
  CLIENT_A,
  CLIENT_B,
  casdoorRole,
  casdoorSign,
  clock,
  idClaims,
  ISSUER,
  keys,
  ORG_A,
  ORG_B,
  oauthFixture,
  refreshClaims,
  refreshHeader,
  RESOURCE,
  signSegments,
  SUB_A,
  SUB_B,
  WEB_A,
} from "./oauth-fixture.js";

const fixture = oauthFixture();
afterAll(() => rmSync(fixture.dir, { recursive: true, force: true }));
const oauth = fixture.load().oauth!;

function result(token: string, now = clock): string {
  try {
    verifyOAuthAccessToken(oauth, token, now);
    return "ok";
  } catch (error) {
    if (error instanceof InsufficientScope) return "403 insufficient_scope";
    return error instanceof IdentityFailure ? String(error.status) : "crash";
  }
}
/** What a caller can observe of a failure, the stack aside. */
function observed(token: string, now = clock): string {
  try {
    verifyOAuthAccessToken(oauth, token, now);
    return "ok";
  } catch (error) {
    const e = error as IdentityFailure;
    return JSON.stringify({
      type: e.constructor.name,
      status: e.status,
      message: e.message,
      own: Object.keys(e),
      cause: e.cause,
    });
  }
}

// A case is data: a name, changes shared by the control and the rejected token, and the one
// change only the rejected token gets. check() first requires the control to pass, so that one
// change is what gets the token rejected.
// "signer" signs with that key and names it in the header: kid, and alg by key type.
type Part = "claims" | "header" | "key" | "now" | "signer";
type Change = readonly [Part, string, unknown];
type Case = readonly [name: string, common: readonly Change[], change: Change, expected: string];
const REMOVE = Symbol("remove");
interface Spec {
  claims: Record<string, unknown>;
  header: Record<string, unknown>;
  key: string;
  now: number;
}
const base = (): Spec => ({
  claims: accessClaims(),
  header: accessHeader(),
  key: "cert-demo-org",
  now: clock,
});
function apply(spec: Spec, [part, name, value]: Change): Spec {
  const next = {
    ...spec,
    claims: structuredClone(spec.claims),
    header: structuredClone(spec.header),
  };
  if (part === "key") return { ...next, key: value as string };
  if (part === "signer") {
    const kid = value as string;
    const alg = keys[kid].privateKey.asymmetricKeyType === "ec" ? "ES256" : "RS256";
    return { ...next, key: kid, header: { ...next.header, kid, alg } };
  }
  if (part === "now") return { ...next, now: value as number };
  if (value === REMOVE) delete next[part][name];
  else next[part][name] = value;
  return next;
}
const tokenOf = (spec: Spec) => casdoorSign(spec.claims, spec.header, spec.key);
const outcome = (spec: Spec) => result(tokenOf(spec), spec.now);
const build = (changes: readonly Change[]) => changes.reduce(apply, base());
function check(cases: readonly Case[]) {
  for (const [name, common, change, expected] of cases) {
    const control = build(common);
    expect(outcome(control), `${name}（对照）`).toBe("ok");
    expect(outcome(apply(control, change)), name).toBe(expected);
  }
}
const orgBToken: Change[] = [
  ["claims", "owner", ORG_B],
  ["claims", "azp", CLIENT_B],
  ["claims", "sub", SUB_B],
  ["claims", "roles", [casdoorRole(ORG_B, "employee")]],
  ["header", "kid", "cert-demo-org-b"],
  ["key", "", "cert-demo-org-b"],
];

test("12 验收 11: 合法令牌映射成 Principal，userId 由 iss 和 sub 算、租户和角色来自配置、via 是 oauth.id", () => {
  const token = casdoorSign(accessClaims());
  const verified = verifyOAuthAccessToken(oauth, token, clock);
  expect(verified).toEqual({
    principal: {
      tenantId: "tenant-casdoor-a",
      userId: actorUserId(ISSUER, SUB_A),
      role: "member",
      via: "casdoor-mcp",
    },
    expiresAt: clock + 900,
    scope: ["openid", "mortise.mcp"],
  });
  expect(Object.isFrozen(verified.scope)).toBe(true);
  // Neither the token nor its signature segment is carried into the result.
  const text = JSON.stringify(verified);
  expect(text).not.toContain(token);
  expect(text).not.toContain(token.split(".")[2]);
  // Each call builds a fresh Principal.
  verified.principal.userId = "changed";
  expect(verifyOAuthAccessToken(oauth, token, clock).principal.userId).toBe(
    actorUserId(ISSUER, SUB_A),
  );
  const b = build(orgBToken);
  expect(verifyOAuthAccessToken(oauth, tokenOf(b), clock).principal).toEqual({
    tenantId: "tenant-casdoor-b",
    userId: actorUserId(ISSUER, SUB_B),
    role: "member",
    via: "casdoor-mcp",
  });
  // Organization A's second kid is an EC key: 02's loader also takes ES256 (not seen in P1).
  expect(outcome(build([["signer", "", "cert-ec"]]))).toBe("ok");
});

test("feishu-login 验收 6: 令牌带来的姓名、邮箱、手机号不进 Principal", () => {
  // 上线模板让 Casdoor 不发这几项；这里假设它发了，解出来的身份也只能有编号。整库导出那一半在 oauth-web.pg.test.ts。
  const pii = {
    name: "synthetic-pii-name",
    displayName: "synthetic-pii-display",
    email: "synthetic-pii@example.invalid",
    phone_number: "+10000000000",
  };
  const verified = verifyOAuthAccessToken(oauth, casdoorSign({ ...accessClaims(), ...pii }), clock);
  expect(verified.principal).toEqual({
    tenantId: "tenant-casdoor-a",
    userId: actorUserId(ISSUER, SUB_A),
    role: "member",
    via: "casdoor-mcp",
  });
  const text = JSON.stringify(verified);
  for (const value of Object.values(pii)) expect(text).not.toContain(value);
});

test("12 验收 5: aud 不是本资源、是 client id、是两项数组都拒", () => {
  check([
    ["aud 是字符串形式的本资源也认", [], ["claims", "aud", RESOURCE], "ok"],
    ["aud 是别的资源", [], ["claims", "aud", ["http://127.0.0.1:18080/other"]], "401"],
    ["aud 是别的资源的字符串", [], ["claims", "aud", "http://127.0.0.1:18082/mcp"], "401"],
    ["aud 多一个结尾斜杠", [], ["claims", "aud", [`${RESOURCE}/`]], "401"],
    ["aud 主机写法不同", [], ["claims", "aud", ["http://localhost:18080/mcp"]], "401"],
    ["aud 是 Casdoor 的 client id", [], ["claims", "aud", [CLIENT_A]], "401"],
    ["aud 是 client id 字符串", [], ["claims", "aud", CLIENT_A], "401"],
    [
      "aud 是含本资源的两项数组",
      [],
      ["claims", "aud", [RESOURCE, "http://127.0.0.1:18082/mcp"]],
      "401",
    ],
    ["aud 是本资源重复两次", [], ["claims", "aud", [RESOURCE, RESOURCE]], "401"],
    ["aud 是空数组", [], ["claims", "aud", []], "401"],
    ["没有 aud", [], ["claims", "aud", REMOVE], "401"],
  ]);
});

test("12 验收 6: 刷新令牌、ID 令牌、带 act 或 cnf 的令牌被拒", () => {
  check([
    // A refresh token with a kid is, except for tokenType, the valid access token item for item.
    ["带 kid 的刷新令牌", [], ["claims", "tokenType", "refresh-token"], "401"],
    ["不带 kid（Casdoor 的刷新令牌就这样）", [], ["header", "kid", REMOVE], "401"],
    ["tokenType 是 id-token", [], ["claims", "tokenType", "id-token"], "401"],
    ["tokenType 大小写不同", [], ["claims", "tokenType", "Access-Token"], "401"],
    ["没有 tokenType", [], ["claims", "tokenType", REMOVE], "401"],
    ["带 act", [], ["claims", "act", { sub: "synthetic-actor" }], "401"],
    ["act 为 null 也算带了", [], ["claims", "act", null], "401"],
    ["带 cnf", [], ["claims", "cnf", { jkt: "c3ludGhldGljLXRodW1icHJpbnQ" }], "401"],
  ]);
  // Whole tokens shaped as P1 saw them, all signed with the same key: the refresh token has no
  // kid and lives 7 days; the ID token's audience is the client id.
  expect(result(casdoorSign(refreshClaims(), refreshHeader()))).toBe("401");
  expect(result(casdoorSign(refreshClaims(), accessHeader()))).toBe("401");
  expect(result(casdoorSign(idClaims()))).toBe("401");
  expect(result(casdoorSign({ ...idClaims(), aud: [RESOURCE] }))).toBe("401");
});

test("12 验收 7: 过期、超上限、超前 30 秒被拒", () => {
  const exp = clock + 900;
  check([
    ["now 等于 exp", [["now", "", exp - 1]], ["now", "", exp], "401"],
    ["now 超过 exp", [], ["now", "", exp + 1], "401"],
    ["有效期超过配置上限 900", [], ["claims", "exp", clock + 901], "401"],
    ["有效期为 0", [], ["claims", "exp", clock], "401"],
    ["exp 早于 iat", [], ["claims", "exp", clock - 1], "401"],
    [
      "iat 超前 31 秒",
      [
        ["claims", "nbf", REMOVE],
        ["now", "", clock - 30],
      ],
      ["now", "", clock - 31],
      "401",
    ],
    ["nbf 超前 31 秒", [["claims", "nbf", clock + 30]], ["claims", "nbf", clock + 31], "401"],
    // As 02: iat <= nbf <= exp. Casdoor's nbf equals iat (P1).
    ["nbf 早于 iat", [], ["claims", "nbf", clock - 1], "401"],
    ["nbf 等于 exp 也认", [["now", "", exp - 1]], ["claims", "nbf", exp], "ok"],
    ["nbf 晚于 exp", [["now", "", exp - 1]], ["claims", "nbf", exp + 1], "401"],
    ["iat 不是整数", [], ["claims", "iat", clock + 0.5], "401"],
    ["exp 不是整数", [], ["claims", "exp", exp + 0.5], "401"],
    ["nbf 不是整数", [], ["claims", "nbf", clock + 0.5], "401"],
    ["nbf 是 null", [], ["claims", "nbf", null], "401"],
    ["iat 是字符串", [], ["claims", "iat", String(clock)], "401"],
    ["没有 exp", [], ["claims", "exp", REMOVE], "401"],
    ["没有 iat", [], ["claims", "iat", REMOVE], "401"],
  ]);
  // Without a configured cap the default is 3600 seconds, 02's one-hour bound.
  const raw = structuredClone(fixture.raw) as { oauth: Record<string, unknown> };
  delete raw.oauth.maxTokenLifetimeSeconds;
  const defaults = fixture.load(raw).oauth!;
  expect(defaults.maxTokenLifetimeSeconds).toBe(3600);
  const lifetime = (seconds: number) => {
    try {
      const token = casdoorSign({ ...accessClaims(), exp: clock + seconds });
      return verifyOAuthAccessToken(defaults, token, clock).expiresAt;
    } catch (error) {
      return error instanceof IdentityFailure ? error.status : "crash";
    }
  };
  expect(lifetime(3600)).toBe(clock + 3600);
  expect(lifetime(3601)).toBe(401);
  for (const now of [Number.NaN, clock + 0.5, Number.MAX_SAFE_INTEGER + 1])
    expect(result(casdoorSign(accessClaims()), now)).toBe("401");
});

test("12 验收 8: 别的钥匙、错 iss、错 kid、none、HS256、错 typ、crit 被拒且响应相同", () => {
  const cases: Case[] = [
    ["别的钥匙签的 iss=Casdoor 令牌", [], ["key", "", "attacker"], "401"],
    ["另一个组织的钥匙签、kid 写本组织证书", [], ["key", "", "cert-demo-org-b"], "401"],
    ["iss 是别的地址", [], ["claims", "iss", "http://127.0.0.1:18082"], "401"],
    ["iss 多一个结尾斜杠", [], ["claims", "iss", `${ISSUER}/`], "401"],
    ["iss 是 localhost 写法", [], ["claims", "iss", "http://localhost:18081"], "401"],
    ["iss 是组织签发方", [], ["claims", "iss", `${ISSUER}/orgs/${ORG_A}`], "401"],
    ["没有 iss", [], ["claims", "iss", REMOVE], "401"],
    ["kid 不认识", [], ["header", "kid", "cert-unknown"], "401"],
    ["kid 是 cert-built-in", [], ["header", "kid", "cert-built-in"], "401"],
    ["kid 是空串", [], ["header", "kid", ""], "401"],
    ["alg 是 none", [], ["header", "alg", "none"], "401"],
    ["alg 是 HS256", [], ["header", "alg", "HS256"], "401"],
    ["alg 和钥匙不一致", [], ["header", "alg", "ES256"], "401"],
    ["alg 是 RS512", [], ["header", "alg", "RS512"], "401"],
    ["没有 alg", [], ["header", "alg", REMOVE], "401"],
    ["typ 是 at+jwt", [], ["header", "typ", "at+jwt"], "401"],
    ["typ 是小写 jwt", [], ["header", "typ", "jwt"], "401"],
    ["typ 是调用者令牌的", [], ["header", "typ", "mortise-actor+jwt"], "401"],
    ["没有 typ", [], ["header", "typ", REMOVE], "401"],
    ["带 crit", [], ["header", "crit", ["exp"]], "401"],
    ["带 zip", [], ["header", "zip", "DEF"], "401"],
    ["带 b64", [], ["header", "b64", false], "401"],
  ];
  check(cases);
  // Two inherent changes to the valid token: alg HS256, and an HMAC keyed with the RSA public key.
  const confusion = tokenOf(
    build([
      ["header", "alg", "HS256"],
      ["key", "", "hs256-with-public-key"],
    ]),
  );
  // The usual "none" form: no signature at all.
  const [h, p] = tokenOf(build([["header", "alg", "none"]])).split(".");
  const unsigned = `${h}.${p}.`;
  expect(result(confusion)).toBe("401");
  expect(result(unsigned)).toBe("401");
  // Every one of these failures looks the same to the caller as a token that is plain junk.
  const responses = new Set([
    ...cases.map(([, common, change]) => observed(tokenOf(apply(build(common), change)))),
    observed(confusion),
    observed(unsigned),
  ]);
  expect([...responses]).toEqual([observed("a.b.c")]);
  expect(JSON.parse(observed("a.b.c"))).toEqual({
    type: "IdentityFailure",
    status: 401,
    message: "认证失败",
    own: ["status"],
  });
});

test("12 验收 8: 编码沿用 02，超 8192 字节、非三段、非规范 base64url、非 UTF-8 JSON 对象都拒", () => {
  // Pad the nonce until the signed token is exactly the target length.
  const tokenAtBytes = (target: number) => {
    const [h, , s] = casdoorSign(accessClaims()).split(".");
    for (let pad = 0; pad < target; pad++) {
      const claims = { ...accessClaims(), nonce: "n".repeat(pad) };
      const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
      if (h.length + body.length + s.length + 2 === target) return casdoorSign(claims);
    }
    throw new Error("Unable to construct boundary token.");
  };
  const maximum = tokenAtBytes(8192);
  const excessive = tokenAtBytes(8193);
  expect(Buffer.byteLength(maximum)).toBe(8192);
  expect(Buffer.byteLength(excessive)).toBe(8193);
  expect(result(maximum)).toBe("ok");
  expect(result(excessive)).toBe("401");
  const token = casdoorSign(accessClaims());
  const [h, p, s] = token.split(".");
  expect(result(signSegments(h, p))).toBe("ok");
  for (const malformed of [
    "",
    `${token}.extra`,
    `${h}.${p}`,
    `${token}=`,
    `${token}\n`,
    ` ${token}`,
    `${h}=.${p}.${s}`,
    "a.a.a",
  ])
    expect(result(malformed)).toBe("401");
  // Properly signed, but the payload is not one strict UTF-8 JSON object.
  for (const payload of [
    Buffer.from("[]"),
    Buffer.from("null"),
    Buffer.from('"text"'),
    Buffer.from("{bad-json"),
    Buffer.concat([Buffer.from('{"sub":"'), Buffer.from([0xc0, 0x80]), Buffer.from('"}')]),
  ])
    expect(result(signSegments(h, payload.toString("base64url")))).toBe("401");
  // Same bytes as the valid payload, but a non-canonical base64url spelling, properly signed.
  let raw = JSON.stringify(accessClaims());
  while (Buffer.byteLength(raw) % 3 === 0) raw += " ";
  const canonical = Buffer.from(raw).toString("base64url");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const loose = canonical.slice(0, -1) + alphabet[alphabet.indexOf(canonical.at(-1)!) | 1];
  expect(Buffer.from(loose, "base64url").equals(Buffer.from(canonical, "base64url"))).toBe(true);
  expect(result(signSegments(h, canonical))).toBe("ok");
  expect(result(signSegments(h, loose))).toBe("401");
});

test("12 验收 8: sub、jti 不是合格标识或 userId 超过 512 字节都回 401，不先回 403", () => {
  // Computed apart from production code: "actor:" + base64url of [iss, sub] (02 §主体唯一性).
  const userIdBytes = (sub: string) =>
    Buffer.byteLength(`actor:${Buffer.from(JSON.stringify([ISSUER, sub])).toString("base64url")}`);
  const subFor = (bytes: number) => {
    for (let n = 1; n < 1000; n++) if (userIdBytes("s".repeat(n)) === bytes) return "s".repeat(n);
    throw new Error("No sub of that size.");
  };
  const longest = subFor(512);
  const tooLong = subFor(513);
  check([
    ["没有 sub", [], ["claims", "sub", REMOVE], "401"],
    ["sub 为空串", [], ["claims", "sub", ""], "401"],
    ["sub 不是字符串", [], ["claims", "sub", 1], "401"],
    ["sub 含 NUL", [], ["claims", "sub", "a\u{0}b"], "401"],
    ["没有 jti", [], ["claims", "jti", REMOVE], "401"],
    ["jti 为空串", [], ["claims", "jti", ""], "401"],
    ["jti 不是字符串", [], ["claims", "jti", 1], "401"],
    ["jti 含 NUL", [], ["claims", "jti", "admin/\u{0}"], "401"],
    ["userId 恰好 512 字节", [], ["claims", "sub", longest], "ok"],
    ["userId 513 字节", [["claims", "sub", longest]], ["claims", "sub", tooLong], "401"],
  ]);
  expect(
    verifyOAuthAccessToken(oauth, tokenOf(build([["claims", "sub", longest]])), clock).principal
      .userId,
  ).toHaveLength(512);
  // An oversized userId is a bad token: it is a 401 even when the roles would also give a 403.
  expect(
    outcome(
      build([
        ["claims", "roles", []],
        ["claims", "sub", longest],
      ]),
    ),
  ).toBe("403");
  expect(
    outcome(
      build([
        ["claims", "roles", []],
        ["claims", "sub", tooLong],
      ]),
    ),
  ).toBe("401");
});

test("12 验收 9: azp 不在本组织 clients、签名钥匙不在本组织 kids 都被拒", () => {
  check([
    [
      "azp 不在任何组织的 clients 里",
      [],
      ["claims", "azp", "synthetic-unregistered-client"],
      "401",
    ],
    ["azp 是组织 A 的客户端、owner 是组织 B", orgBToken, ["claims", "azp", CLIENT_A], "401"],
    ["azp 是组织 B 的客户端、owner 是组织 A", [], ["claims", "azp", CLIENT_B], "401"],
    ["azp 是本组织审批网页的客户端", [], ["claims", "azp", WEB_A], "401"],
    ["azp 大小写不同", [], ["claims", "azp", CLIENT_A.toUpperCase()], "401"],
    ["azp 是数组", [], ["claims", "azp", [CLIENT_A]], "401"],
    ["没有 azp", [], ["claims", "azp", REMOVE], "401"],
    // D17: a key signs only for the organization whose kids list it. Without the binding each of
    // these verifies: the key is on file and the claims are a valid employee of the other side.
    ["B 的私钥签、kid 写 B 的证书、载荷是 A 的员工", [], ["signer", "", "cert-demo-org-b"], "401"],
    ["A 的 EC 钥匙签、载荷是 B 的员工", orgBToken, ["signer", "", "cert-ec"], "401"],
    ["A 的 RSA 钥匙签、载荷是 B 的员工", orgBToken, ["signer", "", "cert-demo-org"], "401"],
    ["A 列的第二把钥匙签 A 的员工也认", [], ["signer", "", "cert-ec"], "ok"],
  ]);
  // Same answer as any other 401.
  expect(observed(tokenOf(apply(base(), ["signer", "", "cert-demo-org-b"])))).toBe(
    observed("a.b.c"),
  );
});

test("12 验收 10: owner 不在映射里或是原型链上的键都回 401", () => {
  check([
    ["owner 是没映射的组织", [], ["claims", "owner", "demo-org-c"], "401"],
    ["owner 是 built-in", [], ["claims", "owner", "built-in"], "401"],
    ["owner 是 __proto__", [], ["claims", "owner", "__proto__"], "401"],
    ["owner 是 constructor", [], ["claims", "owner", "constructor"], "401"],
    ["owner 是 toString", [], ["claims", "owner", "toString"], "401"],
    ["owner 是 hasOwnProperty", [], ["claims", "owner", "hasOwnProperty"], "401"],
    ["owner 不是字符串", [], ["claims", "owner", [ORG_A]], "401"],
    ["没有 owner", [], ["claims", "owner", REMOVE], "401"],
  ]);
  // Organizations are looked up by own property only: even with Object.prototype polluted to
  // look like organization A, a prototype key never resolves to an organization.
  const tokens = ["__proto__", "constructor", "toString"].map((owner) =>
    tokenOf(build([["claims", "owner", owner]])),
  );
  const polluted = {
    tenantId: "tenant-casdoor-a",
    clients: [CLIENT_A],
    kids: ["cert-demo-org"],
    roles: [{ casdoor: "employee", role: "member" }],
  };
  try {
    for (const [name, value] of Object.entries(polluted))
      Object.defineProperty(Object.prototype, name, { value, configurable: true });
    for (const token of tokens) expect(result(token)).toBe("401");
  } finally {
    for (const name of Object.keys(polluted))
      delete (Object.prototype as Record<string, unknown>)[name];
  }
  expect(Object.hasOwn(Object.prototype, "clients")).toBe(false);
});

test("12 验收 11: 角色只认本组织且启用、按先后取、scope 不够 403", () => {
  const employee = casdoorRole(ORG_A, "employee");
  const approver = casdoorRole(ORG_A, "approver");
  check([
    // P1 04d: another organization's admin attached this user to a role of theirs.
    ["角色属于别的组织", [], ["claims", "roles", [casdoorRole(ORG_B, "employee")]], "403"],
    ["别的组织的审批人", [], ["claims", "roles", [casdoorRole(ORG_B, "approver")]], "403"],
    // P1 04h: a disabled role stays in the token with isEnabled false.
    ["本组织的角色被停用", [], ["claims", "roles", [casdoorRole(ORG_A, "employee", false)]], "403"],
    ["角色名对不上", [], ["claims", "roles", [casdoorRole(ORG_A, "intern")]], "403"],
    ["角色名大小写不同", [], ["claims", "roles", [casdoorRole(ORG_A, "Employee")]], "403"],
    ["roles 是空数组", [], ["claims", "roles", []], "403"],
    ["roles 是 null", [], ["claims", "roles", null], "403"],
    ["没有 roles", [], ["claims", "roles", REMOVE], "403"],
    ["scope 缺 mortise.mcp", [], ["claims", "scope", "openid"], "403 insufficient_scope"],
    ["scope 是空串", [], ["claims", "scope", ""], "403 insufficient_scope"],
    [
      "scope 只有前缀相同",
      [],
      ["claims", "scope", "openid mortise.mcp.read"],
      "403 insufficient_scope",
    ],
    ["scope 大小写不同", [], ["claims", "scope", "openid MORTISE.MCP"], "403 insufficient_scope"],
    // Malformed role or scope claims are a bad token, not a missing permission.
    ["roles 不是数组", [], ["claims", "roles", "employee"], "401"],
    [
      "roles 是对象",
      [],
      ["claims", "roles", { owner: ORG_A, name: "employee", isEnabled: true }],
      "401",
    ],
    ["角色项是 null", [], ["claims", "roles", [employee, null]], "401"],
    ["角色项只有名字", [], ["claims", "roles", ["employee"]], "401"],
    ["角色项缺 owner", [], ["claims", "roles", [{ name: "employee", isEnabled: true }]], "401"],
    ["角色项 owner 为空", [], ["claims", "roles", [{ ...employee, owner: "" }]], "401"],
    [
      "角色项 isEnabled 是字符串",
      [],
      ["claims", "roles", [{ ...employee, isEnabled: "true" }]],
      "401",
    ],
    ["角色项缺 isEnabled", [], ["claims", "roles", [{ owner: ORG_A, name: "employee" }]], "401"],
    ["scope 不是字符串", [], ["claims", "scope", ["openid", "mortise.mcp"]], "401"],
    ["scope 有连续空格", [], ["claims", "scope", "openid  mortise.mcp"], "401"],
    ["没有 scope", [], ["claims", "scope", REMOVE], "401"],
  ]);
  // Two defects at once, each covered on its own above: a 403 needs every other claim valid, and
  // a role mismatch is reported before a missing scope.
  for (const [name, changes, expected] of [
    [
      "角色对不上且 aud 错",
      [
        ["claims", "roles", []],
        ["claims", "aud", [CLIENT_A]],
      ],
      "401",
    ],
    [
      "scope 不够且过期",
      [
        ["claims", "scope", "openid"],
        ["now", "", clock + 900],
      ],
      "401",
    ],
    [
      "scope 不够且角色对不上",
      [
        ["claims", "scope", "openid"],
        ["claims", "roles", []],
      ],
      "403",
    ],
  ] as const)
    expect(outcome(build(changes)), name).toBe(expected);
  const role = (roles: unknown[], extra: readonly Change[] = []) =>
    verifyOAuthAccessToken(oauth, tokenOf(build([...extra, ["claims", "roles", roles]])), clock)
      .principal;
  // Unread fields of a Casdoor role object are ignored, whatever they hold.
  expect(role([{ ...employee, createdTime: 1, users: ["x"], extra: { any: true } }]).role).toBe(
    "member",
  );
  // The first mapping in configuration order wins, not the first role in the token.
  for (const roles of [
    [employee, approver],
    [approver, employee],
  ])
    expect(role(roles)).toEqual({
      tenantId: "tenant-casdoor-a",
      userId: actorUserId(ISSUER, SUB_A),
      role: "approver",
      via: "casdoor-mcp",
      rolesBySystem: { synthetic: "reviewer" },
    });
  // Organization B lists employee first.
  const b = [casdoorRole(ORG_B, "approver"), casdoorRole(ORG_B, "employee")];
  expect(role(b, orgBToken).role).toBe("member");
  expect(role([casdoorRole(ORG_B, "approver")], orgBToken).role).toBe("approver");
  // A disabled or foreign role never shadows a usable one, and is never mapped itself.
  expect(role([casdoorRole(ORG_A, "approver", false), employee]).role).toBe("member");
  expect(role([casdoorRole(ORG_B, "approver"), employee]).role).toBe("member");
  // Both 403s keep the same message and fields; only the scope one is a distinct type.
  const noRole = observed(tokenOf(build([["claims", "roles", []]])));
  const noScope = observed(tokenOf(build([["claims", "scope", "openid"]])));
  expect(JSON.parse(noRole)).toEqual({
    type: "IdentityFailure",
    status: 403,
    message: "访问被拒绝",
    own: ["status"],
  });
  expect(JSON.parse(noScope)).toEqual({ ...JSON.parse(noRole), type: "InsufficientScope" });
});
