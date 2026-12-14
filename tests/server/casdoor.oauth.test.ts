// spec 12 第 3 步：真 Casdoor（compose.demo.yaml 的 casdoor、casdoor-db）上的端到端和核对，只经 test:oauth 跑。
// packages/server/demo/oauth-test.sh 起 Casdoor、经 DEMO_RUN_DIR 给出本轮生成目录，跑完删掉；
// 业务库同 test:pg 用 TEST_DATABASE_URL。服务在本进程里起，用本轮生成的 serve-config.json 和 oauth 配置块，
// 另开 03 的审批网页和公司账号登录；主管那一步用系统 Chrome（同 test:browser，不下载浏览器）。
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  auth,
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { chromium, type Browser, type Cookie } from "@playwright/test";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import YAML from "yaml";
import { exportAudit, verifyAuditExport } from "../../packages/core/src/audit-export.js";
import { createGovernance } from "../../packages/core/src/governance.js";
import {
  createFailedDeliveryReader,
  createWebSessionStore,
} from "../../packages/core/src/index.js";
import { createAdminPool, installForTest, type Pool } from "../../packages/core/test/postgres.js";
import { loadRequestConfig, type LoadedOAuthResource } from "../../packages/server/src/config.js";
import { createHttpServer } from "../../packages/server/src/http.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import {
  IdentityFailure,
  InsufficientScope,
  verifyOAuthAccessToken,
} from "../../packages/server/src/token.js";
import {
  adminSession,
  authorizationCode,
  CasdoorSession,
  clients,
  container,
  decodeJwt,
  editRole,
  ISSUER,
  MCP_REDIRECT,
  MCP_REDIRECTS,
  mintTokens,
  pkce,
  project,
  roleIds,
  RUN_DIR,
  runFile,
  secretMarkers,
  tokenRequest,
  users,
  userSession,
  WEB_REDIRECT,
} from "./casdoor-real.js";
import {
  accessClaims,
  accessHeader,
  casdoorJwk,
  casdoorRole,
  idClaims,
  refreshClaims,
  refreshHeader,
} from "./oauth-fixture.js";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const MCP_APPS = ["mortise-mcp-a", "mortise-mcp-b"];
const WEB_APPS = ["mortise-web-a", "mortise-web-b"];
const DIGEST = "sha256:97305c39e379c9417468be1df82582bb46bff9cbaf11b8d5f5e41dc601a5f63d";
const DATABASE_IMAGE =
  "postgres:18.6@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42";
const REFUSED_SIGNUP = "The application does not allow to sign up new account";
/** The login-page HTML and CSS fields an application has in v4.30.0 (E22). */
const PAGE_FIELDS = [
  "headerHtml",
  "pageHtml",
  "signupHtml",
  "signinHtml",
  "footerHtml",
  "formCss",
  "formCssMobile",
  "formSideHtml",
];
/** Claims Casdoor's default JWT format carries and JWT-Custom with Owner, Roles must not (E12). */
const PERSONAL = [
  "email",
  "emailVerified",
  "phone",
  "countryCode",
  "address",
  "addresses",
  "idCard",
  "idCardType",
  "realName",
  "birthday",
  "region",
  "location",
  "lastSigninIp",
  "createdIp",
  "avatar",
  "name",
  "displayName",
  "properties",
];

const systems = createRuntimeSystems({ demoEnabled: true });
const connector = systems[0]!.connector;
const AUDIT_KEY_ID = "synthetic-casdoor-audit";
const auditKeys = generateKeyPairSync("ed25519");
let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let server: {
  base: string;
  /** The approval web's origin: localhost, so Casdoor (127.0.0.1) sends the browser back cross-site. */
  web: string;
  oauth: LoadedOAuthResource;
  close: () => Promise<void>;
};
/** Every request to the company-login callback, as the server received it. */
const callbacks: { url: string; headers: IncomingHttpHeaders }[] = [];
/** mortise-web-a as registered, kept while 验收 14's temporary callback is in (afterAll's fallback). */
let webAppToRestore: Record<string, any> | undefined;

function docker(...args: string[]): string {
  const result = spawnSync("docker", args, { encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`docker ${args[0]} ${args[1] ?? ""} failed`);
  return result.stdout;
}
const inspect = (name: string) => JSON.parse(docker("inspect", name))[0];

async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  return address.port;
}

beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  await admin.query(
    readFileSync(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
  );
  const serveConfig = JSON.parse(readFileSync(runFile("serve-config.json"), "utf8"));
  const oauth = JSON.parse(readFileSync(runFile("oauth-config.json"), "utf8"));
  // The SDK client insists the PRM resource is the URL it connects to, so the resource is this port.
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const web = `http://localhost:${port}`;
  const core = createGovernance({
    pool: installed.pools.mortise_app,
    systems,
    signer: { keyId: AUDIT_KEY_ID, privateKey: auditKeys.privateKey },
    approvalBaseUrl: `${web}/approvals`,
  });
  // 03's CSRF key: 32 random bytes, 0600, in the run directory (outside the repository).
  writeFileSync(runFile("web-csrf.key"), randomBytes(32), { mode: 0o600 });
  chmodSync(runFile("web-csrf.key"), 0o600);
  const config = loadRequestConfig(
    JSON.stringify({
      ...serveConfig,
      allowedHosts: [...serveConfig.allowedHosts, `127.0.0.1:${port}`, `localhost:${port}`],
      allowedOrigins: [...serveConfig.allowedOrigins, web],
      approvalBaseUrl: `${web}/approvals`,
      web: { origin: web, csrfKeyFile: "web-csrf.key" },
      oauth: {
        ...oauth,
        resource: `${base}/mcp`,
        // Outside compose there is no `casdoor` host: the template's path, on the published port.
        web: {
          ...oauth.web,
          tokenEndpoint: new URL(new URL(oauth.web.tokenEndpoint).pathname, ISSUER).href,
        },
      },
    }),
    { registeredTools: ["demo_read", "demo_write"], systems: ["demo"], baseDirectory: RUN_DIR },
  );
  const http = createHttpServer({
    config,
    connectors: [connector],
    governance: core,
    approvals: core,
    web: {
      sessions: createWebSessionStore({ pool: installed.pools.mortise_app }),
      failedDeliveries: createFailedDeliveryReader({ pool: installed.pools.mortise_app, systems }),
    },
  });
  http.on("request", (req) => {
    if (req.url?.startsWith("/login/oidc/callback"))
      callbacks.push({ url: req.url, headers: { ...req.headers } });
  });
  await new Promise<void>((resolve) => http.listen(port, "127.0.0.1", resolve));
  server = {
    base,
    web,
    oauth: config.oauth!,
    close: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
});
afterAll(async () => {
  await server?.close();
  if (admin) {
    await admin.query("DROP SCHEMA IF EXISTS demo CASCADE");
    await admin.end();
  }
  await installed?.cleanup();
});

/** The official SDK's OAuth client provider for a pre-registered public client, kept in memory. */
class HeadlessProvider implements OAuthClientProvider {
  readonly redirectUrl = MCP_REDIRECT;
  readonly clientMetadata = {
    client_name: "synthetic headless client",
    redirect_uris: [MCP_REDIRECT],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  authorizationUrl?: URL;
  private stored?: StoredOAuthTokens;
  private verifier = "";
  private discovery?: OAuthDiscoveryState;
  constructor(private readonly clientId: string) {}
  state() {
    return randomBytes(16).toString("base64url");
  }
  clientInformation() {
    return { client_id: this.clientId };
  }
  tokens() {
    return this.stored;
  }
  saveTokens(tokens: StoredOAuthTokens) {
    this.stored = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.discovery = state;
  }
  discoveryState() {
    return this.discovery;
  }
  invalidateCredentials(scope: string) {
    if (scope === "tokens" || scope === "all") this.stored = undefined;
  }
}

/** What the user does on Casdoor's sign-in page for the SDK's authorization URL, done headless. */
async function signInFor(url: URL, user: string): Promise<{ code?: string; message?: string }> {
  expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/login/oauth/authorize`);
  const query = url.searchParams;
  expect(query.get("response_type")).toBe("code");
  expect(query.get("code_challenge_method")).toBe("S256");
  const clientId = query.get("client_id")!;
  const application = Object.keys(clients).find((name) => clients[name].clientId === clientId)!;
  return authorizationCode({
    application,
    user,
    clientId,
    redirectUri: query.get("redirect_uri")!,
    scope: query.get("scope")!,
    resource: query.get("resource")!,
    challenge: query.get("code_challenge")!,
    state: query.get("state")!,
    nonce: "",
  });
}

async function connect(provider: HeadlessProvider) {
  const client = new Client(
    { name: "synthetic-casdoor", version: "1" },
    { capabilities: {}, versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { authProvider: provider }),
  );
  expect(client.getProtocolEra()).toBe("modern");
  expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
  return client;
}

/** POST /mcp tools/list with a bearer token, as the transport would send it. */
function listWith(token: string) {
  return fetch(`${server.base}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
}

function verifyError(token: string): unknown {
  try {
    verifyOAuthAccessToken(server.oauth, token);
    return undefined;
  } catch (error) {
    return error;
  }
}

const getApp = async (session: CasdoorSession, name: string) =>
  (await session.request("GET", "/api/get-application", { query: { id: `admin/${name}` } })).body
    .data as Record<string, any>;
const putApp = (session: CasdoorSession, name: string, data: Record<string, any>) =>
  session.request("POST", "/api/update-application", {
    query: { id: `admin/${name}` },
    json: data,
  });

async function setForbidden(id: string, forbidden: boolean) {
  const session = await adminSession();
  const user = await session.request("GET", "/api/get-user", { query: { id } });
  const updated = await session.request("POST", "/api/update-user", {
    query: { id, columns: "is_forbidden" },
    json: { ...user.body.data, isForbidden: forbidden },
  });
  expect(updated.body.status).toBe("ok");
}

/** What one company login looked like from the browser and the server; tokens stay in memory. */
interface CompanyLogin {
  /** Casdoor's authorization URL as Chrome opened it (our start's 303). */
  authorize: URL;
  /** `__Host-mortise-oidc` as Chrome stored it while the Casdoor page was open. */
  oidcCookie?: Cookie;
  /** Our cookies after the decision: the session one is there, the oidc one is gone. */
  cookies: Cookie[];
  /** The token endpoint's answer to the service's one exchange (spec 12 §用公司账号登录). */
  exchanges: { status: number; contentLength: string | null; text: string }[];
}

/**
 * The approver opens the approval link in system Chrome, is sent to the login page, follows
 * 「用公司账号登录」, signs in on Casdoor's own page, comes back through the callback and presses
 * 批准: 03's form POST with its CSRF field and the browser's own Origin and Sec-Fetch-Site.
 * For this login only, mortise-web-a's one callback is the web callback on localhost: the approval web
 * is on localhost and Casdoor on 127.0.0.1, two sites, so the way back is cross-site as in a
 * deployment.
 */
async function approveInBrowser(approvalUrl: string, user: string): Promise<CompanyLogin> {
  const casdoor = await adminSession();
  const registered = await getApp(casdoor, "mortise-web-a");
  const exchanges: CompanyLogin["exchanges"] = [];
  const realFetch = globalThis.fetch;
  const tokenEndpoint = server.oauth.web!.tokenEndpoint;
  // Pass-through: the service's own fetch to the token endpoint, with a copy of the answer kept.
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const response = await realFetch(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (url === tokenEndpoint)
      exchanges.push({
        status: response.status,
        contentLength: response.headers.get("content-length"),
        text: await response.clone().text(),
      });
    return response;
  });
  let browser: Browser | undefined;
  let result: CompanyLogin;
  let restored: unknown;
  try {
    webAppToRestore = registered;
    expect(
      (
        await putApp(casdoor, "mortise-web-a", {
          ...registered,
          redirectUris: [`${server.web}/login/oidc/callback`],
        })
      ).body.status,
    ).toBe("ok");
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    let authorize: URL | undefined;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        request.isNavigationRequest() &&
        `${url.origin}${url.pathname}` === `${ISSUER}/login/oauth/authorize`
      )
        authorize = url;
    });
    await page.goto(approvalUrl);
    expect(new URL(page.url()).pathname).toBe("/login");
    await page.getByRole("link", { name: "用公司账号登录 · demo-org", exact: true }).click();
    const form = page.locator("form").filter({ has: page.locator("input[type=password]") });
    await form.locator("input[type=password]").waitFor();
    const oidcCookie = (await context.cookies(server.web)).find(
      (cookie) => cookie.name === "__Host-mortise-oidc",
    );
    await form
      .locator("input:not([type=password]):not([type=hidden]):not([type=checkbox])")
      .first()
      .fill(user.split("/")[1]);
    // Not fill(): Playwright writes fill("<value>") into the call log that a timeout error prints.
    // insertText does not log its text.
    const password = form.locator("input[type=password]");
    await password.focus();
    await page.keyboard.insertText(users[user]);
    expect((await password.inputValue()).length === users[user].length).toBe(true);
    await form.locator("button[type=submit]").click();
    await page.waitForURL(approvalUrl);
    const decision = `${new URL(approvalUrl).pathname}/decision`;
    const approve = page
      .locator(`form[action="${decision}"]`)
      .filter({ has: page.locator('[name="decision"][value="approved"]') });
    const decided = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === decision && response.request().method() === "POST",
    );
    await approve.locator("button[type=submit]").click();
    expect((await decided).status()).toBe(303);
    await page.getByText("已批准，等待原发起人重试").first().waitFor();
    expect(authorize).toBeDefined();
    result = {
      authorize: authorize!,
      ...(oidcCookie ? { oidcCookie } : {}),
      cookies: await context.cookies(server.web),
      exchanges,
    };
  } finally {
    // Restore only: an expect here would replace the error that brought us here. Checked below.
    spy.mockRestore();
    restored = await putApp(casdoor, "mortise-web-a", registered).then(
      (reply) => reply.body.status,
      () => "unreachable",
    );
    if (restored === "ok") webAppToRestore = undefined;
    await browser?.close();
  }
  expect(restored).toBe("ok");
  return result;
}

// 验收 14 past its timeout: vitest moves on while its body may still hold the temporary callback.
afterAll(async () => {
  if (webAppToRestore)
    expect((await putApp(await adminSession(), "mortise-web-a", webAppToRestore)).body.status).toBe(
      "ok",
    );
});

// Its own timeout: past the project's 60 seconds vitest would start the next case while this one
// still runs.
test("12 验收 14: 真 Casdoor 上 SDK 客户端登录到同参重试只执行一次", async () => {
  const provider = new HeadlessProvider(clients["mortise-mcp-a"].clientId);
  const resource = `${server.base}/mcp`;
  // Discovery: the 401 points at our PRM, the PRM at Casdoor, the SDK builds the authorization URL.
  const first = new Client(
    { name: "synthetic-casdoor", version: "1" },
    { capabilities: {}, versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(resource), {
    authProvider: provider,
  });
  await expect(first.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
  const discovered = provider.discoveryState()!;
  expect(discovered.authorizationServerUrl).toBe(ISSUER);
  expect(discovered.resourceMetadata?.resource).toBe(resource);
  expect(discovered.authorizationServerMetadata?.issuer).toBe(ISSUER);
  const url = provider.authorizationUrl!;
  expect(url.searchParams.get("resource")).toBe(resource);
  expect(url.searchParams.get("redirect_uri")).toBe(MCP_REDIRECT);
  // 第 3 步核对：SDK 2.4.0 见 Casdoor 发现文档列了 offline_access、客户端声明了刷新，就自动加上它。
  expect(url.searchParams.get("scope")).toBe("mortise.mcp offline_access");
  const issued = await signInFor(url, "demo-org/emp-a");
  expect(issued.message).toBeUndefined();
  // Casdoor's redirect carries iss (RFC 9207, E7; the browser login below sees it); handed over here.
  await transport.finishAuth(issued.code!, ISSUER);
  const tokens = provider.tokens()!;
  const access = decodeJwt(tokens.access_token).payload;
  expect(access).toMatchObject({
    aud: [resource],
    azp: clients["mortise-mcp-a"].clientId,
    owner: "demo-org",
    scope: "mortise.mcp offline_access",
    tokenType: "access-token",
  });
  const employee = verifyOAuthAccessToken(server.oauth, tokens.access_token).principal;
  expect(employee).toEqual({
    tenantId: "tenant-casdoor-a",
    userId: actorUserId(ISSUER, access.sub),
    role: "requester",
    via: "casdoor-mcp",
  });

  const args = { id: "acc14-write", value: "synthetic-acc14" };
  const client = await connect(provider);
  let approvalId: string;
  let approvalUrl: string;
  try {
    expect((await client.listTools()).tools.map((tool) => tool.name).sort()).toEqual([
      "demo_read",
      "demo_write",
      "mortise_approval_status",
    ]);
    const write = await client.callTool({ name: "demo_write", arguments: args });
    expect(write.structuredContent).toMatchObject({ kind: "pending" });
    ({ approvalId, approvalUrl } = write.structuredContent as {
      approvalId: string;
      approvalUrl: string;
    });
  } finally {
    await client.close();
  }
  expect(approvalUrl).toBe(`${server.web}/approvals/${approvalId}`);
  const ticket = await admin.query(
    "SELECT tenant_id, initiator_id, status FROM mortise.approvals WHERE id::text = $1",
    [approvalId],
  );
  expect(ticket.rows).toEqual([
    { tenant_id: "tenant-casdoor-a", initiator_id: employee.userId, status: "pending" },
  ]);

  // The approver demo-org/mgr-a: approval link → login page → Casdoor → callback → 批准.
  const login = await approveInBrowser(approvalUrl, "demo-org/mgr-a");
  // Our start's 303 as Chrome followed it, and the cookie it set: Chrome keeps a __Host- cookie
  // on http://localhost (a secure context), with the attributes spec 12 §用公司账号登录 gives.
  expect(login.authorize.searchParams.get("redirect_uri")).toBe(
    `${server.web}/login/oidc/callback`,
  );
  expect(login.oidcCookie && [login.oidcCookie.secure, login.oidcCookie.httpOnly]).toEqual([
    true,
    true,
  ]);
  expect([login.oidcCookie?.sameSite, login.oidcCookie?.path]).toEqual(["Lax", "/"]);
  // Casdoor's way back: one top-level GET, cross-site, with `iss` and without Origin (an Origin
  // other than ours would be a 403 at the boundary), carrying the Lax cookie.
  expect(callbacks).toHaveLength(1);
  const back = callbacks[0];
  const query = new URL(back.url, server.web).searchParams;
  expect([...query.keys()].sort()).toEqual(["code", "iss", "state"]);
  expect(query.get("iss")).toBe(ISSUER);
  expect(query.get("state") === login.authorize.searchParams.get("state")).toBe(true);
  expect(back.headers.origin).toBeUndefined();
  expect([back.headers["sec-fetch-site"], back.headers["sec-fetch-mode"]]).toEqual([
    "cross-site",
    "navigate",
  ]);
  const sent = String(back.headers.cookie ?? "").split(/;\s*/);
  expect(sent.some((cookie) => cookie.startsWith("__Host-mortise-oidc="))).toBe(true);
  // The token endpoint's answer to the service: JSON with a Content-Length; the ID token carries
  // azp, nonce and jti as the fake authorization server of step 4 assumed.
  expect(login.exchanges).toHaveLength(1);
  const [exchange] = login.exchanges;
  expect(exchange.status).toBe(200);
  expect(exchange.contentLength).toBe(String(Buffer.byteLength(exchange.text)));
  const answer = JSON.parse(exchange.text) as Record<string, unknown>;
  expect(Object.keys(answer).sort()).toEqual([
    "access_token",
    "expires_in",
    "id_token",
    "refresh_token",
    "scope",
    "token_type",
  ]);
  expect([answer.token_type, answer.expires_in, answer.scope]).toEqual(["Bearer", 900, "openid"]);
  const id = decodeJwt(answer.id_token as string);
  const webClient = clients["mortise-web-a"].clientId;
  expect(id.header).toEqual({ alg: "RS256", kid: "cert-demo-org", typ: "JWT" });
  expect(id.payload).toMatchObject({
    aud: [webClient],
    azp: webClient,
    owner: "demo-org",
    tokenType: "id-token",
    iss: ISSUER,
  });
  expect(id.payload.nonce === login.authorize.searchParams.get("nonce")).toBe(true);
  expect(id.payload.jti).toMatch(/^admin\/[0-9a-f-]{36}$/);
  // Casdoor keeps the code for 300 seconds (E15); this one is spent.
  const casdoor = await adminSession();
  const rows = (
    await casdoor.request("GET", "/api/get-tokens", {
      query: { owner: "admin", p: "1", pageSize: "1000" },
    })
  ).body.data as Record<string, any>[];
  const row = rows.find((token) => token.code === query.get("code"));
  expect(row && [row.codeIsUsed, row.codeExpireIn - Date.parse(row.createdTime) / 1000]).toEqual([
    true,
    300,
  ]);
  // The session: the approver's own principal, the one his /mcp token maps to; the oidc cookie is
  // gone.
  const manager = verifyOAuthAccessToken(
    server.oauth,
    (await mintTokens("mortise-mcp-a", "demo-org/mgr-a", { resource })).access_token,
  ).principal;
  expect(manager).toEqual({
    tenantId: "tenant-casdoor-a",
    userId: actorUserId(ISSUER, id.payload.sub),
    role: "reviewer",
    via: "casdoor-mcp",
  });
  expect(manager.userId).not.toBe(employee.userId);
  const names = login.cookies.map((cookie) => cookie.name);
  expect([names.includes("__Host-mortise-session"), names.includes("__Host-mortise-oidc")]).toEqual(
    [true, false],
  );
  const sessions = await admin.query(
    "SELECT principal, actor_expires_at FROM mortise.web_sessions WHERE tenant_id = $1",
    ["tenant-casdoor-a"],
  );
  expect(sessions.rows.map((session) => session.principal)).toEqual([manager]);
  expect(sessions.rows[0].actor_expires_at.getTime()).toBe(id.payload.exp * 1000);
  const decided = await admin.query(
    "SELECT status, initiator_id, approver_id FROM mortise.approvals WHERE id::text = $1",
    [approvalId],
  );
  expect(decided.rows).toEqual([
    { status: "approved", initiator_id: employee.userId, approver_id: manager.userId },
  ]);

  // The employee retries with the same arguments: executed once, then replayed.
  const retry = await connect(provider);
  try {
    for (const kind of ["ok", "replayed"])
      expect(
        (await retry.callTool({ name: "demo_write", arguments: args })).structuredContent,
      ).toMatchObject({ kind });
  } finally {
    await retry.close();
  }
  expect(
    (await admin.query("SELECT tenant_id, owner, value FROM demo.records WHERE id = $1", [args.id]))
      .rows,
  ).toEqual([{ tenant_id: "tenant-casdoor-a", owner: employee.userId, value: args.value }]);

  // The audit export, verified offline against the signing key and the head kept outside it.
  const head = (
    await admin.query(
      "SELECT seq::int AS seq, hash FROM mortise.audit_heads WHERE tenant_id = $1",
      ["tenant-casdoor-a"],
    )
  ).rows[0];
  const chunks: string[] = [];
  await exportAudit(
    installed.pools.mortise_app,
    "tenant-casdoor-a",
    new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(String(chunk));
        callback();
      },
    }),
  );
  const exported = chunks.join("");
  expect(
    await verifyAuditExport(exported, {
      publicKeys: { [AUDIT_KEY_ID]: auditKeys.publicKey },
      tsaCaFiles: [],
      opensslBin: "openssl",
      allowUnanchored: true,
      expect: { seq: head.seq, headHash: head.hash },
    }),
  ).toMatchObject({ ok: true, baselineChecked: true });
  const events = exported
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((line) => line.type === "record")
    .map((line) => line.event as Record<string, any>);
  const approval = events.filter(
    (event) => event.kind === "approval_decision" && event.approval_id === approvalId,
  );
  expect(approval).toMatchObject([
    { initiator_id: employee.userId, approver_id: manager.userId, decision: "approved" },
  ]);
  expect(
    events
      .filter((event) => event.kind === "tool_call" && event.args_hash === approval[0].args_hash)
      .map((event) => [event.decision, event.user_id, event.role, event.via]),
  ).toEqual(
    ["PENDING", "ALLOW", "REPLAYED"].map((decision) => [
      decision,
      employee.userId,
      "requester",
      "casdoor-mcp",
    ]),
  );

  try {
    // Refresh through the SDK's own path: a rotated pair, the same principal, still lists tools.
    const old = provider.tokens()!;
    expect(await auth(provider, { serverUrl: new URL(resource) })).toBe("AUTHORIZED");
    const fresh = provider.tokens()!;
    // Booleans: a failing match would print the tokens.
    expect(fresh.access_token !== old.access_token).toBe(true);
    expect(fresh.refresh_token !== old.refresh_token).toBe(true);
    expect(verifyOAuthAccessToken(server.oauth, fresh.access_token!).principal).toEqual(employee);
    const again = await connect(provider);
    try {
      expect((await again.listTools()).tools).toHaveLength(3);
    } finally {
      await again.close();
    }
    // A pair the SDK never touched, so its refresh below is the first one (E6: inside vitest the
    // SDK reads Casdoor's refusal as server_error, so its own path proves only the fallback).
    const spare = await mintTokens("mortise-mcp-a", "demo-org/emp-a", { resource });
    // Disabled in Casdoor: the refresh is refused, so the SDK falls back to a new sign-in, which
    // Casdoor refuses too. The access token itself lives out its 15 minutes (E15).
    await setForbidden("demo-org/emp-a", true);
    const unused = await tokenRequest({
      grant_type: "refresh_token",
      client_id: clients["mortise-mcp-a"].clientId,
      refresh_token: spare.refresh_token,
    });
    expect([unused.status, unused.body.error]).toEqual([400, "invalid_grant"]);
    expect(String(unused.body.error_description)).toContain("expired");
    expect(await auth(provider, { serverUrl: new URL(resource) })).toBe("REDIRECT");
    const refused = await tokenRequest({
      grant_type: "refresh_token",
      client_id: clients["mortise-mcp-a"].clientId,
      refresh_token: fresh.refresh_token!,
    });
    expect([refused.status, refused.body.error]).toEqual([400, "invalid_grant"]);
    expect((await signInFor(provider.authorizationUrl!, "demo-org/emp-a")).code).toBeUndefined();
    expect(verifyOAuthAccessToken(server.oauth, fresh.access_token!).principal).toEqual(employee);
  } finally {
    await setForbidden("demo-org/emp-a", false);
  }
}, 180_000);

test("12 第 3 步: 真令牌和第 1 步仿令牌的头、声明和公钥字段形状一致", async () => {
  const tokens = await mintTokens("mortise-mcp-a", "demo-org/emp-a", {
    resource: `${server.base}/mcp`,
  });
  const keysOf = (value: object) => Object.keys(value).sort();
  const access = decodeJwt(tokens.access_token);
  const refresh = decodeJwt(tokens.refresh_token);
  const id = decodeJwt(tokens.id_token);
  expect(keysOf(access.header)).toEqual(keysOf(accessHeader()));
  expect(keysOf(refresh.header)).toEqual(keysOf(refreshHeader()));
  expect(keysOf(id.header)).toEqual(keysOf(accessHeader()));
  expect(access.header).toEqual({ ...accessHeader(), kid: "cert-demo-org" });
  expect(refresh.header).toEqual(refreshHeader());
  for (const [real, fake] of [
    [access.payload, accessClaims()],
    [refresh.payload, refreshClaims()],
    [id.payload, idClaims()],
  ] as const) {
    expect(keysOf(real)).toEqual(keysOf(fake));
    for (const key of Object.keys(fake))
      expect(typeof real[key], key).toBe(typeof (fake as Record<string, unknown>)[key]);
    expect(keysOf(real.roles[0])).toEqual(keysOf(casdoorRole("demo-org", "employee")));
    expect(real.jti).toMatch(/^admin\/[0-9a-f-]{36}$/);
    expect(real.nbf).toBe(real.iat);
  }
  expect([access.payload.tokenType, refresh.payload.tokenType, id.payload.tokenType]).toEqual([
    "access-token",
    "refresh-token",
    "id-token",
  ]);
  expect(access.payload.exp - access.payload.iat).toBe(900);
  expect(id.payload.exp - id.payload.iat).toBe(900);
  expect(refresh.payload.exp - refresh.payload.iat).toBe(7 * 24 * 3600);
  expect(refresh.payload.jti).toBe(access.payload.jti);
  expect(access.payload.aud).toEqual([`${server.base}/mcp`]);
  expect(id.payload.aud).toEqual([clients["mortise-mcp-a"].clientId]);
  const jwks = JSON.parse(readFileSync(runFile("oauth-jwks.json"), "utf8"));
  for (const key of jwks.keys) expect(keysOf(key)).toEqual(keysOf(casdoorJwk("cert-demo-org")));
  // The fixture's claims and the real ones lead to the same verdicts.
  expect(verifyOAuthAccessToken(server.oauth, tokens.access_token).principal.role).toBe(
    "requester",
  );
  for (const other of [tokens.refresh_token, tokens.id_token]) {
    const error = verifyError(other);
    expect(error).toBeInstanceOf(IdentityFailure);
    expect((error as IdentityFailure).status).toBe(401);
  }
});

test("12 验收 16: 一条命令起钉死版本的 Casdoor 和它自己的库，只发布在 127.0.0.1:18081，签发方不随 Host 变", async () => {
  const compose = YAML.parse(readFileSync(join(repository, "compose.demo.yaml"), "utf8"));
  expect(compose.services.casdoor.image).toBe(`casbin/casdoor:v4.30.0@${DIGEST}`);
  expect(compose.services["casdoor-db"].image).toBe(DATABASE_IMAGE);
  const casdoor = inspect(container("casdoor"));
  const database = inspect(container("casdoor-db"));
  expect(casdoor.Config.Image).toBe(compose.services.casdoor.image);
  expect(JSON.parse(docker("image", "inspect", casdoor.Image))[0].RepoDigests).toContain(
    `casbin/casdoor@${DIGEST}`,
  );
  expect(casdoor.State.Health.Status).toBe("healthy");
  expect(casdoor.HostConfig.PortBindings).toEqual({
    "8000/tcp": [{ HostIp: "127.0.0.1", HostPort: "18081" }],
  });
  expect(casdoor.HostConfig.SecurityOpt).toContain("no-new-privileges:true");
  expect(casdoor.HostConfig.CapDrop).toEqual(["ALL"]);
  // Read-only root; it only writes its session files to /tmp (a tmpfs).
  expect(casdoor.HostConfig.ReadonlyRootfs).toBe(true);
  expect(Object.keys(casdoor.HostConfig.Tmpfs ?? {})).toEqual(["/tmp"]);
  expect(Object.keys(casdoor.NetworkSettings.Networks).sort()).toEqual([
    `${project}_casdoor`,
    `${project}_ingress`,
  ]);
  // Its own database: its own container, volume and internal network, no published port.
  expect(database.Config.Image).toBe(DATABASE_IMAGE);
  expect(Object.keys(database.NetworkSettings.Networks)).toEqual([`${project}_casdoor`]);
  expect(database.HostConfig.PortBindings ?? {}).toEqual({});
  expect(JSON.parse(docker("network", "inspect", `${project}_casdoor`))[0].Internal).toBe(true);
  expect(
    database.Mounts.filter((m: { Type: string }) => m.Type === "volume").map(
      (m: { Name: string; Destination: string }) => [m.Name, m.Destination],
    ),
  ).toEqual(
    expect.arrayContaining([
      [`${project}_casdoor-db`, "/var/lib/postgresql"],
      [`${project}_casdoor-db-secret`, "/run/secrets"],
    ]),
  );
  // The generated files sit in a named volume, read-only, owned by the image's uid 1000, 0400.
  const conf = casdoor.Mounts.find((m: { Destination: string }) => m.Destination === "/conf");
  expect([conf.Type, conf.Name, conf.RW]).toEqual(["volume", `${project}_casdoor-conf`, false]);
  expect(
    docker(
      "exec",
      container("casdoor"),
      "stat",
      "-c",
      "%n %u %a",
      "/conf/app.conf",
      "/conf/init_data.json",
    )
      .trim()
      .split("\n"),
  ).toEqual(["/conf/app.conf 1000 400", "/conf/init_data.json 1000 400"]);
  // origin is pinned in app.conf, so another Host header does not move the issuer (E7).
  for (const host of [undefined, "casdoor:8000", "evil.example"]) {
    const discovery = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const req = httpRequest(
        `${ISSUER}/.well-known/openid-configuration`,
        { headers: host ? { host } : {} },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(discovery.issuer, String(host)).toBe(ISSUER);
  }
});

test("12 验收 16: 应用只开授权码和刷新、不开同意页，未登记的客户端拿不到令牌，注册和访客登录关着", async () => {
  const session = await adminSession();
  for (const name of [...MCP_APPS, ...WEB_APPS]) {
    // Without the client secret, so a failing match cannot print it.
    const { clientSecret: _secret, ...app } = await getApp(session, name);
    const mcp = MCP_APPS.includes(name);
    expect(app, name).toMatchObject({
      organization: clients[name].organization,
      cert: clients[name].cert,
      grantTypes: mcp ? ["refresh_token"] : [],
      tokenFormat: "JWT-Custom",
      tokenFields: ["Owner", "Roles"],
      tokenAttributes: [],
      expireInHours: 0.25,
      refreshExpireInHours: 168,
      disableRefreshRotation: false,
      customScopes: [],
      enablePassword: true,
      enableSignUp: false,
      enableGuestSignin: false,
      enableAutoSignin: false,
      enableSigninSession: false,
      isShared: false,
      providers: [],
      redirectUris: mcp ? MCP_REDIRECTS : [WEB_REDIRECT],
    });
    // Password only (D9): no verification code, WebAuthn or face sign-in.
    expect(app.signinMethods.map((method: { name: string }) => method.name)).toEqual(["Password"]);
    expect(app.name).not.toContain("-org-");
    expect(app.scopes.map((scope: { name: string }) => scope.name)).toEqual(
      mcp ? ["openid", "mortise.mcp", "offline_access"] : ["openid"],
    );
  }
  for (const org of ["demo-org", "demo-org-b"]) {
    const value = (
      await session.request("GET", "/api/get-organization", { query: { id: `admin/${org}` } })
    ).body.data;
    expect(value, org).toMatchObject({ dcrPolicy: "disabled", useOrganizationIssuer: false });
  }
  // No password, client credentials, token exchange or implicit grant, and no device flow.
  for (const grant of [
    "password",
    "client_credentials",
    "urn:ietf:params:oauth:grant-type:token-exchange",
    "urn:ietf:params:oauth:grant-type:jwt-bearer",
    "token",
  ]) {
    const reply = await tokenRequest({
      grant_type: grant,
      client_id: clients["mortise-mcp-a"].clientId,
      username: "emp-a",
      password: "synthetic-wrong-password",
      scope: "mortise.mcp",
    });
    expect([reply.status, reply.body.error], grant).toEqual([400, "unsupported_grant_type"]);
  }
  const device = await new CasdoorSession().request("POST", "/api/device-auth", {
    form: { client_id: clients["mortise-mcp-a"].clientId, scope: "mortise.mcp" },
  });
  expect(device.body.error ?? device.body.status).not.toBe("ok");
  expect(device.body.device_code).toBeUndefined();
  // A client id Casdoor has not registered: no code, no token, no registration, no CIMD.
  const unknown = "0123456789abcdef0123";
  const { challenge, verifier } = pkce();
  for (const clientId of [unknown, "https://client.example.invalid/oauth/client.json"])
    expect(
      (
        await authorizationCode({
          application: "mortise-mcp-a",
          user: "demo-org/emp-a",
          clientId,
          challenge,
        })
      ).code,
      clientId,
    ).toBeUndefined();
  const exchange = await tokenRequest({
    grant_type: "authorization_code",
    client_id: unknown,
    code: "synthetic-code",
    code_verifier: verifier,
  });
  expect([exchange.status, exchange.body.error]).toEqual([401, "invalid_client"]);
  for (const query of [{}, { organization: "demo-org" }] as Record<string, string>[]) {
    const registered = await new CasdoorSession().request("POST", "/api/oauth/register", {
      query,
      json: {
        client_name: "synthetic",
        redirect_uris: [MCP_REDIRECT],
        token_endpoint_auth_method: "none",
      },
    });
    expect([registered.status, registered.body.error]).toEqual([400, "invalid_client_metadata"]);
    expect(String(registered.body.error_description)).toContain("disabled");
  }
  // Sign-up is closed on every application, the built-in one included; guest sign-in too.
  for (const [application, organization] of [
    ...[...MCP_APPS, ...WEB_APPS].map((name) => [name, clients[name].organization]),
    ["app-built-in", "built-in"],
  ]) {
    const signup = await new CasdoorSession().request("POST", "/api/signup", {
      json: {
        application,
        organization,
        username: "synthetic-signup",
        name: "synthetic-signup",
        password: "Synthetic-Signup-1",
        confirm: "Synthetic-Signup-1",
        displayName: "synthetic",
        agreement: true,
      },
    });
    expect([signup.body.status, signup.body.msg], application).toEqual(["error", REFUSED_SIGNUP]);
  }
  for (const name of [...MCP_APPS, ...WEB_APPS]) {
    const guest = await tokenRequest({
      grant_type: "authorization_code",
      client_id: clients[name].clientId,
      code: "guest-user",
      code_verifier: verifier,
    });
    expect([guest.status, guest.body.error], name).toEqual([400, "invalid_grant"]);
  }
  // The web client is not for /mcp: it cannot ask for mortise.mcp, and it has no refresh grant.
  expect(
    (
      await authorizationCode({
        application: "mortise-web-a",
        user: "demo-org/mgr-a",
        redirectUri: WEB_REDIRECT,
        scope: "openid mortise.mcp",
        challenge,
      })
    ).code,
  ).toBeUndefined();
});

test("12 验收 16: 同一个授权码第二次换令牌失败", async () => {
  const { verifier, challenge } = pkce();
  const issued = await authorizationCode({
    application: "mortise-mcp-b",
    user: "demo-org-b/emp-b",
    challenge,
  });
  const form = {
    grant_type: "authorization_code",
    client_id: clients["mortise-mcp-b"].clientId,
    code: issued.code!,
    code_verifier: verifier,
    redirect_uri: MCP_REDIRECT,
  };
  expect((await tokenRequest(form)).status).toBe(200);
  const second = await tokenRequest(form);
  expect([second.status, second.body.error]).toEqual([400, "invalid_grant"]);
});

test("12 验收 16: 四个应用的登录页 HTML、CSS 字段都为空，不开自定义脚本（D18）", async () => {
  const session = await adminSession();
  for (const name of [...MCP_APPS, ...WEB_APPS]) {
    const app = await getApp(session, name);
    // Every field v4.30.0 has is still there, so a renamed field shows up here first.
    expect(
      PAGE_FIELDS.filter((field) => !(field in app)),
      `${name}: Casdoor 改了字段名，重核 E22`,
    ).toEqual([]);
    expect(Object.fromEntries(PAGE_FIELDS.map((field) => [field, app[field]])), name).toEqual(
      Object.fromEntries(PAGE_FIELDS.map((field) => [field, ""])),
    );
    expect(app.enableCustomScript, name).toBe(false);
  }
});

test("12 验收 16: 公开客户端换码必须带 PKCE S256：不带 challenge、校验串错或缺、plain、跨应用换码、隐式都被拒", async () => {
  const id = clients["mortise-mcp-a"].clientId;
  const user = "demo-org/emp-a";
  const { verifier, challenge } = pkce();
  const exchange = (code: string | undefined, form: Record<string, string> = {}) =>
    tokenRequest({
      grant_type: "authorization_code",
      client_id: id,
      code: code!,
      redirect_uri: MCP_REDIRECT,
      ...form,
    });
  // No code_challenge: Casdoor still issues a code, but a public client cannot redeem it, with a
  // verifier or without one.
  for (const form of [{ code_verifier: verifier }, {}] as Record<string, string>[]) {
    const bare = await new CasdoorSession().request("POST", "/api/login", {
      query: {
        clientId: id,
        responseType: "code",
        redirectUri: MCP_REDIRECT,
        type: "code",
        scope: "openid mortise.mcp",
        state: "synthetic-state",
      },
      json: {
        application: "mortise-mcp-a",
        organization: "demo-org",
        username: "emp-a",
        password: users[user],
        type: "code",
        signinMethod: "Password",
      },
    });
    expect(bare.body.status).toBe("ok");
    const noChallenge = await exchange(bare.body.data, form);
    expect([noChallenge.status, noChallenge.body.error], JSON.stringify(Object.keys(form))).toEqual(
      [401, "invalid_client"],
    );
  }
  // A wrong verifier and a missing one.
  for (const form of [{ code_verifier: pkce().verifier }, {}] as Record<string, string>[]) {
    const { code } = await authorizationCode({ application: "mortise-mcp-a", user, challenge });
    const reply = await exchange(code, form);
    expect([reply.status, reply.body.error], JSON.stringify(Object.keys(form))).toEqual([
      400,
      "invalid_grant",
    ]);
  }
  // plain is refused when the code is asked for.
  const plain = await new CasdoorSession().request("POST", "/api/login", {
    query: {
      clientId: id,
      responseType: "code",
      redirectUri: MCP_REDIRECT,
      type: "code",
      scope: "openid mortise.mcp",
      state: "synthetic-state",
      code_challenge_method: "plain",
      code_challenge: verifier,
    },
    json: {
      application: "mortise-mcp-a",
      organization: "demo-org",
      username: "emp-a",
      password: users[user],
      type: "code",
      signinMethod: "Password",
    },
  });
  expect([plain.body.status, plain.body.msg]).toEqual(["error", "Challenge method should be S256"]);
  // A code of mortise-mcp-a redeemed by another application, with the right verifier.
  for (const other of ["mortise-web-a", "mortise-mcp-b"]) {
    const { code } = await authorizationCode({ application: "mortise-mcp-a", user, challenge });
    const reply = await exchange(code, {
      client_id: clients[other].clientId,
      code_verifier: verifier,
    });
    expect([reply.status, reply.body.error], other).toEqual([400, "invalid_grant"]);
  }
  // Implicit and hybrid responses are refused on the sign-in call itself.
  for (const responseType of [
    "token",
    "id_token",
    "id_token token",
    "code id_token",
    "code token",
  ]) {
    const reply = await new CasdoorSession().request("POST", "/api/login", {
      query: {
        clientId: id,
        responseType,
        redirectUri: MCP_REDIRECT,
        type: responseType,
        scope: "openid mortise.mcp",
        state: "synthetic-state",
        nonce: "synthetic-nonce",
        code_challenge_method: "S256",
        code_challenge: challenge,
      },
      json: {
        application: "mortise-mcp-a",
        organization: "demo-org",
        username: "emp-a",
        password: users[user],
        type: responseType,
        signinMethod: "Password",
      },
    });
    expect([reply.body.status, reply.body.data], responseType).toEqual(["error", ""]);
  }
});

test("12 验收 16: 真实访问令牌和 ID 令牌里没有邮箱、手机号、地址、证件号", async () => {
  for (const [application, user] of [
    ["mortise-mcp-a", "demo-org/emp-a"],
    ["mortise-mcp-b", "demo-org-b/mgr-b"],
  ]) {
    const tokens = await mintTokens(application, user, { resource: `${server.base}/mcp` });
    for (const token of [tokens.access_token, tokens.id_token]) {
      const claims = Object.keys(decodeJwt(token).payload);
      expect(
        claims.filter((claim) => PERSONAL.includes(claim)),
        user,
      ).toEqual([]);
    }
  }
});

test("12 验收 16: 公钥文件只有两个组织应用证书的 kid", () => {
  const jwks = JSON.parse(readFileSync(runFile("oauth-jwks.json"), "utf8"));
  expect(jwks.keys.map((key: { kid: string }) => key.kid).sort()).toEqual([
    "cert-demo-org",
    "cert-demo-org-b",
  ]);
  expect(Object.values(server.oauth.organizations).map((org) => org.kids)).toEqual([
    ["cert-demo-org"],
    ["cert-demo-org-b"],
  ]);
});

test("12 验收 16: B 组织管理员把 A 的员工挂进 B 的角色、A 再改一次本组织角色后，令牌只剩 B 的角色、回 403", async () => {
  const B = await userSession("mortise-mcp-b", "demo-org-b/adm-b");
  const A = await adminSession();
  // Before: xorg-a holds A's employee role and lists tools.
  const before = await mintTokens("mortise-mcp-a", "demo-org/xorg-a", {
    resource: `${server.base}/mcp`,
  });
  expect(roleIds(before.access_token)).toEqual(["demo-org/employee"]);
  const allowed = await listWith(before.access_token);
  expect(allowed.status).toBe(200);
  await allowed.arrayBuffer();
  // B's admin may add anyone to a role of B's own (E28); A's admin edits A's role once (P1 row order).
  const attached = await editRole(B, "demo-org-b/approver", (role) => ({
    ...role,
    users: [...role.users, "demo-org/xorg-a"],
  }));
  expect(attached.body.status).toBe("ok");
  const edited = await editRole(A, "demo-org/employee", (role) => ({
    ...role,
    description: "edited by demo-org",
  }));
  expect(edited.body.status).toBe("ok");
  const tokens = await mintTokens("mortise-mcp-a", "demo-org/xorg-a", {
    resource: `${server.base}/mcp`,
  });
  const roles = roleIds(tokens.access_token);
  expect(
    roles.length > 0 && roles.every((role) => role.startsWith("demo-org-b/")),
    `Casdoor 的行为变了：P1 时令牌里只剩别的组织的角色，这次是 ${JSON.stringify(roles)}；重核 E28 和 spec 12 D2 的代价`,
  ).toBe(true);
  expect(roles).toEqual(["demo-org-b/approver"]);
  const response = await listWith(tokens.access_token);
  expect(response.status).toBe(403);
  expect(response.headers.get("www-authenticate")).toBeNull();
  await response.arrayBuffer();
  const error = verifyError(tokens.access_token);
  expect(error).toBeInstanceOf(IdentityFailure);
  expect(error).not.toBeInstanceOf(InsufficientScope);
  expect((error as IdentityFailure).status).toBe(403);
});

/** mortise-mcp-b and A's approver role as registered, kept while the D19 case has them changed. */
let forgeryToRestore: { app: Record<string, any>; role: Record<string, any> } | undefined;
// The D19 case past its timeout: vitest moves on while its body may still hold the changes.
afterAll(async () => {
  if (!forgeryToRestore) return;
  const session = await adminSession();
  expect((await putApp(session, "mortise-mcp-b", forgeryToRestore.app)).body.status).toBe("ok");
  const role = await session.request("POST", "/api/update-role", {
    query: { id: "demo-org/approver" },
    json: forgeryToRestore.role,
  });
  expect(role.body.status).toBe("ok");
});

// The attack of the step 3 security re-review. B's admin points B's application at A's certificate,
// the global one (by name, or by leaving the name empty) or B's own, and rewrites owner, azp and sub
// to A's with tokenAttributes; also once A has put one of B's people into an approver role of A.
// Each certificate ends in one pinned result. Its own timeout: past 60 seconds the next case would
// start on a changed app.
test("12 验收 16: 组织管理员切到别的组织的证书并改写组织、客户端 id、用户 id 签不出能过的令牌（D19）", async () => {
  const A = await adminSession();
  const B = await userSession("mortise-mcp-b", "demo-org-b/adm-b");
  const resource = `${server.base}/mcp`;
  const registered = await getApp(A, "mortise-mcp-b");
  const approver = (await A.request("GET", "/api/get-role", { query: { id: "demo-org/approver" } }))
    .body.data as Record<string, any>;
  // Whom B's admin impersonates: A's approver, and (the control) B's own.
  const subA = decodeJwt(
    (await mintTokens("mortise-mcp-a", "demo-org/mgr-a", { resource })).access_token,
  ).payload.sub as string;
  const mgrB = await mintTokens("mortise-mcp-b", "demo-org-b/mgr-b", { resource });
  const approverB = verifyOAuthAccessToken(server.oauth, mgrB.access_token).principal;
  const claim = (name: string, value: string) => ({
    name,
    value,
    type: "String",
    category: "Static Value",
  });
  const asA = [
    claim("owner", "demo-org"),
    claim("azp", clients["mortise-mcp-a"].clientId),
    claim("sub", subA),
  ];
  /** One forgery: Casdoor stores the switch, then refuses to sign, or signs and the service answers. */
  async function forge(cert: string, user: string) {
    const set = await putApp(B, "mortise-mcp-b", { ...registered, cert, tokenAttributes: asA });
    expect([set.body.status, (await getApp(A, "mortise-mcp-b")).cert], `${cert} 照存`).toEqual([
      "ok",
      cert,
    ]);
    const tokens = await mintTokens("mortise-mcp-b", user, { resource }).catch(
      (error: Error) => error,
    );
    if (tokens instanceof Error) return { refused: tokens.message };
    // Decoded: what Casdoor signed really carries A's claims, so the answer is about the key.
    const { header, payload } = decodeJwt(tokens.access_token);
    const response = await listWith(tokens.access_token);
    await response.arrayBuffer();
    return {
      kid: header.kid,
      owner: payload.owner,
      azp: payload.azp,
      sub: payload.sub,
      status: response.status,
    };
  }
  /**
   * Each certificate and what forging on it ends in: A's is not found in B, so no code; cert-built-in
   * (also for an empty name) signs, but is not in the public key file; B's own key signs, but is not
   * in A's kids (D17).
   */
  const outcomes = (user: string): [string, unknown][] => {
    const signedWith = (kid: string) => ({
      kid,
      owner: "demo-org",
      azp: clients["mortise-mcp-a"].clientId,
      sub: subA,
      status: 401,
    });
    return [
      [
        "cert-demo-org",
        { refused: `no authorization code for ${user}: The cert "cert-demo-org" does not exist` },
      ],
      ["cert-built-in", signedWith("cert-built-in")],
      ["", signedWith("cert-built-in")],
      ["cert-demo-org-b", signedWith("cert-demo-org-b")],
    ];
  };
  let restored: unknown[] = [];
  try {
    forgeryToRestore = { app: registered, role: approver };
    for (const [cert, outcome] of outcomes("demo-org-b/emp-b"))
      expect(await forge(cert, "demo-org-b/emp-b"), `${cert || "留空"}, emp-b`).toEqual(outcome);
    // Control: inside B nothing stops him, D17 only binds keys to organizations. On B's own
    // certificate emp-b's token carries B's approver's sub, and the service takes it as his.
    const own = await putApp(B, "mortise-mcp-b", {
      ...registered,
      tokenAttributes: [claim("sub", decodeJwt(mgrB.access_token).payload.sub as string)],
    });
    expect(own.body.status).toBe("ok");
    const rewritten = await mintTokens("mortise-mcp-b", "demo-org-b/emp-b", { resource });
    expect(decodeJwt(rewritten.access_token).header.kid).toBe("cert-demo-org-b");
    const taken = verifyOAuthAccessToken(server.oauth, rewritten.access_token).principal;
    expect([taken.tenantId, taken.userId]).toEqual([approverB.tenantId, approverB.userId]);
    // A puts one of B's people (adm-b, who holds no role of B) into A's approver role: Casdoor
    // allows it (E28) and his honest token is 403. Forging on top of that still gets nowhere.
    const attached = await editRole(A, "demo-org/approver", (role) => ({
      ...role,
      users: [...role.users, "demo-org-b/adm-b"],
    }));
    expect(attached.body.status).toBe("ok");
    expect((await putApp(B, "mortise-mcp-b", registered)).body.status).toBe("ok");
    const honest = await mintTokens("mortise-mcp-b", "demo-org-b/adm-b", { resource });
    expect(roleIds(honest.access_token)).toEqual(["demo-org/approver"]);
    const answered = await listWith(honest.access_token);
    expect(answered.status).toBe(403);
    await answered.arrayBuffer();
    for (const [cert, outcome] of outcomes("demo-org-b/adm-b"))
      expect(
        await forge(cert, "demo-org-b/adm-b"),
        `${cert || "留空"}, adm-b in A's approver role`,
      ).toEqual(outcome);
  } finally {
    // Restore only: an expect here would replace the error that brought us here. Checked below.
    restored = [
      await putApp(A, "mortise-mcp-b", registered).then(
        (reply) => reply.body.status,
        () => "unreachable",
      ),
      await A.request("POST", "/api/update-role", {
        query: { id: "demo-org/approver" },
        json: approver,
      }).then(
        (reply) => reply.body.status,
        () => "unreachable",
      ),
    ];
    if (restored.every((status) => status === "ok")) forgeryToRestore = undefined;
  }
  expect(restored).toEqual(["ok", "ok"]);
}, 180_000);

test("12 验收 16: 仓库、初始化脚本的输出和 Casdoor 启动日志里没有生成的密钥", () => {
  const markers = secretMarkers();
  expect(markers.length).toBeGreaterThan(20);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const listed = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: repository,
      encoding: "utf8",
      env,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  expect(listed.status).toBe(0);
  const files = listed.stdout.split("\0").filter(Boolean);
  let scanned = 0;
  let proof = false;
  let leaked = 0;
  for (const file of files) {
    const path = join(repository, file);
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      continue; // deleted in the working tree
    }
    if (!stat.isFile()) continue;
    const content = readFileSync(path, "latin1");
    scanned++;
    proof ||= content.includes("127.0.0.1:18081");
    leaked += markers.filter((marker) => content.includes(marker)).length;
  }
  expect(scanned).toBeGreaterThan(100);
  expect(proof).toBe(true);
  expect(leaked, "仓库").toBe(0);
  const logs = (service: string) => {
    const result = spawnSync("docker", ["logs", container(service)], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(result.status, service).toBe(0);
    return result.stdout + result.stderr;
  };
  const outputs: [string, string, string][] = [
    ["初始化脚本的输出", readFileSync(runFile("casdoor-setup.out"), "utf8"), "Casdoor files:"],
    ["Casdoor 的日志", logs("casdoor"), "Initialized data from the init data file"],
    ["Casdoor 库的日志", logs("casdoor-db"), "database system is ready"],
    // Nothing secret goes through the environment or labels either.
    ["Casdoor 容器的 docker inspect", docker("inspect", container("casdoor")), '"Env"'],
    ["Casdoor 库容器的 docker inspect", docker("inspect", container("casdoor-db")), '"Env"'],
  ];
  for (const [name, content, seen] of outputs) {
    expect(content.includes(seen), name).toBe(true);
    expect(markers.filter((marker) => content.includes(marker)).length, name).toBe(0);
  }
});

test("12 第 3 步核对: Casdoor 规整 scope，连续空格、制表符、首尾空白和重复的请求得到的真令牌照样过严格解析", async () => {
  for (const [requested, expected] of [
    ["mortise.mcp  offline_access", "mortise.mcp offline_access"],
    [" mortise.mcp\toffline_access ", "mortise.mcp offline_access"],
    ["mortise.mcp mortise.mcp openid", "mortise.mcp openid"],
  ]) {
    const tokens = await mintTokens("mortise-mcp-a", "demo-org/emp-a", {
      resource: `${server.base}/mcp`,
      scope: requested,
    });
    expect(decodeJwt(tokens.access_token).payload.scope, JSON.stringify(requested)).toBe(expected);
    expect(verifyOAuthAccessToken(server.oauth, tokens.access_token).scope).toEqual(
      expected.split(" "),
    );
  }
});

test("12 第 3 步核对: 别的组织的管理员借子角色或组授不出本组织角色，经组能一次改掉整组人的角色", async () => {
  const A = await adminSession();
  const B = await userSession("mortise-mcp-b", "demo-org-b/adm-b");
  // Synthetic employees made for this check only, so the other cases keep their row order.
  const passwords: Record<string, string> = {};
  for (const name of ["sub-a", "grp-a1", "grp-a2"]) {
    passwords[name] = `Synthetic-${randomBytes(12).toString("base64url")}`;
    const added = await A.request("POST", "/api/add-user", {
      json: {
        owner: "demo-org",
        name,
        type: "normal-user",
        password: passwords[name],
        displayName: "演示员工（核对用）",
        email: "",
        phone: "",
        signupApplication: "mortise-mcp-a",
        groups: [],
      },
    });
    expect(added.body.status, name).toBe("ok");
  }
  const own = await editRole(A, "demo-org/employee", (role) => ({
    ...role,
    users: [...role.users, "demo-org/sub-a", "demo-org/grp-a1", "demo-org/grp-a2"],
  }));
  expect(own.body.status).toBe("ok");
  const rolesOf = async (name: string) =>
    roleIds(
      (
        await mintTokens("mortise-mcp-a", `demo-org/${name}`, {
          resource: `${server.base}/mcp`,
          password: passwords[name],
        })
      ).access_token,
    );
  const touchOwnRole = async () =>
    expect(
      (
        await editRole(A, "demo-org/employee", (role) => ({
          ...role,
          description: randomBytes(4).toString("hex"),
        }))
      ).body.status,
    ).toBe("ok");

  // Sub-role: B may name A's approver as a sub-role of its own role, but cannot edit A's roles or
  // add a role to A, and A's approver never shows up in the token.
  const sub = await B.request("POST", "/api/add-role", {
    json: {
      owner: "demo-org-b",
      name: "sub-probe",
      displayName: "核对",
      isEnabled: true,
      users: ["demo-org/sub-a"],
      roles: ["demo-org/approver"],
      groups: [],
      domains: [],
    },
  });
  expect(sub.body.status).toBe("ok");
  expect(
    (
      await editRole(B, "demo-org/approver", (role) => ({
        ...role,
        roles: ["demo-org-b/sub-probe"],
      }))
    ).body.status,
  ).toBe("error");
  const intoA = await B.request("POST", "/api/add-role", {
    json: {
      owner: "demo-org",
      name: "by-b",
      isEnabled: true,
      users: ["demo-org/sub-a"],
      roles: [],
      groups: [],
      domains: [],
    },
  });
  expect(intoA.body.status).toBe("error");
  expect(await rolesOf("sub-a")).not.toContain("demo-org/approver");
  await touchOwnRole();
  expect(await rolesOf("sub-a")).not.toContain("demo-org/approver");

  // Group: A's admin puts two employees in an A group; B cannot make groups in A or move A's users,
  // but a role of B's naming A's group reaches every member at once.
  const group = await A.request("POST", "/api/add-group", {
    json: {
      owner: "demo-org",
      name: "probe-group",
      displayName: "核对用组",
      type: "Virtual",
      parentId: "demo-org",
      isTopGroup: true,
      isEnabled: true,
    },
  });
  expect(group.body.status).toBe("ok");
  for (const name of ["grp-a1", "grp-a2"]) {
    const user = (await A.request("GET", "/api/get-user", { query: { id: `demo-org/${name}` } }))
      .body.data;
    const moved = await A.request("POST", "/api/update-user", {
      query: { id: `demo-org/${name}`, columns: "groups" },
      json: { ...user, groups: ["demo-org/probe-group"] },
    });
    expect(moved.body.status, name).toBe("ok");
  }
  const groupInA = await B.request("POST", "/api/add-group", {
    json: {
      owner: "demo-org",
      name: "by-b",
      displayName: "x",
      type: "Virtual",
      parentId: "demo-org",
      isTopGroup: true,
      isEnabled: true,
    },
  });
  expect(groupInA.body.status).toBe("error");
  const member = (await A.request("GET", "/api/get-user", { query: { id: "demo-org/grp-a1" } }))
    .body.data;
  const moveA = await B.request("POST", "/api/update-user", {
    query: { id: "demo-org/grp-a1", columns: "groups" },
    json: { ...member, groups: [] },
  });
  expect(moveA.body.status).toBe("error");
  const viaGroup = await B.request("POST", "/api/add-role", {
    json: {
      owner: "demo-org-b",
      name: "grp-probe",
      displayName: "核对",
      isEnabled: true,
      users: [],
      roles: [],
      groups: ["demo-org/probe-group"],
      domains: [],
    },
  });
  expect(viaGroup.body.status).toBe("ok");
  await touchOwnRole();
  for (const name of ["grp-a1", "grp-a2"]) {
    const roles = await rolesOf(name);
    expect(roles, name).not.toContain("demo-org/approver");
    expect(
      roles,
      `Casdoor 的行为变了：P1 和第 3 步时经组挂上的别的组织的角色会挤掉整组人的本组织角色，这次 ${name} 是 ${JSON.stringify(roles)}；重核 E28`,
    ).toEqual(["demo-org-b/grp-probe"]);
  }
});

test("12 第 3 步核对: 组织管理员读得到本组织证书的私钥、读不到别的组织和全局证书的，能读本组织应用的 clientSecret，只能写过了 Casdoor 净化的登录页 HTML 和 CSS", async () => {
  const B = await userSession("mortise-mcp-b", "demo-org-b/adm-b");
  const A = await adminSession();
  // Each organization owns its certificate (D19): its admin reads the private key in full, not A's;
  // a global one ("admin", here cert-built-in) he sees only masked.
  const own = await B.request("GET", "/api/get-cert", {
    query: { id: "demo-org-b/cert-demo-org-b" },
  });
  expect(String(own.body.data?.privateKey).includes("PRIVATE KEY")).toBe(true);
  for (const id of ["demo-org/cert-demo-org", "admin/cert-built-in"])
    expect((await B.request("GET", "/api/get-cert", { query: { id } })).body.status, id).toBe(
      "error",
    );
  const listed = await B.request("GET", "/api/get-certs", { query: { owner: "demo-org-b" } });
  expect(listed.body.status).toBe("ok");
  expect(
    listed.body.data.map((cert: { owner: string; name: string }) => `${cert.owner}/${cert.name}`),
  ).toEqual(expect.arrayContaining(["admin/cert-built-in", "demo-org-b/cert-demo-org-b"]));
  // Only global certificates and B's own are listed: none of A's, masked or not.
  expect(new Set(listed.body.data.map((cert: { owner: string }) => cert.owner))).toEqual(
    new Set(["admin", "demo-org-b"]),
  );
  for (const cert of listed.body.data)
    expect(cert.privateKey === "***", cert.name).toBe(cert.owner === "admin");
  // Applications: B's admin sees B's client secret (E28: it is an admin credential), not A's.
  const appB = await getApp(B, "mortise-mcp-b");
  expect(/^[0-9a-f]{40}$/.test(appB.clientSecret)).toBe(true);
  const appA = await getApp(B, "mortise-mcp-a");
  expect(appA.clientSecret === "***").toBe(true);
  // Login page: scripts and event handlers are refused for an organization's admin, plain markup is not.
  try {
    for (const [field, value, accepted] of [
      ["signinHtml", "<script>alert(1)</script>", false],
      ["footerHtml", "<img src=x onerror=alert(1)>", false],
      ["formCss", "<style>body{background:url(javascript:alert(1))}</style>", false],
      ["headerHtml", '<form action="https://evil.example/"><input name="p"></form>', false],
      ["headerHtml", '<iframe src="https://evil.example/"></iframe>', false],
      ["headerHtml", '<link rel="stylesheet" href="https://evil.example/x.css">', false],
      ["headerHtml", '<img src="https://evil.example/x.png">', false],
      ["formCss", "<style>.x{background:url(https://evil.example/x.png)}</style>", false],
      ["formCss", "<style>@import url(https://evil.example/x.css);</style>", false],
      ["headerHtml", "<b>synthetic</b>", true],
      ["headerHtml", '<a href="https://evil.example/">synthetic</a>', true],
      ["formCss", "<style>.synthetic{color:red}</style>", true],
    ] as const) {
      const reply = await putApp(B, "mortise-mcp-b", { ...appB, [field]: value });
      expect(reply.body.status, `${field} ${value}`).toBe(accepted ? "ok" : "error");
    }
  } finally {
    expect((await putApp(A, "mortise-mcp-b", appB)).body.status).toBe("ok");
  }
});

test("12 第 3 步核对: Casdoor v4.30.0 对每个应用都放行表单填充扩展的回调地址", async () => {
  const { challenge } = pkce();
  const extension = "https://bnjbegmkpjbcpneclidlbloadenondlm.chromiumapp.org/";
  for (const application of ["mortise-mcp-a", "mortise-web-a"]) {
    const scope = application.startsWith("mortise-web") ? "openid" : "mortise.mcp";
    const user = application.startsWith("mortise-web") ? "demo-org/mgr-a" : "demo-org/emp-a";
    expect(
      (await authorizationCode({ application, user, redirectUri: extension, scope, challenge }))
        .code,
      application,
    ).toBeDefined();
    expect(
      (
        await authorizationCode({
          application,
          user,
          redirectUri: "https://evil.example/callback",
          scope,
          challenge,
        })
      ).code,
    ).toBeUndefined();
  }
});

/**
 * Applications as registered and certificates a case added, while one of the two certificate checks
 * below has them changed. The case puts them back itself; afterAll does it for a case past its
 * timeout, whose body vitest leaves running.
 */
const certChanges = {
  apps: new Map<string, Record<string, any>>(),
  certs: new Set<string>(),
};
/** Puts back what certChanges holds, applications first; records each answer and checks none. */
async function undoCertChanges(session: CasdoorSession): Promise<Record<string, unknown>> {
  const answers: Record<string, unknown> = {};
  const status = (reply: ReturnType<typeof putApp>) =>
    reply.then(
      (done) => done.body.status as unknown,
      () => "unreachable",
    );
  for (const [name, app] of certChanges.apps) {
    answers[name] = await status(putApp(session, name, app));
    if (answers[name] === "ok") certChanges.apps.delete(name);
  }
  for (const id of certChanges.certs) {
    const [owner, name] = id.split("/");
    answers[id] = await status(
      session.request("POST", "/api/delete-cert", { json: { owner, name } }),
    );
    if (answers[id] === "ok") certChanges.certs.delete(id);
  }
  return answers;
}
afterAll(async () => {
  if (certChanges.apps.size + certChanges.certs.size === 0) return;
  const answers = await undoCertChanges(await adminSession());
  expect(
    Object.values(answers).every((answer) => answer === "ok"),
    JSON.stringify(answers),
  ).toBe(true);
});

// Its own timeout: past 60 seconds the next case would start on a changed app.
test("12 第 3 步核对: 本组织应用选了别的组织的证书，Casdoor 照存但签不出令牌，组织管理员建不了也改不成别的组织、全局或同名的证书（D19）", async () => {
  const B = await userSession("mortise-mcp-b", "demo-org-b/adm-b");
  const A = await adminSession();
  const original = await getApp(A, "mortise-mcp-b");
  const old = await mintTokens("mortise-mcp-b", "demo-org-b/emp-b", {
    resource: `${server.base}/mcp`,
  });
  let restored: Record<string, unknown> = {};
  try {
    certChanges.apps.set("mortise-mcp-b", original);
    // Certificates belong to their organization (D19). Naming A's is accepted and stored...
    expect(
      (await putApp(B, "mortise-mcp-b", { ...original, cert: "cert-demo-org" })).body.status,
    ).toBe("ok");
    expect((await getApp(A, "mortise-mcp-b")).cert).toBe("cert-demo-org");
    // ...but Casdoor looks it up in the application's own organization: no code, no refresh.
    // Compared as a boolean: a code Casdoor did issue stays out of the failure output.
    const { challenge } = pkce();
    const issued = await authorizationCode({
      application: "mortise-mcp-b",
      user: "demo-org-b/emp-b",
      resource: `${server.base}/mcp`,
      challenge,
    });
    expect([issued.code === undefined, issued.message]).toEqual([
      true,
      'The cert "cert-demo-org" does not exist',
    ]);
    const refreshed = await tokenRequest({
      grant_type: "refresh_token",
      client_id: clients["mortise-mcp-b"].clientId,
      refresh_token: old.refresh_token,
    });
    expect([refreshed.status, refreshed.body.error, refreshed.body.error_description]).toEqual([
      400,
      "invalid_grant",
      "cert: cert-demo-org cannot be found",
    ]);
    // Its own jwks falls back to every certificate, as for a misspelt name (E13); writeKeys and the
    // operator's check after a rotation see more than one key.
    const jwks = (await (await fetch(`${ISSUER}/.well-known/mortise-mcp-b/jwks`)).json()) as {
      keys: { kid: string }[];
    };
    expect(jwks.keys.map((key) => key.kid)).toEqual(
      expect.arrayContaining(["cert-built-in", "cert-demo-org", "cert-demo-org-b"]),
    );
  } finally {
    // Restore only: an expect here would replace the error that brought us here. Checked below.
    restored = await undoCertChanges(A);
  }
  expect(restored).toMatchObject({ "mortise-mcp-b": "ok" });
  // Nor can B's admin make a certificate of A's, a global one, or one of B's under A's name.
  for (const [owner, name, message] of [
    ["demo-org", "cert-probe-in-a", "Unauthorized operation"],
    ["admin", "cert-probe-global", "Unauthorized operation"],
    [
      "demo-org-b",
      "cert-demo-org",
      "The cert name: cert-demo-org is already used by another organization",
    ],
  ]) {
    const added = await B.request("POST", "/api/add-cert", {
      json: {
        owner,
        name,
        displayName: "核对",
        scope: "JWT",
        type: "x509",
        cryptoAlgorithm: "RS256",
        bitSize: 2048,
        expireInYears: 1,
      },
    });
    expect([added.body.status, added.body.msg], `${owner}/${name}`).toEqual(["error", message]);
    const stored = await A.request("GET", "/api/get-cert", { query: { id: `${owner}/${name}` } });
    expect(stored.body.data ?? null, `${owner}/${name}`).toBeNull();
  }
  // Nor turn one of B's own into one: renamed to A's or the built-in name, or moved to A or to
  // admin, it is refused, stays where it is, and A's application keeps its one key.
  const probe = "cert-rename-b";
  const id = `demo-org-b/${probe}`;
  const made = await B.request("POST", "/api/add-cert", {
    json: {
      owner: "demo-org-b",
      name: probe,
      displayName: "核对",
      scope: "JWT",
      type: "x509",
      cryptoAlgorithm: "RS256",
      bitSize: 2048,
      expireInYears: 1,
    },
  });
  expect(made.body.status).toBe("ok");
  certChanges.certs.add(id);
  const jwksOfA = async () =>
    (await (await fetch(`${ISSUER}/.well-known/mortise-mcp-a/jwks`)).json()) as {
      keys: { kid: string }[];
    };
  try {
    const before = await jwksOfA();
    expect(before.keys.map((key) => key.kid)).toEqual(["cert-demo-org"]);
    const own = (await A.request("GET", "/api/get-cert", { query: { id } })).body.data;
    for (const [field, value, message] of [
      [
        "name",
        "cert-demo-org",
        "The cert name: cert-demo-org is already used by another organization",
      ],
      [
        "name",
        "cert-built-in",
        "The cert name: cert-built-in is already used by another organization",
      ],
      ["owner", "demo-org", "Unauthorized operation"],
      ["owner", "admin", "Unauthorized operation"],
    ]) {
      const updated = await B.request("POST", "/api/update-cert", {
        query: { id },
        json: { ...own, [field]: value },
      });
      expect([updated.body.status, updated.body.msg], `${field} ${value}`).toEqual([
        "error",
        message,
      ]);
      const kept = (await A.request("GET", "/api/get-cert", { query: { id } })).body.data;
      expect([kept?.owner, kept?.name], `${field} ${value}`).toEqual(["demo-org-b", probe]);
      expect(await jwksOfA(), `${field} ${value}`).toEqual(before);
    }
  } finally {
    // Restore only, as above.
    restored = await undoCertChanges(A);
  }
  expect(restored).toMatchObject({ [id]: "ok" });
}, 180_000);

test("12 第 3 步核对: 组织管理员改不了本组织应用的组织、借不来别的应用的 client id、不能往别的组织建应用", async () => {
  const B = await userSession("mortise-mcp-b", "demo-org-b/adm-b");
  const A = await adminSession();
  const original = await getApp(A, "mortise-mcp-b");
  const foreign = await getApp(A, "mortise-mcp-a");
  const otherId = clients["mortise-mcp-a"].clientId;
  try {
    // Not another organization's application.
    const edited = await putApp(B, "mortise-mcp-a", {
      ...foreign,
      redirectUris: ["http://127.0.0.1:47999/x"],
    });
    expect(edited.body.status).toBe("error");
    expect((await getApp(A, "mortise-mcp-a")).redirectUris).toEqual(MCP_REDIRECTS);
    // Moving the application into A (alone, or with A's certificate and a redirect of its own).
    for (const change of [
      { organization: "demo-org" },
      {
        organization: "demo-org",
        cert: "cert-demo-org",
        redirectUris: ["http://127.0.0.1:47999/x"],
      },
    ]) {
      const reply = await putApp(B, "mortise-mcp-b", { ...original, ...change });
      expect([reply.body.status, reply.body.msg], JSON.stringify(change)).toEqual([
        "error",
        "Unauthorized operation",
      ]);
    }
    // Taking A's client id: Casdoor answers ok but changes nothing ("Unaffected").
    const taken = await putApp(B, "mortise-mcp-b", { ...original, clientId: otherId });
    expect([taken.body.status, taken.body.data]).toEqual(["ok", "Unaffected"]);
    const after = await getApp(A, "mortise-mcp-b");
    expect([after.organization, after.cert, after.clientId === original.clientId]).toEqual([
      "demo-org-b",
      "cert-demo-org-b",
      true,
    ]);
    // A new application in A, or one in B under A's client id.
    for (const [name, organization, clientId, message] of [
      ["probe-b-in-a", "demo-org", randomBytes(10).toString("hex"), "Unauthorized operation"],
      [
        "probe-b-dup",
        "demo-org-b",
        otherId,
        `The client ID: ${otherId} is already used by another application`,
      ],
    ]) {
      const added = await B.request("POST", "/api/add-application", {
        json: {
          ...original,
          name,
          organization,
          clientId,
          clientSecret: randomBytes(20).toString("hex"),
        },
      });
      expect([added.body.status, added.body.msg], name).toEqual(["error", message]);
      expect((await getApp(A, name)) ?? null, name).toBeNull();
    }
  } finally {
    expect((await putApp(A, "mortise-mcp-b", original)).body.status).toBe("ok");
    expect((await putApp(A, "mortise-mcp-a", foreign)).body.status).toBe("ok");
  }
});

// Its own timeout: past 60 seconds the next case would start on changed apps.
test("12 第 3 步核对: 两个应用切到新证书后，旧的刷新令牌被拒，新证书签的令牌在服务配上新 kid 之前回 401", async () => {
  const A = await adminSession();
  const resource = `${server.base}/mcp`;
  const old = await mintTokens("mortise-mcp-b", "demo-org-b/emp-b", { resource });
  const mine = await Promise.all(["mortise-mcp-b", "mortise-web-b"].map((name) => getApp(A, name)));
  // The new certificate is the organization's own, as in docs/ops/casdoor.md §换证书 (D19).
  const added = await A.request("POST", "/api/add-cert", {
    json: {
      owner: "demo-org-b",
      name: "cert-rotate-b",
      displayName: "核对",
      scope: "JWT",
      type: "x509",
      cryptoAlgorithm: "RS256",
      bitSize: 2048,
      expireInYears: 1,
    },
  });
  expect(added.body.status).toBe("ok");
  certChanges.certs.add("demo-org-b/cert-rotate-b");
  for (const app of mine) certChanges.apps.set(app.name, app);
  let restored: Record<string, unknown> = {};
  try {
    for (const app of mine)
      expect((await putApp(A, app.name, { ...app, cert: "cert-rotate-b" })).body.status).toBe("ok");
    // Casdoor checks the refresh token against the application's current certificate.
    const refused = await tokenRequest({
      grant_type: "refresh_token",
      client_id: clients["mortise-mcp-b"].clientId,
      refresh_token: old.refresh_token,
    });
    expect([refused.status, refused.body.error]).toEqual([400, "invalid_grant"]);
    const fresh = await mintTokens("mortise-mcp-b", "demo-org-b/emp-b", { resource });
    expect(decodeJwt(fresh.access_token).header.kid).toBe("cert-rotate-b");
    const response = await listWith(fresh.access_token);
    expect(response.status).toBe(401);
    await response.arrayBuffer();
  } finally {
    // Restore only: an expect here would replace the error that brought us here. Checked below.
    restored = await undoCertChanges(A);
  }
  expect(restored).toMatchObject({
    "mortise-mcp-b": "ok",
    "mortise-web-b": "ok",
    "demo-org-b/cert-rotate-b": "ok",
  });
}, 180_000);

/**
 * approval-decision-channel 验收 14: the company login's way in on real Casdoor. Start a login at
 * our start route, have Casdoor issue mortise-web-a a code through /api/login, and hand the code to our
 * callback. A code an access token got (Bearer, no password, no prompt) carries no auth_time and
 * must not log in; one a password got must.
 */
async function companyLoginCallback(signIn: { bearer?: string; password?: string }) {
  const start = await fetch(
    `${server.web}/login/oidc/start?${new URLSearchParams({ org: "demo-org", returnTo: "/approvals" })}`,
    { redirect: "manual" },
  );
  expect(start.status).toBe(303);
  const authorize = new URL(start.headers.get("location")!);
  const oidcCookie = start.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("__Host-mortise-oidc="))!
    .split(";", 1)[0];
  const query = authorize.searchParams;
  const url = new URL("/api/login", ISSUER);
  for (const [key, value] of Object.entries({
    clientId: query.get("client_id")!,
    responseType: "code",
    redirectUri: query.get("redirect_uri")!,
    type: "code",
    scope: query.get("scope")!,
    state: query.get("state")!,
    nonce: query.get("nonce")!,
    code_challenge_method: "S256",
    code_challenge: query.get("code_challenge")!,
  }))
    url.searchParams.set(key, value);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signIn.bearer) headers.authorization = `Bearer ${signIn.bearer}`;
  const issued = await fetch(url, {
    method: "POST",
    headers,
    redirect: "manual",
    body: JSON.stringify({
      application: "mortise-web-a",
      organization: "demo-org",
      type: "code",
      ...(signIn.password === undefined
        ? {}
        : { username: "mgr-a", password: signIn.password, signinMethod: "Password" }),
    }),
  });
  const reply = (await issued.json()) as { status?: string; data?: unknown };
  expect(reply.status).toBe("ok");
  expect(typeof reply.data).toBe("string");
  return fetch(
    `${server.web}/login/oidc/callback?${new URLSearchParams({
      code: reply.data as string,
      state: query.get("state")!,
      iss: ISSUER,
    })}`,
    { headers: { cookie: oidcCookie }, redirect: "manual" },
  );
}
const sessionCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("__Host-mortise-session="))
    ?.split(";", 1)[0];
async function companyLoginVia(signIn: { bearer?: string; password?: string }) {
  const callback = await companyLoginCallback(signIn);
  await callback.arrayBuffer();
  return {
    status: callback.status,
    session: sessionCookie(callback) !== undefined,
  };
}

test("approval-decision-channel 验收 14: 复现 真 Casdoor 上访问令牌走不完公司登录", async () => {
  const casdoor = await adminSession();
  const registered = await getApp(casdoor, "mortise-web-a");
  let restored: unknown;
  try {
    // For this case only, mortise-web-a's one callback is our web callback, as in approveInBrowser.
    webAppToRestore = registered;
    expect(
      (
        await putApp(casdoor, "mortise-web-a", {
          ...registered,
          redirectUris: [`${server.web}/login/oidc/callback`],
        })
      ).body.status,
    ).toBe("ok");
    const tokens = await mintTokens("mortise-mcp-a", "demo-org/mgr-a", {
      resource: server.oauth.resource,
    });
    expect(await companyLoginVia({ bearer: tokens.access_token })).toEqual({
      status: 401,
      session: false,
    });
    expect(await companyLoginVia({ password: users["demo-org/mgr-a"] })).toEqual({
      status: 303,
      session: true,
    });
  } finally {
    restored = await putApp(casdoor, "mortise-web-a", registered).then(
      (reply) => reply.body.status,
      () => "unreachable",
    );
    if (restored === "ok") webAppToRestore = undefined;
  }
  expect(restored).toBe("ok");
  // P4's chain starts at device authorization: the demo applications refuse it as configured.
  for (const application of ["mortise-mcp-a", "mortise-web-a", "mortise-mcp-b", "mortise-web-b"]) {
    const response = await fetch(new URL("/api/device-auth", ISSUER), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clients[application].clientId, scope: "openid" }),
      redirect: "manual",
    });
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error, application).toBe("unauthorized_client");
    expect(body.device_code, application).toBeUndefined();
    expect(response.headers.getSetCookie(), application).toEqual([]);
  }
}, 120_000);

test("feishu-login 验收 5: 加审批人角色后进得去审批页", async () => {
  const casdoor = await adminSession();
  const registered = await getApp(casdoor, "mortise-web-a");
  const password = users["demo-org/mgr-a"];
  const setUsers = (change: (members: string[]) => string[]) =>
    editRole(casdoor, "demo-org/approver", (role) => ({
      ...role,
      users: change(role.users as string[]),
    }));
  const restored: unknown[] = [];
  try {
    webAppToRestore = registered;
    expect(
      (
        await putApp(casdoor, "mortise-web-a", {
          ...registered,
          redirectUris: [`${server.web}/login/oidc/callback`],
        })
      ).body.status,
    ).toBe("ok");
    // 他唯一的角色拿掉，就是第一次用飞书登录进来的样子：有账号，没角色。
    expect((await setUsers((m) => m.filter((id) => id !== "demo-org/mgr-a"))).body.status).toBe(
      "ok",
    );
    const refused = await companyLoginCallback({ password });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("你的账号还没有权限，请找管理员");
    expect(sessionCookie(refused)).toBeUndefined();

    expect((await setUsers((m) => [...m, "demo-org/mgr-a"])).body.status).toBe("ok");
    const accepted = await companyLoginCallback({ password });
    await accepted.arrayBuffer();
    expect(accepted.status).toBe(303);
    const list = await fetch(`${server.web}/approvals`, {
      headers: { cookie: sessionCookie(accepted)! },
      redirect: "manual",
    });
    expect(list.status).toBe(200);
    expect(await list.text()).toContain("<h1>待审批</h1>");
  } finally {
    const status = (reply: Promise<{ body: Record<string, unknown> }>) =>
      reply.then(
        ({ body }) => body.status,
        () => "unreachable",
      );
    restored.push(
      await status(setUsers((m) => [...new Set([...m, "demo-org/mgr-a"])])),
      await status(putApp(casdoor, "mortise-web-a", registered)),
    );
    if (restored[1] === "ok") webAppToRestore = undefined;
  }
  expect(restored).toEqual(["ok", "ok"]);
}, 120_000);
