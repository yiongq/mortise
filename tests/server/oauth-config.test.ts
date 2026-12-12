import { X509Certificate } from "node:crypto";
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { loadRequestConfig, parseRequestConfig } from "../../packages/server/src/config.js";
import { loadJwks } from "../../packages/server/src/jwks.js";
import { verifyOAuthAccessToken } from "../../packages/server/src/token.js";
import {
  accessClaims,
  accessHeader,
  CLIENT_A,
  CLIENT_B,
  casdoorJwk,
  casdoorJwks,
  casdoorSign,
  clock,
  ISSUER,
  keys,
  ORG_A,
  ORG_B,
  oauthFixture,
  selfSignedX5c,
  WEB_A,
} from "./oauth-fixture.js";

const fixture = oauthFixture();
afterAll(() => rmSync(fixture.dir, { recursive: true, force: true }));

// A case is data: a name, the changes (a path into the raw configuration and the value put
// there; REMOVE deletes it), and whether the service still starts. One function applies them to
// a fresh copy of a configuration that does start. A rejected case whose change alone could
// break two rules has a starting twin that differs from it in one place.
const REMOVE = Symbol("remove");
type Change = readonly [path: readonly string[], value: unknown];
type Case = readonly [name: string, changes: readonly Change[], starts: boolean];
function changed(changes: readonly Change[]): unknown {
  const raw = structuredClone(fixture.raw) as unknown as Record<string, unknown>;
  for (const [path, value] of changes) {
    let target = raw;
    for (const key of path.slice(0, -1)) target = target[key] as Record<string, unknown>;
    const last = path.at(-1)!;
    if (value === REMOVE) delete target[last];
    // defineProperty, so that "__proto__" becomes an own key the way JSON.parse makes it.
    else
      Object.defineProperty(target, last, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }
  return raw;
}
function starts(raw: unknown): boolean {
  try {
    fixture.load(raw);
    return true;
  } catch (error) {
    expect((error as Error).message).toBe("Invalid request configuration.");
    return false;
  }
}
function check(cases: readonly Case[]) {
  expect(starts(fixture.raw)).toBe(true);
  for (const [name, changes, expected] of cases)
    expect(starts(changed(changes)), name).toBe(expected);
}
// A third organization signs with cert-ec, which organization A then stops listing.
const org = (tenantId: string, client: string) => ({
  tenantId,
  clients: [client],
  kids: ["cert-ec"],
  roles: [{ casdoor: "employee", role: "member" }],
});
const O = ["oauth"];
const A = ["oauth", "organizations", ORG_A];
const B = ["oauth", "organizations", ORG_B];
const W = ["oauth", "web"];
const FREE_EC: Change = [[...A, "kids"], ["cert-demo-org"]];
const HOSTS = ["127.0.0.1:18080", "localhost:18080", "127.0.0.1"];

test("12 验收 2: 配置启动校验拒绝不规范的资源地址、重名 id 和坏端点", () => {
  check([
    ["oauth 不是对象", [[O, []]], false],
    ["oauth 有未知字段", [[[...O, "extra"], 1]], false],
    ["web 有未知字段", [[[...W, "extra"], 1]], false],
    ["资源地址协议大写", [[[...O, "resource"], "HTTP://127.0.0.1:18080/mcp"]], false],
    [
      "资源地址是另一个允许的主机",
      [
        [["allowedHosts"], HOSTS],
        [[...O, "resource"], "http://localhost:18080/mcp"],
      ],
      true,
    ],
    [
      "资源地址主机大写",
      [
        [["allowedHosts"], HOSTS],
        [[...O, "resource"], "http://LOCALHOST:18080/mcp"],
      ],
      false,
    ],
    ["资源地址有结尾斜杠", [[[...O, "resource"], "http://127.0.0.1:18080/mcp/"]], false],
    ["资源地址有空查询", [[[...O, "resource"], "http://127.0.0.1:18080/mcp?"]], false],
    ["资源地址有查询", [[[...O, "resource"], "http://127.0.0.1:18080/mcp?a=1"]], false],
    ["资源地址有空片段", [[[...O, "resource"], "http://127.0.0.1:18080/mcp#"]], false],
    ["资源地址带用户信息", [[[...O, "resource"], "http://u@127.0.0.1:18080/mcp"]], false],
    [
      "资源地址不写端口",
      [
        [["allowedHosts"], HOSTS],
        [[...O, "resource"], "http://127.0.0.1/mcp"],
      ],
      true,
    ],
    [
      "资源地址写了默认端口",
      [
        [["allowedHosts"], HOSTS],
        [[...O, "resource"], "http://127.0.0.1:80/mcp"],
      ],
      false,
    ],
    ["资源地址路径不是 /mcp", [[[...O, "resource"], "http://127.0.0.1:18080/api/mcp"]], false],
    ["资源地址主机不在 allowedHosts", [[[...O, "resource"], "http://127.0.0.2:18080/mcp"]], false],
    ["资源地址不是 http(s)", [[[...O, "resource"], "ws://127.0.0.1:18080/mcp"]], false],
    [
      "资源地址在回环以外用 https",
      [
        [["allowedHosts"], ["mcp.example"]],
        [[...O, "resource"], "https://mcp.example/mcp"],
      ],
      true,
    ],
    [
      "资源地址在回环以外用 http",
      [
        [["allowedHosts"], ["mcp.example"]],
        [[...O, "resource"], "http://mcp.example/mcp"],
      ],
      false,
    ],
    ["id 和集成重名", [[[...O, "id"], "integration-a"]], false],
    ["id 超过 128 字节", [[[...O, "id"], "x".repeat(129)]], false],
    ["id 恰好 128 字节", [[[...O, "id"], "x".repeat(128)]], true],
    ["id 为空", [[[...O, "id"], ""]], false],
    [
      "issuer 在回环以外用 https",
      [
        [[...O, "issuer"], "https://login.example.com"],
        [[...W, "authorizationEndpoint"], "https://login.example.com/login/oauth/authorize"],
      ],
      true,
    ],
    [
      "issuer 在回环以外用 http",
      [
        [[...O, "issuer"], "http://login.example.com"],
        [[...W, "authorizationEndpoint"], "http://login.example.com/login/oauth/authorize"],
      ],
      false,
    ],
    // Plain http only where the SDK's PRM builder takes it: localhost and 127.0.0.1, not [::1].
    [
      "issuer 用 http 的 localhost",
      [
        [[...O, "issuer"], "http://localhost:18081"],
        [[...W, "authorizationEndpoint"], "http://localhost:18081/login/oauth/authorize"],
      ],
      true,
    ],
    [
      "issuer 用 http 的 [::1]",
      [
        [[...O, "issuer"], "http://[::1]:18081"],
        [[...W, "authorizationEndpoint"], "http://[::1]:18081/login/oauth/authorize"],
      ],
      false,
    ],
    ["issuer 带查询", [[[...O, "issuer"], `${ISSUER}?a=1`]], false],
    // Canonical up to the trailing slash WHATWG adds to a bare origin; the query rule is its own.
    ["issuer 是演示配置的写法", [[[...O, "issuer"], "http://127.0.0.1:18081"]], true],
    ["issuer 带结尾斜杠", [[[...O, "issuer"], `${ISSUER}/`]], true],
    ["issuer 带结尾斜杠和查询", [[[...O, "issuer"], `${ISSUER}/?a=1`]], false],
    ["issuer 带反斜杠和 @", [[[...O, "issuer"], `${ISSUER}\\@evil.example`]], false],
    ["issuer 开头有空格", [[[...O, "issuer"], ` ${ISSUER}`]], false],
    ["issuer 协议大写", [[[...O, "issuer"], "HTTP://127.0.0.1:18081"]], false],
    ["issuer 不是地址", [[[...O, "issuer"], "casdoor"]], false],
    [
      "authorizationEndpoint 和 issuer 不同源",
      [[[...W, "authorizationEndpoint"], "http://127.0.0.1:18082/login/oauth/authorize"]],
      false,
    ],
    [
      "authorizationEndpoint 换了写法的同一主机",
      [[[...W, "authorizationEndpoint"], "http://localhost:18081/login/oauth/authorize"]],
      false,
    ],
    // Endpoints are stored as WHATWG serializes them; each of these parses to an allowed host.
    [
      "authorizationEndpoint 协议大写",
      [[[...W, "authorizationEndpoint"], "HTTP://127.0.0.1:18081/login/oauth/authorize"]],
      false,
    ],
    [
      "authorizationEndpoint 带反斜杠和 @",
      [[[...W, "authorizationEndpoint"], "http://127.0.0.1:18081\\@evil.example/a"]],
      false,
    ],
    [
      "authorizationEndpoint 结尾有空格",
      [[[...W, "authorizationEndpoint"], `${ISSUER}/login/oauth/authorize `]],
      false,
    ],
    // A query, even an empty one, survives href; login appends its own parameters.
    [
      "authorizationEndpoint 带查询",
      [
        [
          [...W, "authorizationEndpoint"],
          `${ISSUER}/login/oauth/authorize?redirect_uri=https://evil.example`,
        ],
      ],
      false,
    ],
    [
      "authorizationEndpoint 有空查询",
      [[[...W, "authorizationEndpoint"], `${ISSUER}/login/oauth/authorize?`]],
      false,
    ],
    [
      "tokenEndpoint 带查询",
      [[[...W, "tokenEndpoint"], "http://casdoor:8000/api/login/oauth/access_token?x=1"]],
      false,
    ],
    [
      "tokenEndpoint 带反斜杠和 @",
      [[[...W, "tokenEndpoint"], "http://127.0.0.1\\@evil.example/t"]],
      false,
    ],
    ["tokenEndpoint 省掉两个斜杠", [[[...W, "tokenEndpoint"], "http:casdoor/t"]], false],
    ["tokenEndpoint 多一个斜杠", [[[...W, "tokenEndpoint"], "http:///casdoor/t"]], false],
    [
      "tokenEndpoint 开头有空格",
      [[[...W, "tokenEndpoint"], " http://casdoor:8000/api/login/oauth/access_token"]],
      false,
    ],
    ["tokenEndpoint 主机是带圈字母", [[[...W, "tokenEndpoint"], "http://ⓛocalhost/t"]], false],
    ["tokenEndpoint 主机是 localhost", [[[...W, "tokenEndpoint"], "http://localhost/t"]], true],
    ["tokenEndpoint 缺失", [[[...W, "tokenEndpoint"], REMOVE]], false],
    [
      "tokenEndpoint 不是 http(s)",
      [[[...W, "tokenEndpoint"], "ftp://casdoor/api/login/oauth/access_token"]],
      false,
    ],
    [
      "tokenEndpoint 不是绝对地址",
      [[[...W, "tokenEndpoint"], "/api/login/oauth/access_token"]],
      false,
    ],
    [
      "tokenEndpoint 用 http 指向带点的主机",
      [[[...W, "tokenEndpoint"], "http://casdoor.internal:8000/token"]],
      false,
    ],
    [
      "tokenEndpoint 用 http 指向伪装成回环的主机",
      [[[...W, "tokenEndpoint"], "http://127.0.0.1.evil.example/token"]],
      false,
    ],
    [
      "tokenEndpoint 用 http 指向局域网地址",
      [[[...W, "tokenEndpoint"], "http://192.168.1.5:8000/token"]],
      false,
    ],
    [
      "tokenEndpoint 用 http 指向整数写法的局域网地址",
      [[[...W, "tokenEndpoint"], "http://3232235781:8000/token"]],
      false,
    ],
    [
      "tokenEndpoint 用 http 指向非回环 IPv6",
      [[[...W, "tokenEndpoint"], "http://[fe80::1]:8000/token"]],
      false,
    ],
    [
      "tokenEndpoint 用 http 指向结尾带点的服务名",
      [[[...W, "tokenEndpoint"], "http://casdoor.:8000/token"]],
      false,
    ],
    [
      "tokenEndpoint 带用户信息",
      [[[...W, "tokenEndpoint"], "http://u:p@casdoor:8000/token"]],
      false,
    ],
    // Near misses that must keep starting.
    [
      "tokenEndpoint 用 http 指向回环",
      [[[...W, "tokenEndpoint"], "http://127.0.0.1:18081/api/login/oauth/access_token"]],
      true,
    ],
    [
      "tokenEndpoint 用 http 指向 IPv6 回环",
      [[[...W, "tokenEndpoint"], "http://[::1]:18081/api/login/oauth/access_token"]],
      true,
    ],
    [
      "tokenEndpoint 用 https 指向带点的主机",
      [[[...W, "tokenEndpoint"], "https://casdoor.example.com/api/login/oauth/access_token"]],
      true,
    ],
    ["没有 web", [[W, REMOVE]], true],
    ["requiredScope 带空格", [[[...O, "requiredScope"], "mortise mcp"]], false],
    ["requiredScope 为空", [[[...O, "requiredScope"], ""]], false],
    ["有效期上限低于 60", [[[...O, "maxTokenLifetimeSeconds"], 59]], false],
    ["有效期上限超过 3600", [[[...O, "maxTokenLifetimeSeconds"], 3601]], false],
    ["有效期上限不是整数", [[[...O, "maxTokenLifetimeSeconds"], 900.5]], false],
    ["有效期上限是字符串", [[[...O, "maxTokenLifetimeSeconds"], "900"]], false],
    ["有效期上限 60", [[[...O, "maxTokenLifetimeSeconds"], 60]], true],
    ["有效期上限 3600", [[[...O, "maxTokenLifetimeSeconds"], 3600]], true],
    [
      "tools 有未注册的名字",
      [
        [
          [...O, "tools"],
          ["read", "unknown_tool"],
        ],
      ],
      false,
    ],
    ["tools 名字不合格", [[[...O, "tools"], ["Read"]]], false],
    ["公钥文件不存在", [[[...O, "jwksFile"], "missing-jwks.json"]], false],
  ]);
});

test("12 验收 2: 配置启动校验拒绝坏组织、一租户两组织、租户和签发方重叠、共用 client id", () => {
  check([
    ["organizations 不是对象", [[[...O, "organizations"], []]], false],
    ["组织有未知字段", [[[...A, "extra"], 1]], false],
    ["角色映射有未知字段", [[[...A, "roles", "0", "extra"], 1]], false],
    [
      "加一个合格的组织",
      [[[...O, "organizations", "demo-org-c"], org("tenant-casdoor-c", "synthetic-c")], FREE_EC],
      true,
    ],
    [
      "组织是 built-in",
      [[[...O, "organizations", "built-in"], org("tenant-casdoor-c", "synthetic-c")], FREE_EC],
      false,
    ],
    [
      "组织是 __proto__",
      [[[...O, "organizations", "__proto__"], org("tenant-casdoor-c", "synthetic-c")], FREE_EC],
      false,
    ],
    [
      "组织是 constructor",
      [[[...O, "organizations", "constructor"], org("tenant-casdoor-c", "synthetic-c")], FREE_EC],
      false,
    ],
    [
      "组织是 prototype",
      [[[...O, "organizations", "prototype"], org("tenant-casdoor-c", "synthetic-c")], FREE_EC],
      false,
    ],
    [
      "组织名为空",
      [[[...O, "organizations", ""], org("tenant-casdoor-c", "synthetic-c")], FREE_EC],
      false,
    ],
    ["一个租户两个组织", [[[...B, "tenantId"], "tenant-casdoor-a"]], false],
    ["租户和带签发方的集成重叠", [[[...A, "tenantId"], "tenant-a"]], false],
    ["租户超过 128 字节", [[[...A, "tenantId"], "t".repeat(129)]], false],
    [
      "两个组织共用 client id",
      [
        [
          [...B, "clients"],
          [CLIENT_B, CLIENT_A],
        ],
      ],
      false,
    ],
    [
      "本组织的 clients 重复",
      [
        [
          [...A, "clients"],
          [CLIENT_A, CLIENT_A],
        ],
      ],
      false,
    ],
    ["clients 为空", [[[...A, "clients"], []]], false],
    [
      "webClientId 出现在本组织 clients 里",
      [
        [
          [...A, "clients"],
          [CLIENT_A, WEB_A],
        ],
      ],
      false,
    ],
    [
      "webClientId 出现在别的组织 clients 里",
      [
        [
          [...B, "clients"],
          [CLIENT_B, WEB_A],
        ],
      ],
      false,
    ],
    ["两个组织共用 webClientId", [[[...B, "webClientId"], WEB_A]], false],
    ["webClientId 是别的组织的 MCP 客户端", [[[...B, "webClientId"], CLIENT_A]], false],
    ["webClientId 为空", [[[...A, "webClientId"], ""]], false],
    ["没有 webClientId", [[[...A, "webClientId"], REMOVE]], true],
    ["角色名为空", [[[...A, "roles", "0", "casdoor"], ""]], false],
    ["映射到的角色为空", [[[...A, "roles", "0", "role"], ""]], false],
    ["角色名含 NUL", [[[...A, "roles", "0", "casdoor"], "bad\u{0}name"]], false],
    ["同一个 Casdoor 角色映射两次", [[[...A, "roles", "1", "casdoor"], "approver"]], false],
    [
      "rolesBySystem 是原型键",
      [[[...A, "roles", "0", "rolesBySystem"], JSON.parse('{"__proto__":"x"}')]],
      false,
    ],
    ["roles 不是数组", [[[...A, "roles"], {}]], false],
    ["没有 roles", [[[...A, "roles"], REMOVE]], false],
  ]);
  // An integration with only a service account may share a Casdoor tenant (D15 bars issuers only).
  const shared = structuredClone(fixture.raw);
  shared.integrations[1].issuers = [];
  shared.integrations[1].tenantIds = ["tenant-casdoor-b"];
  shared.integrations[1].serviceAccount.tenantId = "tenant-casdoor-b";
  expect(starts(shared)).toBe(true);
  shared.integrations[1].issuers = ["issuer-a"];
  expect(starts(shared)).toBe(false);
});

test("12 验收 2: kids 为空、重复、含 cert-built-in、不在公钥文件里、两个组织共用都拒绝启动", () => {
  // The fixture's keys plus one more, the attacker's public key under `kid`.
  const extraKey = (file: string, kid: string) => {
    const extra = { ...casdoorJwk("attacker"), kid };
    writeFileSync(join(fixture.dir, file), JSON.stringify({ keys: [...casdoorJwks.keys, extra] }));
    return file;
  };
  const builtIn = extraKey("casdoor-built-in.json", "cert-built-in");
  const other = extraKey("casdoor-other.json", "cert-other");
  check([
    ["没有 kids", [[[...A, "kids"], REMOVE]], false],
    ["kids 不是数组", [[[...A, "kids"], "cert-demo-org"]], false],
    ["kids 为空", [[[...A, "kids"], []]], false],
    [
      "kid 为空串",
      [
        [
          [...A, "kids"],
          ["cert-demo-org", ""],
        ],
      ],
      false,
    ],
    // A key on file that no organization lists can never pass, so cert-built-in on file is left
    // to acceptance 16's deploy check; an organization listing it is refused by name.
    ["组织只列一个 kid", [[[...A, "kids"], ["cert-demo-org"]]], true],
    ["文件里有 cert-built-in、没有组织列它", [[[...O, "jwksFile"], builtIn]], true],
    [
      "组织列了 cert-built-in",
      [
        [[...O, "jwksFile"], builtIn],
        [
          [...A, "kids"],
          ["cert-demo-org", "cert-ec", "cert-built-in"],
        ],
      ],
      false,
    ],
    [
      "组织列了文件里另一把钥匙",
      [
        [[...O, "jwksFile"], other],
        [
          [...A, "kids"],
          ["cert-demo-org", "cert-ec", "cert-other"],
        ],
      ],
      true,
    ],
    [
      "本组织的 kids 重复",
      [
        [
          [...A, "kids"],
          ["cert-demo-org", "cert-demo-org"],
        ],
      ],
      false,
    ],
    [
      "kid 不在公钥文件里",
      [
        [
          [...A, "kids"],
          ["cert-demo-org", "cert-unknown"],
        ],
      ],
      false,
    ],
    [
      "两个组织共用一个 kid",
      [
        [
          [...B, "kids"],
          ["cert-demo-org-b", "cert-ec"],
        ],
      ],
      false,
    ],
  ]);
});

test("12 验收 2: OAuth 公钥文件里同一把公钥挂两个 kid 拒绝启动", () => {
  // Organization B lists only alias-for-b. Under that kid the file holds either a key of its own
  // or organization A's public key again, which would let A's private key sign B's tokens.
  const aliasFile = (file: string, key: string) => {
    const alias = { ...casdoorJwk(key), kid: "alias-for-b" };
    writeFileSync(join(fixture.dir, file), JSON.stringify({ keys: [...casdoorJwks.keys, alias] }));
    return file;
  };
  const ownKey = aliasFile("casdoor-alias-own.json", "attacker");
  const keyOfA = aliasFile("casdoor-alias-a.json", "cert-demo-org");
  const aliasB: Change = [[...B, "kids"], ["alias-for-b"]];
  check([
    ["B 列的 kid 是一把别的钥匙", [[[...O, "jwksFile"], ownKey], aliasB], true],
    ["B 列的 kid 是 A 的公钥", [[[...O, "jwksFile"], keyOfA], aliasB], false],
    ["同一把公钥两个 kid、第二个没有组织列", [[[...O, "jwksFile"], keyOfA]], false],
  ]);
});

test("12 验收 2: OAuth 的签发方、公钥文件、公钥都不许和调用者令牌的重叠", () => {
  const callerKeys = JSON.parse(readFileSync(join(fixture.dir, "jwks.json"), "utf8")).keys;
  // A caller-token key file: 02's keys plus the named public keys, without x5c.
  const callerFile = (file: string, names: readonly string[]) => {
    const added = names.map((name) => {
      const jwk: Record<string, unknown> = { ...casdoorJwk(name), kid: `caller-${name}` };
      delete jwk.x5c;
      return jwk;
    });
    writeFileSync(join(fixture.dir, file), JSON.stringify({ keys: [...callerKeys, ...added] }));
    return file;
  };
  const plain = casdoorJwks.keys.map((key) => {
    const jwk: Record<string, unknown> = { ...key };
    delete jwk.x5c;
    return jwk;
  });
  writeFileSync(join(fixture.dir, "casdoor-plain.json"), JSON.stringify({ keys: plain }));
  symlinkSync("casdoor-plain.json", join(fixture.dir, "casdoor-link.json"));
  const issuer = (value: string) => ({ issuer: value, audience: "mortise", jwksFile: "jwks.json" });
  const callerJwks = ["issuers", "1", "jwksFile"];
  check([
    [
      "多一个别的调用者令牌签发方",
      [[["issuers"], [...fixture.raw.issuers, issuer("http://127.0.0.1:18082")]]],
      true,
    ],
    [
      "调用者令牌签发方等于 oauth.issuer",
      [[["issuers"], [...fixture.raw.issuers, issuer(ISSUER)]]],
      false,
    ],
    [
      "调用者令牌公钥多一把无关的钥匙",
      [[callerJwks, callerFile("caller-other.json", ["attacker"])]],
      true,
    ],
    [
      "调用者令牌公钥里有组织 B 的公钥",
      [[callerJwks, callerFile("caller-rsa.json", ["cert-demo-org-b"])]],
      false,
    ],
    [
      "调用者令牌公钥里有组织 A 的 EC 公钥",
      [[callerJwks, callerFile("caller-ec.json", ["cert-ec"])]],
      false,
    ],
    ["OAuth 公钥不带 x5c 也能启动", [[[...O, "jwksFile"], "casdoor-plain.json"]], true],
    // The same file always fails the key comparison too; this case is the path rule itself.
    [
      "OAuth 公钥经软链和调用者令牌公钥是同一个文件",
      [
        [[...O, "jwksFile"], "casdoor-link.json"],
        [callerJwks, "casdoor-plain.json"],
      ],
      false,
    ],
  ]);
});

test("12 验收 2: 配置的 oauth 块按 spec 的形状加载、冻结，没配时和原来一样", () => {
  const loaded = fixture.load().oauth!;
  expect({ ...loaded, jwks: undefined }).toEqual({
    ...fixture.raw.oauth,
    jwks: undefined,
  });
  expect(loaded.jwks.keys.map((k) => [k.kid, k.algorithm])).toEqual([
    ["cert-demo-org", "RS256"],
    ["cert-demo-org-b", "RS256"],
    ["cert-ec", "ES256"],
  ]);
  expect(Object.isFrozen(loaded.organizations[ORG_A].roles[0])).toBe(true);
  expect(Object.hasOwn(loaded.organizations, "toString")).toBe(false);
  // Parsing alone keeps the default unset; loading fills it.
  const raw = structuredClone(fixture.raw) as { oauth: Record<string, unknown> };
  delete raw.oauth.maxTokenLifetimeSeconds;
  expect(parseRequestConfig(JSON.stringify(raw)).oauth?.maxTokenLifetimeSeconds).toBeUndefined();
  expect(fixture.load(raw).oauth?.maxTokenLifetimeSeconds).toBe(3600);
  // Without the block nothing changes: no oauth key at all, parsed or loaded.
  const plain = structuredClone(fixture.raw) as Record<string, unknown>;
  delete plain.oauth;
  expect("oauth" in parseRequestConfig(JSON.stringify(plain))).toBe(false);
  expect("oauth" in fixture.load(plain)).toBe(false);
});

test("12 验收 2: OAuth 公钥允许 x5c 且不使用，调用者令牌的公钥仍拒 x5c", () => {
  // Casdoor's per-application JWKS: alg, e, kid, kty, n, use, x5c (P1).
  expect(Object.keys(casdoorJwk("cert-demo-org")).sort()).toEqual([
    "alg",
    "e",
    "kid",
    "kty",
    "n",
    "use",
    "x5c",
  ]);
  expect(loadJwks(JSON.stringify(casdoorJwks), { x5c: true }).keys).toHaveLength(3);
  expect(() => loadJwks(JSON.stringify(casdoorJwks))).toThrow("Invalid identity public key set.");
  const jwk = casdoorJwk("cert-demo-org");
  for (const [name, value] of [
    ["x5c 为空数组", []],
    ["x5c 是字符串", jwk.x5c[0]],
    ["x5c 项不是字符串", [1]],
    ["x5c 项是 base64url", ["c3ludGhldGlj-_"]],
    ["x5c 项长度不对", ["abc"]],
    ["x5c 项为空", [""]],
  ] as const)
    expect(
      () => loadJwks(JSON.stringify({ keys: [{ ...jwk, x5c: value }] }), { x5c: true }),
      name,
    ).toThrow();
  // Every other rule of 02's loader still holds on the OAuth path.
  for (const [name, keys] of [
    ["kid 重复", [jwk, jwk]],
    ["带私钥字段", [{ ...jwk, d: "c3ludGhldGlj" }]],
    ["别的未知字段", [{ ...jwk, x5t: "c3ludGhldGlj" }]],
    ["use 不是 sig", [{ ...jwk, use: "enc" }]],
    ["alg 和钥匙类型不符", [{ ...jwk, alg: "ES256" }]],
  ] as const)
    expect(() => loadJwks(JSON.stringify({ keys }), { x5c: true }), name).toThrow();
  // x5c is never used: a certificate field that belongs to no key at all changes nothing.
  const outcome = (token: string) => {
    try {
      return verifyOAuthAccessToken(fixture.load().oauth!, token, clock).principal.via;
    } catch {
      return "rejected";
    }
  };
  const withX5c = (x5c: string[]) =>
    writeFileSync(
      join(fixture.dir, "casdoor-jwks.json"),
      JSON.stringify({ keys: casdoorJwks.keys.map((k) => ({ ...k, x5c })) }),
    );
  withX5c(["AAAA"]);
  expect(outcome(casdoorSign(accessClaims()))).toBe("casdoor-mcp");
  // Nor does a real certificate of another key: a token that key signs under organization A's
  // kid is rejected, so only n and e ever verify (holds even if Node's JWK import changes).
  const x5c = selfSignedX5c("attacker");
  const certificate = new X509Certificate(Buffer.from(x5c, "base64"));
  expect(certificate.verify(keys.attacker.publicKey)).toBe(true);
  expect(certificate.publicKey.equals(keys.attacker.publicKey)).toBe(true);
  withX5c([x5c]);
  expect(outcome(casdoorSign(accessClaims()))).toBe("casdoor-mcp");
  expect(outcome(casdoorSign(accessClaims(), accessHeader(), "attacker"))).toBe("rejected");
  writeFileSync(join(fixture.dir, "casdoor-jwks.json"), JSON.stringify(casdoorJwks));
  // The caller-token issuer's key file keeps rejecting x5c, through the whole config load too.
  const issuerJwk = { ...casdoorJwk("attacker"), kid: "caller-attacker" };
  const issuerJwks = join(fixture.dir, "issuer-with-x5c.json");
  const raw = structuredClone(fixture.raw);
  raw.issuers[0].jwksFile = "issuer-with-x5c.json";
  writeFileSync(issuerJwks, JSON.stringify({ keys: [{ ...issuerJwk, x5c: undefined }] }));
  expect(starts(raw)).toBe(true);
  writeFileSync(issuerJwks, JSON.stringify({ keys: [issuerJwk] }));
  expect(starts(raw)).toBe(false);
  expect(
    loadRequestConfig(JSON.stringify(fixture.raw), fixture.registry).issuers[0].jwks.keys,
  ).toHaveLength(2);
});
