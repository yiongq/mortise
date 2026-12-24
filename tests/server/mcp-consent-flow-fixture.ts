// 真 HTTP 和 Postgres。oidc-fixture 模拟 Casdoor 校验 PKCE、签发带 nonce 和 auth_time 的
// 身份令牌、返回续期令牌。测试客户端自己生成 PKCE、注册和换码，不直接造 Mortise 授权。
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import {
  createFailedDeliveryReader,
  createGovernance,
  createWebSessionStore,
  type RoleRule,
} from "../../packages/core/src/index.js";
import { createAdminPool, installForTest, type Pool } from "../../packages/core/test/postgres.js";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { createHttpServer } from "../../packages/server/src/http.js";
import { createWebAuth } from "../../packages/server/src/web-auth.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import type { SystemLabels } from "../../packages/server/src/tool-labels.js";
import {
  accessClaims,
  casdoorRole,
  casdoorSign,
  ISSUER,
  oauthFixture,
  ORG_A,
  ORG_B,
  SUB_A,
  SUB_B,
  WEB_A,
} from "./oauth-fixture.js";
import { startAuthorizationServer } from "./oidc-fixture.js";

export const employee = {
  organization: ORG_A,
  sub: SUB_A,
  roles: [{ owner: ORG_A, name: "employee" }],
};
export const tenant = "tenant-casdoor-a";

export async function listen(server: Server, port = 0) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback listener");
  return address.port;
}

export async function closeServer(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

export async function startConsent(
  local?: { pool: Pool; close(): Promise<void> },
  real?: { webClientId: string; jwksFile: string; tokenEndpoint: string },
  scenario: {
    extraRead?: boolean;
    approval?: RoleRule["approval"];
    secondOrganization?: boolean;
    labels?: SystemLabels;
    readTools?: string[];
  } = {},
) {
  const installed = local ? undefined : await installForTest();
  const admin = local?.pool ?? createAdminPool();
  const pool = local?.pool ?? installed!.pools.mortise_app;
  const fixture = oauthFixture();
  let time = Date.now();
  const now = () => (real ? new Date() : new Date(time));
  const seconds = () => Math.floor(time / 1000);
  // 仿 Casdoor 的 refresh_token 轮换。只认本机登录发过、且还没有被换掉的令牌。
  const used = new Set<string>();
  const upstream = {
    mode: "ok" as "ok" | "disabled" | "empty" | "reviewer" | "busy",
    wait: undefined as (() => Promise<void>) | undefined,
    calls: 0,
  };
  const as = real
    ? undefined
    : await startAuthorizationServer({
        now: seconds,
        async refresh(form) {
          upstream.calls++;
          await upstream.wait?.();
          const token = form.refresh_token;
          if (upstream.mode === "busy") return { status: 503, body: { error: "server_error" } };
          if (
            upstream.mode === "disabled" ||
            form.client_id !== WEB_A ||
            !token?.startsWith("synthetic-refresh-") ||
            !as?.issued.includes(token) ||
            used.has(token)
          )
            return { status: 400, body: { error: "invalid_grant" } };
          used.add(token);
          const refresh = "synthetic-refresh-" + randomBytes(24).toString("base64url");
          as.issued.push(refresh);
          const access = casdoorSign({
            ...accessClaims(),
            aud: [WEB_A],
            azp: WEB_A,
            iat: seconds(),
            nbf: seconds(),
            exp: seconds() + 900,
            roles:
              upstream.mode === "empty"
                ? []
                : [casdoorRole(ORG_A, upstream.mode === "reviewer" ? "approver" : "employee")],
          });
          return {
            status: 200,
            body: {
              access_token: access,
              refresh_token: refresh,
              token_type: "Bearer",
              expires_in: 900,
            },
          };
        },
      });
  const metadata = { calls: [] as string[], document: undefined as unknown };

  let server: Server | undefined;
  async function close() {
    if (server?.listening) await closeServer(server);
    await as?.close();
    rmSync(fixture.dir, { recursive: true, force: true });
    if (local) await local.close();
    else {
      await admin.query("DROP SCHEMA IF EXISTS demo CASCADE");
      await admin.end();
      await installed!.cleanup();
    }
  }
  try {
    if (local) await admin.query("RESET ROLE");
    await admin.query(
      readFileSync(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
    );
    await admin.query(
      "INSERT INTO demo.records(tenant_id,id,owner,value,secret) VALUES ($1,'own',$2,'my-row','masked'),($1,'other',$3,'other-row','masked')",
      [tenant, actorUserId(ISSUER, SUB_A), actorUserId(ISSUER, SUB_B)],
    );
    if (local) await admin.query("SET ROLE mortise_app");
    const reservation = createServer();
    const port = await listen(reservation);
    await closeServer(reservation);
    const origin = `http://127.0.0.1:${port}`;
    const resource = `${origin}/mcp`;
    const keys = generateKeyPairSync("ed25519");
    writeFileSync(join(fixture.dir, "csrf.key"), randomBytes(32), { mode: 0o600 });
    writeFileSync(
      join(fixture.dir, "sign.pem"),
      keys.privateKey.export({ type: "pkcs8", format: "pem" }),
      { mode: 0o600 },
    );
    writeFileSync(join(fixture.dir, "grant.key"), randomBytes(32).toString("base64url"), {
      mode: 0o600,
    });
    const tools = ["demo_read", "demo_write"];
    const systems = createRuntimeSystems({ demoEnabled: true });
    if (scenario.approval) systems[0].rbac.roles.requester.approval = scenario.approval;
    if (scenario.extraRead) {
      // A role-visible alias of the demo read tool deliberately outside personal readTools.
      const binding = systems[0];
      const original = binding.connector;
      const read = original.tools().find((t) => t.name === "demo_read")!;
      tools.push("demo_catalog");
      binding.rbac.roles.requester.tools = [...tools];
      binding.connector = {
        ...original,
        tools: () => [...original.tools(), { ...read, name: "demo_catalog" }],
        execute: (call, principal, tx) =>
          original.execute(
            call.tool === "demo_catalog" ? { ...call, tool: "demo_read" } : call,
            principal,
            tx,
          ),
      };
    }
    const { raw } = fixture;
    const config = loadRequestConfig(
      JSON.stringify({
        ...raw,
        allowedHosts: [new URL(origin).host],
        allowedOrigins: [origin],
        integrations: raw.integrations.map((i) => ({ ...i, tools })),
        approvalBaseUrl: `${origin}/approvals`,
        web: { origin, csrfKeyFile: "csrf.key" },
        oauth: {
          ...raw.oauth,
          jwksFile: real?.jwksFile ?? raw.oauth.jwksFile,
          resource,
          tools,
          organizations: {
            [ORG_A]: {
              ...raw.oauth.organizations[ORG_A],
              ...(real ? { webClientId: real.webClientId, kids: ["cert-demo-org"] } : {}),
              clients: [],
              roles: [
                { casdoor: "employee", role: "requester" },
                { casdoor: "approver", role: "reviewer" },
              ],
            },
            ...(scenario.secondOrganization
              ? {
                  [ORG_B]: {
                    ...raw.oauth.organizations[ORG_B],
                    clients: [],
                    roles: [{ casdoor: "employee", role: "requester" }],
                  },
                }
              : {}),
          },
          web: { ...raw.oauth.web, tokenEndpoint: real?.tokenEndpoint ?? as!.tokenEndpoint },
          authorizationServer: {
            signingKeyFile: "sign.pem",
            grantKeyFile: "grant.key",
            readTools: scenario.readTools ?? ["demo_read"],
          },
        },
      }),
      { registeredTools: tools, systems: ["demo"], baseDirectory: fixture.dir },
    );
    const governance = createGovernance({
      pool,
      systems,
      now,
      signer: { keyId: "synthetic-consent", privateKey: generateKeyPairSync("ed25519").privateKey },
      approvalBaseUrl: config.approvalBaseUrl,
    });
    const options = {
      pool,
      config,
      governance,
      async oauthMetadata(url: string) {
        metadata.calls.push(url);
        if (!metadata.document) throw new Error("Metadata unavailable");
        return metadata.document;
      },
      approvals: governance,
      connectors: systems.map((s) => s.connector),
      ...(scenario.labels ? { labels: scenario.labels } : {}),
      web: {
        now,
        sessions: createWebSessionStore({ pool, now }),
        failedDeliveries: createFailedDeliveryReader({ pool, systems }),
      },
    };
    server = createHttpServer(options);
    await listen(server, port);

    function request(path: string, init: RequestInit = {}) {
      const target = new URL(path, origin);
      if (target.origin !== origin) throw new Error("Expected local Mortise URL");
      return fetch(target, { ...init, redirect: "manual" });
    }
    function submit(path: string, fields: Record<string, string>, cookie = "") {
      return request(path, {
        method: "POST",
        headers: { origin, cookie },
        body: new URLSearchParams(fields),
      });
    }
    async function client(redirect = "http://127.0.0.1:53210/back", name = "Synthetic Desktop") {
      const registered = await request("/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: name, redirect_uris: [redirect] }),
      });
      if (registered.status !== 201) throw new Error(`Registration returned ${registered.status}`);
      const { client_id } = (await registered.json()) as { client_id: string };
      if (!client_id) throw new Error("Missing client_id");
      const verifier = randomBytes(32).toString("base64url");
      const params = {
        client_id,
        redirect_uri: redirect,
        response_type: "code",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        state: "round trip & + 中文",
        resource,
      };
      return {
        name,
        params,
        path: `/oauth/authorize?${new URLSearchParams(params)}`,
        exchange: (code: string, change: Record<string, string> = {}) =>
          submit("/oauth/token", {
            grant_type: "authorization_code",
            client_id,
            redirect_uri: redirect,
            code,
            code_verifier: verifier,
            resource,
            ...change,
          }),
      };
    }
    return {
      get as() {
        if (!as) throw new Error("Real Casdoor has no test double");
        return as;
      },
      auth: createWebAuth({ config, sessions: options.web.sessions, now }),
      sessions: options.web.sessions,
      upstream,
      metadata,
      seconds,
      admin,
      origin,
      resource,
      request,
      submit,
      client,
      close,
      advance(seconds: number) {
        time += seconds * 1000;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export type Consent = Awaited<ReturnType<typeof startConsent>>;
