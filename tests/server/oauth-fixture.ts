/**
 * 仿 Casdoor（v4.30.0）签出的令牌和公钥文件，供 spec 12 的单元测试用本机钥匙签名。
 * 依据是 P1 实测（docs/architecture/12-mcp-oauth-desktop/evidence.md §P1「实际结果」，E8、E12、
 * E13、E28），只仿下面这几条，别的行为不仿：
 * - 头部 `typ` 是 `JWT`（不是 `at+jwt`），`alg` RS256，`kid` 是证书名；两个组织各一张证书。
 * - 访问令牌的 `aud` 是只含资源地址的单项数组；ID 令牌的 `aud` 是 `[client id]`。
 * - `tokenType` 三种取值：`access-token`、`refresh-token`、`id-token`。
 * - 声明里有 `azp`（client id）、`owner`（组织名）、`scope`（空格分隔）、`nonce`、`auth_time`；
 *   `jti` 形如 `admin/<uuid>`；访问令牌 15 分钟。
 * - `roles` 是对象数组，每项带 `owner`、`name`、`isEnabled`，另有 createdTime、displayName、
 *   description、users（null）、groups、roles、domains 七个字段；停用的角色仍在令牌里、标
 *   `isEnabled:false`；别的组织的角色可能出现在本组织用户的令牌里。
 * - 刷新令牌和访问令牌同一把钥匙签，但头部没有 `kid`，有效期 7 天。
 * - 公钥文件每把 RSA 钥匙正好是 alg、e、kid、kty、n、use、x5c。x5c 默认是不透明的占位
 *   base64：被测代码从不解码它（D1）；要真证书时用 selfSignedX5c。
 * 用户 id、client id 都是合成值；真 Casdoor 的令牌形状由第 3 步的 test:oauth 用真令牌核对。
 */
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { clock, identityFixture } from "./identity-fixture.js";

export { clock };
export const RESOURCE = "http://127.0.0.1:18080/mcp";
export const ISSUER = "http://127.0.0.1:18081";
export const ORG_A = "demo-org";
export const ORG_B = "demo-org-b";
export const CLIENT_A = "synthetic-mcp-client-a";
export const CLIENT_B = "synthetic-mcp-client-b";
export const WEB_A = "synthetic-web-client-a";
export const WEB_B = "synthetic-web-client-b";
export const SUB_A = "00000000-0000-4000-8000-00000000000a";
export const SUB_B = "00000000-0000-4000-8000-00000000000b";

const rsa = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
/** Signing keys by name: one certificate per organization, organization A's second key, and keys not on file. */
export const keys: Record<string, { privateKey: KeyObject; publicKey: KeyObject }> = {
  "cert-demo-org": rsa(),
  "cert-demo-org-b": rsa(),
  // P1 没观察到 EC 证书；这把钥匙只用来走 ES256 分支。
  "cert-ec": generateKeyPairSync("ec", { namedCurve: "prime256v1" }),
  attacker: rsa(),
};
const placeholderX5c = Buffer.from("synthetic certificate placeholder, never decoded").toString(
  "base64",
);
export function casdoorJwk(kid: string, alg: "RS256" | "ES256" = "RS256") {
  return {
    use: "sig",
    ...keys[kid].publicKey.export({ format: "jwk" }),
    kid,
    alg,
    x5c: [placeholderX5c],
  };
}
/** DER TLV (X.690); two length bytes cover a certificate. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const n = body.length;
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}
/**
 * A real self-signed X.509 v3 certificate (RFC 5280 §4.1, sha256WithRSAEncryption) for the RSA
 * key `name`, base64 as x5c carries it. node:crypto can parse certificates but not create them.
 */
export function selfSignedX5c(name: string): string {
  const algorithm = der(0x30, der(0x06, Buffer.from("2a864886f70d01010b", "hex")), der(0x05));
  const cn = der(
    0x30,
    der(
      0x31,
      der(0x30, der(0x06, Buffer.from("550403", "hex")), der(0x0c, Buffer.from("synthetic"))),
    ),
  );
  const time = (value: string) => der(0x17, Buffer.from(value));
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    algorithm,
    cn,
    der(0x30, time("260101000000Z"), time("360101000000Z")),
    cn,
    keys[name].publicKey.export({ type: "spki", format: "der" }),
  );
  const signature = sign("sha256", tbs, keys[name].privateKey);
  return der(0x30, tbs, algorithm, der(0x03, Buffer.from([0]), signature)).toString("base64");
}
export const casdoorJwks = {
  keys: [
    casdoorJwk("cert-demo-org"),
    casdoorJwk("cert-demo-org-b"),
    casdoorJwk("cert-ec", "ES256"),
  ],
};

export function casdoorRole(owner: string, name: string, isEnabled = true) {
  return {
    owner,
    name,
    createdTime: "2026-11-21T20:36:44Z",
    displayName: name,
    description: "",
    users: null,
    groups: [],
    roles: [],
    domains: [],
    isEnabled,
  };
}

/** An organization A employee's access token, as Casdoor's JWT-Custom with Owner and Roles. */
export function accessClaims(): Record<string, unknown> {
  return {
    aud: [RESOURCE],
    auth_time: clock,
    azp: CLIENT_A,
    exp: clock + 900,
    iat: clock,
    iss: ISSUER,
    jti: "admin/00000000-0000-4000-8000-0000000000f1",
    nbf: clock,
    nonce: "synthetic-nonce",
    owner: ORG_A,
    roles: [casdoorRole(ORG_A, "employee")],
    scope: "openid mortise.mcp",
    sub: SUB_A,
    tokenType: "access-token",
  };
}
/** Same grant's refresh token: shares jti, aud stays [resource], lives 7 days, header has no kid. */
export function refreshClaims(): Record<string, unknown> {
  return { ...accessClaims(), exp: clock + 7 * 24 * 3600, tokenType: "refresh-token" };
}
/** Same login's ID token: aud is the client id, plus at_hash and sid. */
export function idClaims(): Record<string, unknown> {
  return {
    ...accessClaims(),
    aud: [CLIENT_A],
    at_hash: "c3ludGhldGljLWF0LWhhc2g",
    jti: "admin/00000000-0000-4000-8000-0000000000f2",
    sid: "synthetic-session",
    tokenType: "id-token",
  };
}
export const accessHeader = () => ({ alg: "RS256", kid: "cert-demo-org", typ: "JWT" });
export const refreshHeader = () => ({ alg: "RS256", typ: "JWT" });

/**
 * Independent signer; never calls production code. `key` names an entry of `keys`, or
 * "hs256-with-public-key" for the classic HMAC-with-the-RSA-public-key confusion.
 */
export function casdoorSign(
  payload: unknown,
  header: Record<string, unknown> = accessHeader(),
  key = "cert-demo-org",
): string {
  const h = Buffer.from(JSON.stringify(header)).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return signSegments(h, p, key);
}
/** Signs already encoded segments, for payload bytes that are not a JSON serialization. */
export function signSegments(h: string, p: string, key = "cert-demo-org"): string {
  const input = Buffer.from(`${h}.${p}`);
  const signature =
    key === "hs256-with-public-key"
      ? createHmac(
          "sha256",
          keys["cert-demo-org"].publicKey.export({ format: "pem", type: "spki" }),
        )
          .update(input)
          .digest()
      : key === "cert-ec"
        ? sign("sha256", input, { key: keys[key].privateKey, dsaEncoding: "ieee-p1363" })
        : sign("sha256", input, keys[key].privateKey);
  return `${h}.${p}.${signature.toString("base64url")}`;
}

/** 02's identity fixture plus an `oauth` block for two Casdoor organizations. */
export function oauthFixture() {
  const base = identityFixture();
  writeFileSync(join(base.dir, "casdoor-jwks.json"), JSON.stringify(casdoorJwks));
  const raw = {
    ...base.raw,
    allowedHosts: ["127.0.0.1:18080"],
    approvalBaseUrl: "http://127.0.0.1:18080/approvals",
    oauth: {
      id: "casdoor-mcp",
      resource: RESOURCE,
      issuer: ISSUER,
      jwksFile: "casdoor-jwks.json",
      requiredScope: "mortise.mcp",
      maxTokenLifetimeSeconds: 900,
      organizations: {
        [ORG_A]: {
          tenantId: "tenant-casdoor-a",
          clients: [CLIENT_A],
          webClientId: WEB_A,
          kids: ["cert-demo-org", "cert-ec"],
          roles: [
            { casdoor: "approver", role: "approver", rolesBySystem: { synthetic: "reviewer" } },
            { casdoor: "employee", role: "member" },
          ],
        },
        [ORG_B]: {
          tenantId: "tenant-casdoor-b",
          clients: [CLIENT_B],
          webClientId: WEB_B,
          kids: ["cert-demo-org-b"],
          roles: [
            { casdoor: "employee", role: "member" },
            { casdoor: "approver", role: "approver" },
          ],
        },
      },
      tools: ["read"],
      web: {
        authorizationEndpoint: `${ISSUER}/login/oauth/authorize`,
        tokenEndpoint: "http://casdoor:8000/api/login/oauth/access_token",
      },
    },
  };
  const registry = { registeredTools: ["read"], systems: ["synthetic"], baseDirectory: base.dir };
  const load = (value: unknown = raw) => loadRequestConfig(JSON.stringify(value), registry);
  return {
    dir: base.dir,
    raw,
    registry,
    load,
    credential: base.credential,
    otherCredential: base.otherCredential,
  };
}
