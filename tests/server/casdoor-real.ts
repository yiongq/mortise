/**
 * spec 12 第 3 步 test:oauth 的真 Casdoor 辅助：读本轮生成目录，按 Casdoor 登录页的写法无头拿授权码、换令牌，
 * 调管理接口。只给 *.oauth.test.ts 用；目录由 packages/server/demo/oauth-test.sh 经 DEMO_RUN_DIR 传进来，
 * 里面是 packages/server/demo/casdoor.mjs setup / up 写的文件。
 * 密码和 clientSecret 只在内存里用：这里抛的错误只带 HTTP 状态和 Casdoor 的提示，不带请求体。
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ISSUER = "http://127.0.0.1:18081";
/** test:oauth 的客户端用的回环回调；Casdoor 比对回环地址时不看端口（E28）。 */
export const MCP_REDIRECT = "http://127.0.0.1:47801/callback";
/**
 * 初始化文件给 MCP 应用登记的全部回调：上面那条，加 mcp-remote 的两条（回调路径 `/oauth/callback`，
 * macOS 上默认主机是 localhost，带 `--host 127.0.0.1` 时是 127.0.0.1；端口由它的令牌键算出，不写，E11、P3）。
 */
export const MCP_REDIRECTS = [
  MCP_REDIRECT,
  "http://127.0.0.1/oauth/callback",
  "http://localhost/oauth/callback",
];
export const WEB_REDIRECT = "http://127.0.0.1:18080/login/oidc/callback";

const directory = process.env.DEMO_RUN_DIR;
if (!directory || !existsSync(join(directory, "oauth-config.json")))
  throw new Error(
    "DEMO_RUN_DIR with a running Casdoor is required: run pnpm run test:oauth, which starts it.",
  );
export const RUN_DIR: string = directory;
export const runFile = (...parts: string[]) => join(RUN_DIR, ...parts);
const json = <T>(...parts: string[]): T => JSON.parse(readFileSync(runFile(...parts), "utf8")) as T;

export const users = json<Record<string, string>>("casdoor-users.json");
export const clients =
  json<Record<string, { organization: string; clientId: string; cert: string }>>(
    "casdoor-clients.json",
  );
export const project = /^COMPOSE_PROJECT_NAME=(\S+)$/m.exec(
  readFileSync(runFile("compose.env"), "utf8"),
)![1];
export const container = (service: string) => `${project}-${service}-1`;

interface InitData {
  organizations: { name: string }[];
  certs: { name: string; certificate: string; privateKey: string }[];
  applications: { name: string; organization: string; clientSecret: string }[];
  users: { owner: string; name: string; password: string }[];
}
export const initData = json<InitData>("casdoor-conf", "init_data.json");

/** Every generated secret, plus each base64 line of the private keys, for leak scans. */
export function secretMarkers(): string[] {
  const appConf = readFileSync(runFile("casdoor-conf", "app.conf"), "utf8");
  const quoted = (key: string) => new RegExp(`^${key} = "([^"]+)"$`, "m").exec(appConf)![1];
  const markers = [
    readFileSync(runFile("casdoor-admin-password"), "utf8").trim(),
    readFileSync(runFile("casdoor-db-secret", "casdoor-db-password"), "utf8").trim(),
    quoted("radiusSecret"),
    quoted("initAdminPassword"),
    /password=(\S+)/.exec(appConf)![1],
    ...initData.applications.map((app) => app.clientSecret),
    ...initData.users.map((user) => user.password),
  ];
  for (const cert of initData.certs) {
    markers.push(cert.privateKey.trim());
    for (const line of cert.privateKey.split("\n"))
      if (/^[A-Za-z0-9+/=]{40,}$/.test(line)) markers.push(line);
  }
  if (markers.some((marker) => marker.length < 16)) throw new Error("generated secret too short");
  return markers;
}

export interface CasdoorReply {
  status: number;
  // Casdoor answers JSON objects; tests read the fields they need.
  body: Record<string, any>;
}

/** One browser-like session: keeps Casdoor's session cookie, never follows redirects. */
export class CasdoorSession {
  private cookie = "";
  /** The demo Casdoor by default; deploy-casdoor.oauth.test.ts starts its own. */
  constructor(private readonly base = ISSUER) {}
  async request(
    method: "GET" | "POST",
    path: string,
    options: {
      query?: Record<string, string>;
      json?: unknown;
      form?: Record<string, string>;
    } = {},
  ): Promise<CasdoorReply> {
    const url = new URL(path, this.base);
    for (const [key, value] of Object.entries(options.query ?? {}))
      url.searchParams.set(key, value);
    const headers: Record<string, string> = {};
    if (this.cookie) headers.cookie = this.cookie;
    let body: string | undefined;
    if (options.json !== undefined) {
      body = JSON.stringify(options.json);
      headers["content-type"] = "application/json";
    } else if (options.form) {
      body = new URLSearchParams(options.form).toString();
      headers["content-type"] = "application/x-www-form-urlencoded";
    }
    const init: RequestInit = { method, headers, redirect: "manual" };
    if (body !== undefined) init.body = body;
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      if (pair.startsWith("casdoor_session_id=")) this.cookie = pair;
    }
    const text = await response.text();
    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(text) as Record<string, any>;
    } catch {
      parsed = { text };
    }
    return { status: response.status, body: parsed };
  }
}

async function signIn(
  application: string,
  organization: string,
  username: string,
  password: string,
) {
  const session = new CasdoorSession();
  const reply = await session.request("POST", "/api/login", {
    json: {
      application,
      organization,
      username,
      password,
      type: "login",
      signinMethod: "Password",
    },
  });
  if (reply.body.status !== "ok")
    throw new Error(`sign-in of ${organization}/${username} failed: ${String(reply.body.msg)}`);
  return session;
}
/** The global admin `built-in/admin` (its password is in the run directory). */
export const adminSession = () =>
  signIn(
    "app-built-in",
    "built-in",
    "admin",
    readFileSync(runFile("casdoor-admin-password"), "utf8").trim(),
  );
export const userSession = (application: string, id: string) => {
  const [organization, username] = id.split("/");
  return signIn(application, organization, username, users[id]);
};

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/**
 * What the Casdoor sign-in page does after the password form: POST /api/login with type=code.
 * The query names are camelCase (`clientId`, `redirectUri`, `responseType`; P1), the PKCE and
 * resource ones snake_case. `customScopes` is empty, so there is no consent step (E16).
 */
export async function authorizationCode(options: {
  application: string;
  user: string;
  password?: string;
  clientId?: string;
  redirectUri?: string;
  scope?: string;
  resource?: string;
  challenge: string;
  state?: string;
  nonce?: string;
}): Promise<{ code?: string; message?: string }> {
  const [organization, username] = options.user.split("/");
  const reply = await new CasdoorSession().request("POST", "/api/login", {
    query: {
      clientId: options.clientId ?? clients[options.application].clientId,
      responseType: "code",
      redirectUri: options.redirectUri ?? MCP_REDIRECT,
      type: "code",
      scope: options.scope ?? "openid mortise.mcp",
      state: options.state ?? "synthetic-state",
      nonce: options.nonce ?? "synthetic-nonce",
      code_challenge_method: "S256",
      code_challenge: options.challenge,
      ...(options.resource === undefined ? {} : { resource: options.resource }),
    },
    json: {
      application: options.application,
      organization,
      username,
      password: options.password ?? users[options.user],
      type: "code",
      signinMethod: "Password",
    },
  });
  return reply.body.status === "ok" && typeof reply.body.data === "string"
    ? { code: reply.body.data }
    : { message: String(reply.body.msg) };
}

export const tokenRequest = (form: Record<string, string>) =>
  new CasdoorSession().request("POST", "/api/login/oauth/access_token", { form });

export interface CasdoorTokens {
  access_token: string;
  refresh_token: string;
  id_token: string;
  scope: string;
}
/** Authorization code + PKCE + resource for a public client, no client secret. */
export async function mintTokens(
  application: string,
  user: string,
  options: { resource?: string; scope?: string; password?: string } = {},
): Promise<CasdoorTokens> {
  const { verifier, challenge } = pkce();
  const issued = await authorizationCode({ ...options, application, user, challenge });
  if (!issued.code) throw new Error(`no authorization code for ${user}: ${issued.message}`);
  const reply = await tokenRequest({
    grant_type: "authorization_code",
    client_id: clients[application].clientId,
    code: issued.code,
    code_verifier: verifier,
    redirect_uri: MCP_REDIRECT,
    ...(options.resource === undefined ? {} : { resource: options.resource }),
  });
  if (reply.status !== 200) throw new Error(`token request failed: ${String(reply.body.error)}`);
  return reply.body as CasdoorTokens;
}

export function decodeJwt(token: string): {
  header: Record<string, unknown>;
  payload: Record<string, any>;
} {
  const [header, payload] = token.split(".");
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString()) as Record<string, unknown>,
    payload: JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, any>,
  };
}
/** `owner/name` of each role in a token, with "(off)" for a disabled one. */
export const roleIds = (token: string): string[] =>
  (decodeJwt(token).payload.roles ?? []).map(
    (role: { owner: string; name: string; isEnabled: boolean }) =>
      `${role.owner}/${role.name}${role.isEnabled ? "" : "(off)"}`,
  );

/** Reads a role as the given admin, applies `change`, writes it back; Casdoor returns "Affected". */
export async function editRole(
  session: CasdoorSession,
  id: string,
  change: (role: Record<string, any>) => Record<string, any>,
): Promise<CasdoorReply> {
  const current = await session.request("GET", "/api/get-role", { query: { id } });
  return session.request("POST", "/api/update-role", {
    query: { id },
    json: change(current.body.data as Record<string, any>),
  });
}
