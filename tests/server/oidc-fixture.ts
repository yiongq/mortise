/**
 * 仿授权服务器：Casdoor（v4.30.0）的授权回调和令牌端点，供 spec 12 第 4 步审批网页「用公司账号登录」
 * 的测试。只仿下面几条，别的行为不仿；出处在 docs/architecture/12-mcp-oauth-desktop/evidence.md：
 * - 授权码只能换一次，第二次回 400 `invalid_grant`；校验串对不上也回 400，但不作废授权码；令牌端点
 *   不核 redirect_uri（E28 的 P1 实测）。公开客户端不带密钥、只用 PKCE 能换（§P1「实际结果」）。
 * - ID 令牌：头 typ `JWT`、alg RS256、kid 是证书名（E12 的 P1 实测）；`aud` 是 `[client id]`（E8 的
 *   P1 实测）；`tokenType` 是 `id-token`（§P1「实际结果」）；`iat` 是发码时刻，有效期 900 秒（E15
 *   的 P1 实测）；`owner`、`roles` 的形状同 E12。
 * - 第 3 步在真 Casdoor v4.30.0 和系统 Chrome 上实测一致（evidence E7、E12，test:oauth 的用例
 *   「12 验收 14: 真 Casdoor 上 SDK 客户端登录到同参重试只执行一次」）：回调带 RFC 9207 的 `iss`；
 *   令牌响应正好 `{access_token, id_token, refresh_token, token_type, expires_in, scope}` 六项，
 *   带 Content-Length；ID 令牌里有 `azp`（等于 client id）、`jti`（形如 `admin/<uuid>`）、
 *   `nonce`。`sid`、`at_hash` 只为凑形状。
 * 换令牌的 form 参数是 grant_type、client_id、code、code_verifier、redirect_uri，不带密钥。另外能按
 * 用例让令牌端点不回话、回超大或 gzip 压缩的响应、回重定向：这些是测试手段，不是 Casdoor 的行为。
 * 用户、client id 都是合成值。
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";
import { casdoorRole, casdoorSign, ISSUER } from "./oauth-fixture.js";

/**
 * oversize: over 64 KiB without Content-Length (chunked). oversize-declared: declares over 64 KiB,
 * sends the JSON and holds the rest. gzip-bomb: gzip, small on the wire, over 64 KiB unzipped.
 */
export type TokenBehavior =
  | "normal"
  | "hang"
  | "oversize"
  | "oversize-declared"
  | "gzip"
  | "gzip-bomb"
  | "redirect";
export interface GrantOptions {
  organization: string;
  sub: string;
  roles?: { owner: string; name: string; isEnabled?: boolean }[];
  /** Replaces these ID token claims after the defaults; `undefined` deletes one. */
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
  /** Signing key name in oauth-fixture's `keys`; defaults to the organization's certificate. */
  key?: string;
  behavior?: TokenBehavior;
  /** Issue time; defaults to the server clock. */
  iat?: number;
}
interface Grant extends GrantOptions {
  clientId: string;
  challenge: string;
  nonce: string;
  issuedAt: number;
  used: boolean;
}

/** Default signing certificate per organization, as P1 named them. */
const CERTIFICATES: Record<string, string> = {
  "demo-org": "cert-demo-org",
  "demo-org-b": "cert-demo-org-b",
};

export async function startAuthorizationServer(options: {
  now: () => number;
  /** 可选的续期应答，由 mcp-consent 用例复现轮换、拒绝和暂时故障。 */
  refresh?: (form: Record<string, string>) => Promise<{ status: number; body: unknown }>;
}) {
  const grants = new Map<string, Grant>();
  /** Every token request as received: its form fields, for assertions on what we sent. */
  const requests: Record<string, string>[] = [];
  /** Responses held open by "hang" and "oversize-declared"; release() ends them. */
  const held: ServerResponse[] = [];
  /** Held responses whose client hung up before release(). */
  let hungUp = 0;
  function hold(res: ServerResponse) {
    held.push(res);
    res.on("close", () => {
      const at = held.indexOf(res);
      if (at < 0) return;
      held.splice(at, 1);
      hungUp++;
    });
  }
  /** Hits on the redirect target: must stay zero, the client never follows. */
  let followed = 0;
  /** Everything issued, so tests can scan for every secret this server handed out. */
  const issued: string[] = [];

  function idToken(grant: Grant): string {
    const certificate = CERTIFICATES[grant.organization] ?? "cert-demo-org";
    const claims: Record<string, unknown> = {
      at_hash: "c3ludGhldGljLWF0LWhhc2g",
      aud: [grant.clientId],
      auth_time: grant.issuedAt,
      azp: grant.clientId,
      exp: grant.issuedAt + 900,
      iat: grant.issuedAt,
      iss: ISSUER,
      jti: `admin/${randomUUID()}`,
      nbf: grant.issuedAt,
      nonce: grant.nonce,
      owner: grant.organization,
      roles: (grant.roles ?? [{ owner: grant.organization, name: "approver" }]).map((r) =>
        casdoorRole(r.owner, r.name, r.isEnabled ?? true),
      ),
      scope: "openid",
      sid: randomBytes(32).toString("hex"),
      sub: grant.sub,
      tokenType: "id-token",
    };
    for (const [name, value] of Object.entries(grant.claims ?? {}))
      if (value === undefined) delete claims[name];
      else claims[name] = value;
    return casdoorSign(
      claims,
      { alg: "RS256", kid: certificate, typ: "JWT", ...grant.header },
      grant.key ?? certificate,
    );
  }

  function json(res: ServerResponse, status: number, body: unknown) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(text)),
    });
    res.end(text);
  }

  const server = createServer((req, res) => {
    if (req.url === "/elsewhere") {
      followed++;
      json(res, 200, { id_token: "followed-redirect" });
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const form = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
      requests.push(form);
      if (
        options.refresh &&
        req.method === "POST" &&
        req.url === "/api/login/oauth/access_token" &&
        form.grant_type === "refresh_token"
      ) {
        void options.refresh(form).then(
          ({ status, body }) => json(res, status, body),
          () => json(res, 500, { error: "server_error" }),
        );
        return;
      }
      const grant = grants.get(form.code ?? "");
      if (grant?.behavior === "hang") {
        hold(res);
        return;
      }
      if (grant?.behavior === "redirect") {
        res.writeHead(302, { location: "/elsewhere" });
        res.end();
        return;
      }
      if (
        req.method !== "POST" ||
        req.url !== "/api/login/oauth/access_token" ||
        form.grant_type !== "authorization_code" ||
        !grant ||
        grant.used ||
        form.client_id !== grant.clientId ||
        createHash("sha256")
          .update(form.code_verifier ?? "")
          .digest("base64url") !== grant.challenge
      ) {
        // Casdoor names the code and the challenge in its error text; we must never echo it.
        json(res, 400, {
          error: "invalid_grant",
          error_description: `synthetic error for ${form.code ?? ""} ${form.code_verifier ?? ""}`,
        });
        return;
      }
      grant.used = true;
      const id = idToken(grant);
      const access = `synthetic-access-${randomBytes(24).toString("base64url")}`;
      const refresh = `synthetic-refresh-${randomBytes(24).toString("base64url")}`;
      issued.push(id, access, refresh);
      const body = {
        access_token: access,
        id_token: id,
        refresh_token: refresh,
        token_type: "Bearer",
        expires_in: 900,
        scope: "openid",
      };
      const text = JSON.stringify(body);
      if (grant.behavior === "oversize") {
        // writeHead without Content-Length, so Node sends it chunked.
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...body, padding: "x".repeat(64 * 1024) }));
      } else if (grant.behavior === "oversize-declared") {
        res.writeHead(200, {
          "content-type": "application/json",
          "content-length": String(64 * 1024 + 1),
        });
        res.write(text);
        hold(res);
      } else if (grant.behavior === "gzip" || grant.behavior === "gzip-bomb") {
        // Trailing whitespace keeps the bomb valid JSON: only the size can fail it.
        const zipped = gzipSync(grant.behavior === "gzip" ? text : text + " ".repeat(1024 * 1024));
        res.writeHead(200, {
          "content-type": "application/json",
          "content-encoding": "gzip",
          "content-length": String(zipped.length),
        });
        res.end(zipped);
      } else json(res, 200, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  const base = `http://127.0.0.1:${address.port}`;

  return {
    tokenEndpoint: `${base}/api/login/oauth/access_token`,
    requests,
    issued,
    get followed() {
      return followed;
    },
    /** Held responses still open. */
    get held() {
      return held.length;
    },
    get hungUp() {
      return hungUp;
    },
    /**
     * What a browser does at Casdoor: take our 303 Location, log the user in, and come back.
     * Returns the callback path and query (`code`, `state`, `iss`) and the code itself.
     */
    authorize(location: string, grant: GrantOptions): { callback: string; code: string } {
      const url = new URL(location);
      const query = url.searchParams;
      const code = randomBytes(10).toString("hex");
      issued.push(code);
      grants.set(code, {
        ...grant,
        clientId: query.get("client_id") ?? "",
        challenge: query.get("code_challenge") ?? "",
        nonce: query.get("nonce") ?? "",
        issuedAt: grant.iat ?? options.now(),
        used: false,
      });
      const redirect = new URL(query.get("redirect_uri") ?? "");
      const back = new URLSearchParams({ code, state: query.get("state") ?? "", iss: ISSUER });
      return { callback: `${redirect.pathname}?${back.toString()}`, code };
    },
    /** Answers every held request with 503, or cuts it off if its headers are out. */
    release() {
      for (const res of held.splice(0))
        if (res.headersSent) res.destroy();
        else json(res, 503, { error: "released" });
    },
    async close() {
      for (const res of held.splice(0)) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
