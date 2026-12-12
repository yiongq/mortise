// spec 12 §Casdoor 本机部署和配置：模板、生成脚本和 compose 的静态检查，不起容器（真 Casdoor 在 test:oauth）。
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import YAML from "yaml";
import { expect, test } from "vitest";
import { loadRequestConfig } from "../../packages/server/src/config.js";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const casdoor = join(repository, "packages/server/demo/casdoor.mjs");
const oauthDemo = join(repository, "packages/server/demo/oauth-demo.mjs");
const template = (name: string) =>
  readFileSync(join(repository, "packages/server/demo/casdoor", name), "utf8");
const DIGEST = "sha256:97305c39e379c9417468be1df82582bb46bff9cbaf11b8d5f5e41dc601a5f63d";
const DATABASE_IMAGE =
  "postgres:18.6@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42";

function demoDirectory(): string {
  const output = execFileSync(
    process.execPath,
    [join(repository, "packages/server/demo/setup.mjs")],
    { encoding: "utf8" },
  );
  const directory = /^Demo files: (.+)\n$/.exec(output)?.[1];
  if (!directory) throw new Error("Expected demo directory");
  return directory;
}

test("12 第 3 步: Casdoor 初始化文件只写进仓库外 0700 目录的 0600 文件，输出只有路径", () => {
  const directory = demoDirectory();
  try {
    const run = spawnSync(process.execPath, [casdoor, "setup", directory], { encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe(`Casdoor files: ${directory}\n`);
    expect(run.stderr).toBe("");
    expect(directory.startsWith(`${repository}/`)).toBe(false);
    const files = [
      "casdoor-conf/app.conf",
      "casdoor-conf/init_data.json",
      "casdoor-db-secret/casdoor-db-password",
      "casdoor-admin-password",
      "casdoor-users.json",
      "casdoor-clients.json",
    ];
    for (const sub of ["casdoor-conf", "casdoor-db-secret"])
      expect(statSync(join(directory, sub)).mode & 0o777, sub).toBe(0o700);
    for (const file of files)
      expect(statSync(join(directory, file)).mode & 0o777, file).toBe(0o600);
    expect(readdirSync(join(directory, "casdoor-conf")).sort()).toEqual([
      "app.conf",
      "init_data.json",
    ]);
    expect(existsSync(join(directory, "casdoor-cert-scratch"))).toBe(false);

    const appConf = readFileSync(join(directory, "casdoor-conf/app.conf"), "utf8");
    const init = JSON.parse(readFileSync(join(directory, "casdoor-conf/init_data.json"), "utf8"));
    expect(appConf).not.toContain("{{");
    expect(JSON.stringify(init)).not.toContain("{{");
    const dbPassword = readFileSync(
      join(directory, "casdoor-db-secret/casdoor-db-password"),
      "utf8",
    ).trim();
    const adminPassword = readFileSync(join(directory, "casdoor-admin-password"), "utf8").trim();
    // Booleans first: a failing match would print the generated values.
    expect(appConf.includes(`password=${dbPassword} host=casdoor-db`)).toBe(true);
    expect(appConf.includes(`initAdminPassword = "${adminPassword}"`)).toBe(true);
    const users = JSON.parse(readFileSync(join(directory, "casdoor-users.json"), "utf8"));
    const clients = JSON.parse(readFileSync(join(directory, "casdoor-clients.json"), "utf8"));
    expect(Object.keys(users).sort()).toEqual(
      init.users.map((u: { owner: string; name: string }) => `${u.owner}/${u.name}`).sort(),
    );
    // Client secrets are generated because Casdoor wants one, and are never exported.
    expect(JSON.stringify(clients)).not.toMatch(/clientSecret|[0-9a-f]{40}/);
    for (const app of init.applications) {
      expect(/^[0-9a-f]{40}$/.test(app.clientSecret), app.name).toBe(true);
      expect(clients[app.name]).toEqual({
        organization: app.organization,
        clientId: app.clientId,
        cert: app.cert,
      });
    }
    for (const cert of init.certs) {
      expect(cert.privateKey.includes("PRIVATE KEY-----"), cert.name).toBe(true);
      expect(cert.certificate).toContain("BEGIN CERTIFICATE");
    }
    const secrets = [
      dbPassword,
      adminPassword,
      ...Object.values(users as Record<string, string>),
      ...init.applications.map((a: { clientSecret: string }) => a.clientSecret),
      ...init.certs.map((c: { privateKey: string }) => c.privateKey.split("\n")[1]),
    ];
    expect(new Set(secrets).size).toBe(secrets.length);
    expect(secrets.filter((s) => `${run.stdout}${run.stderr}`.includes(s)).length).toBe(0);

    // A second run refuses to overwrite, and still prints no generated value.
    const again = spawnSync(process.execPath, [casdoor, "setup", directory], { encoding: "utf8" });
    expect(again.status).toBe(1);
    expect(again.stdout).toBe("");
    expect(secrets.filter((s) => again.stderr.includes(s)).length).toBe(0);
    expect(
      readFileSync(join(directory, "casdoor-admin-password"), "utf8").trim() === adminPassword,
    ).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("12 第 3 步: 模板里的密钥都是占位，应用只开授权码和刷新、JWT-Custom 只带 Owner 和 Roles", () => {
  const appConf = template("app.conf.template");
  expect(appConf).toMatch(/^origin = "http:\/\/127\.0\.0\.1:18081"$/m);
  expect(appConf).toMatch(/^initDataNewOnly = true$/m);
  expect(appConf).toMatch(/^initAdminPassword = "\{\{adminPassword\}\}"$/m);
  expect(appConf).toContain("password={{dbPassword}} host=casdoor-db");
  const init = JSON.parse(template("init-data.template.json"));
  expect(init.organizations.map((o: { name: string }) => o.name)).toEqual([
    "demo-org",
    "demo-org-b",
  ]);
  for (const org of init.organizations)
    expect(org, org.name).toMatchObject({ dcrPolicy: "disabled", useOrganizationIssuer: false });
  // Each organization owns its certificate (D19): another organization's application cannot sign
  // with it. Its own admin can read the private key; he can already rewrite any claim (E28).
  expect(init.certs.map((c: { owner: string; name: string }) => `${c.owner}/${c.name}`)).toEqual([
    "demo-org/cert-demo-org",
    "demo-org-b/cert-demo-org-b",
  ]);
  for (const cert of init.certs) {
    expect(cert.privateKey).toBe(`{{privateKey:${cert.name}}}`);
    expect(cert.certificate).toBe(`{{certificate:${cert.name}}}`);
  }
  const orgs = new Map(
    init.organizations.map((o: { name: string }, i: number) => [o.name, "ab"[i]]),
  );
  for (const app of init.applications) {
    const kind = app.name.startsWith("mortise-mcp-") ? "mcp" : "web";
    expect(app.name).toBe(`mortise-${kind}-${orgs.get(app.organization)}`);
    expect(app.name).not.toContain("-org-");
    expect(app.cert).toBe(`cert-${app.organization}`);
    expect(app.clientSecret).toBe(`{{clientSecret:${app.name}}}`);
    expect(app, app.name).toMatchObject({
      grantTypes: kind === "mcp" ? ["refresh_token"] : [],
      tokenFormat: "JWT-Custom",
      tokenFields: ["Owner", "Roles"],
      tokenAttributes: [],
      expireInHours: 0.25,
      refreshExpireInHours: 168,
      disableRefreshRotation: false,
      customScopes: [],
      enableSignUp: false,
      enableGuestSignin: false,
      enableAutoSignin: false,
      enableSigninSession: false,
      isShared: false,
      providers: [],
      // Password only (D9).
      signinMethods: [{ name: "Password", displayName: "Password", rule: "All" }],
      // MCP: the test client's callback, then mcp-remote's on both loopback hosts, without a port
      // (Casdoor ignores loopback ports, E28; mcp-remote derives its port, E11). Web: one callback.
      redirectUris:
        kind === "mcp"
          ? [
              "http://127.0.0.1:47801/callback",
              "http://127.0.0.1/oauth/callback",
              "http://localhost/oauth/callback",
            ]
          : ["http://127.0.0.1:18080/login/oidc/callback"],
    });
    expect(app.scopes.map((s: { name: string }) => s.name)).toEqual(
      kind === "mcp" ? ["openid", "mortise.mcp", "offline_access"] : ["openid"],
    );
    // The login page gets the product name, a logo and the colour, never HTML or CSS.
    for (const field of [
      "headerHtml",
      "pageHtml",
      "footerHtml",
      "signinHtml",
      "signupHtml",
      "formCss",
      "formCssMobile",
      "formSideHtml",
      "enableCustomScript",
    ])
      expect(app[field], `${app.name} ${field}`).toBeUndefined();
    expect(app.displayName).toBe("mortise");
    expect(app.themeData.colorPrimary).toMatch(/^#[0-9a-f]{6}$/);
    expect(app.logo.length).toBeLessThanOrEqual(200);
  }
  for (const user of init.users) {
    expect(user.password).toBe(`{{password:${user.owner}/${user.name}}}`);
    expect([user.email, user.phone]).toEqual(["", ""]);
  }
  expect(init.users.map((u: { owner: string; name: string }) => `${u.owner}/${u.name}`)).toEqual([
    "demo-org/emp-a",
    "demo-org/mgr-a",
    "demo-org/xorg-a",
    "demo-org-b/emp-b",
    "demo-org-b/mgr-b",
    "demo-org-b/adm-b",
  ]);
  expect(
    init.users.filter((u: { isAdmin: boolean }) => u.isAdmin).map((u: { name: string }) => u.name),
  ).toEqual(["adm-b"]);
  // An organization's roles name only that organization's users, roles and groups (E28).
  for (const role of init.roles)
    for (const ref of [...role.users, ...role.roles, ...role.groups])
      expect(ref.startsWith(`${role.owner}/`), `${role.owner}/${role.name} ${ref}`).toBe(true);
  const oauth = JSON.parse(template("oauth.template.json"));
  // spec §吊销、有效期和换签发方: the demo caps access tokens at Casdoor's 15 minutes.
  expect(oauth.maxTokenLifetimeSeconds).toBe(900);
  // Inside compose the service reaches Casdoor by its service name and container port; test:oauth
  // keeps this path and swaps only the origin.
  expect(oauth.web.tokenEndpoint).toBe("http://casdoor:8000/api/login/oauth/access_token");
  for (const [org, value] of Object.entries(oauth.organizations) as [
    string,
    Record<string, unknown>,
  ][])
    expect(value, org).toMatchObject({
      clients: [`{{clientId:mortise-mcp-${orgs.get(org)}}}`],
      webClientId: `{{clientId:mortise-web-${orgs.get(org)}}}`,
      kids: [`{{kid:${org}}}`],
    });
});

test("12 第 3 步: compose 里 Casdoor 钉死 digest、只发布在回环 18081，它的库在独立的内部网络", () => {
  const compose = YAML.parse(readFileSync(join(repository, "compose.demo.yaml"), "utf8"));
  const { casdoor: server, "casdoor-db": database, serve } = compose.services;
  expect(server.image).toBe(`casbin/casdoor:v4.30.0@${DIGEST}`);
  expect(server.ports).toEqual(["127.0.0.1:18081:8000"]);
  expect(server.volumes).toEqual(["casdoor-conf:/conf:ro"]);
  expect(server.networks).toEqual(["casdoor", "ingress"]);
  expect(server.security_opt).toEqual(["no-new-privileges:true"]);
  expect(server.cap_drop).toEqual(["ALL"]);
  expect(server.read_only).toBe(true);
  expect(server.tmpfs).toEqual(["/tmp"]);
  expect(server.depends_on).toEqual({ "casdoor-db": { condition: "service_healthy" } });
  // Secrets reach Casdoor only through the staged volumes, never through the environment.
  expect([server.environment, server.env_file]).toEqual([undefined, undefined]);
  expect(database.env_file).toBeUndefined();
  expect(database.environment).toEqual({
    POSTGRES_DB: "casdoor",
    POSTGRES_USER: "casdoor",
    POSTGRES_PASSWORD_FILE: "/run/secrets/casdoor-db-password",
  });
  // Pinned by digest, and the one-off container that stages the init files uses the same image.
  expect(database.image).toBe(DATABASE_IMAGE);
  const helper = /export const HELPER_IMAGE =\s*"([^"]+)";/.exec(readFileSync(casdoor, "utf8"));
  expect(helper?.[1]).toBe(DATABASE_IMAGE);
  expect(database.networks).toEqual(["casdoor"]);
  expect(database.ports).toBeUndefined();
  expect(database.volumes).toEqual([
    "casdoor-db:/var/lib/postgresql",
    "casdoor-db-secret:/run/secrets:ro",
  ]);
  expect(compose.networks.casdoor).toEqual({ internal: true });
  // The business database stays out of Casdoor's reach and the other way round.
  expect(compose.services.db.networks).toEqual(["demo"]);
  expect(serve.networks).not.toContain("casdoor");
});

test("12 第 3 步: 公钥文件只收每个应用正好一把、kid 是它的证书名、就是生成的那张证书的钥匙，签发方要是写死的 origin", async () => {
  const directory = demoDirectory();
  const served = {
    issuer: "http://127.0.0.1:18081",
    jwks: (app: string) => [jwk(app)] as unknown[],
  };
  const fake = createServer((req, res) => {
    const app = /^\/\.well-known\/([^/]+)\/jwks$/.exec(req.url ?? "")?.[1];
    const body =
      req.url === "/.well-known/openid-configuration"
        ? { issuer: served.issuer }
        : app
          ? { keys: served.jwks(app) }
          : undefined;
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  const address = fake.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  let init: {
    certs: { name: string; certificate: string }[];
    applications: { name: string; cert: string }[];
  };
  const certOf = (app: string) => init.applications.find((a) => a.name === app)!.cert;
  function jwk(app: string, cert = certOf(app), kid = cert) {
    const x509 = new X509Certificate(init.certs.find((c) => c.name === cert)!.certificate);
    const { n, e } = x509.publicKey.export({ format: "jwk" });
    return { alg: "RS256", e, kid, kty: "RSA", n, use: "sig", x5c: [x509.raw.toString("base64")] };
  }
  const probe = `const m = await import(${JSON.stringify(pathToFileURL(casdoor).href)});
try { await m.writeKeys(process.argv[1], process.argv[2]); process.stdout.write("ok"); }
catch (error) { process.stdout.write(m.failureReason(error)); }`;
  const run = async () =>
    (
      await promisify(execFile)(
        process.execPath,
        ["--input-type=module", "-e", probe, directory, `http://127.0.0.1:${address.port}`],
        { encoding: "utf8" },
      )
    ).stdout;
  try {
    expect(spawnSync(process.execPath, [casdoor, "setup", directory]).status).toBe(0);
    const initFile = join(directory, "casdoor-conf/init_data.json");
    init = JSON.parse(readFileSync(initFile, "utf8"));
    const cases: [string, () => void, string][] = [
      [
        "签发方不是写死的 origin",
        () => (served.issuer = "http://casdoor:8000"),
        "Casdoor issuer is not its pinned origin",
      ],
      [
        "应用名写错回落成全部证书",
        () => (served.jwks = (app) => [jwk(app), jwk("mortise-mcp-b")]),
        "jwks of mortise-mcp-a must hold exactly one key",
      ],
      [
        "别的组织的证书",
        () => (served.jwks = (app) => [app === "mortise-web-a" ? jwk("mortise-mcp-b") : jwk(app)]),
        "jwks of mortise-web-a is not signed by its own certificate",
      ],
      [
        "cert-built-in",
        () => (served.jwks = (app) => [jwk(app, certOf(app), "cert-built-in")]),
        "jwks of mortise-mcp-a is not signed by its own certificate",
      ],
      [
        "kid 对、钥匙是别的证书的",
        () =>
          (served.jwks = (app) => [
            jwk(app, app.endsWith("-a") ? "cert-demo-org-b" : certOf(app), certOf(app)),
          ]),
        "jwks of mortise-mcp-a is not the generated certificate",
      ],
      ...(
        [
          ["x5c", jwk("mortise-mcp-b").x5c],
          ["n", jwk("mortise-mcp-b").n],
          ["e", "Aw"],
          ["kty", "EC"],
          ["alg", "RS512"],
          ["use", "enc"],
        ] as const
      ).map(
        ([field, value]) =>
          [
            `${field} 和生成的证书对不上`,
            () => (served.jwks = (app: string) => [{ ...jwk(app), [field]: value }]),
            "jwks of mortise-mcp-a is not the generated certificate",
          ] as [string, () => void, string],
      ),
      [
        "同一个 kid 两份不同",
        () =>
          (served.jwks = (app) => [
            app === "mortise-web-a" ? { ...jwk(app), x5t: "synthetic" } : jwk(app),
          ]),
        "two different keys are published as cert-demo-org",
      ],
    ];
    for (const [name, arrange, message] of cases) {
      served.issuer = "http://127.0.0.1:18081";
      served.jwks = (app) => [jwk(app)];
      arrange();
      expect(await run(), name).toBe(message);
      expect(existsSync(join(directory, "oauth-jwks.json")), name).toBe(false);
    }
    // Init data the template should never produce: each is refused before anything is written.
    const original = readFileSync(initFile, "utf8");
    const broken: [string, (data: any) => void, string][] = [
      [
        "一个组织两张证书",
        secondCertificate,
        "organization demo-org must sign with one certificate",
      ],
      [
        "应用的证书不是生成的",
        (data) => (app(data, "mortise-mcp-a").cert = "cert-missing"),
        "jwks of mortise-mcp-a is not signed by its own certificate",
      ],
      [
        "应用的组织不认识",
        (data) => (app(data, "mortise-mcp-a").organization = "demo-org-c"),
        "unknown organization of mortise-mcp-a",
      ],
      [
        "证书归全局",
        (data) => setOwner(data, "cert-demo-org", "admin"),
        "certificate cert-demo-org of mortise-mcp-a is not owned by demo-org",
      ],
      [
        "证书归别的组织",
        (data) => setOwner(data, "cert-demo-org-b", "demo-org"),
        "certificate cert-demo-org-b of mortise-mcp-b is not owned by demo-org-b",
      ],
    ];
    function app(data: any, name: string) {
      return data.applications.find((a: { name: string }) => a.name === name);
    }
    function setOwner(data: any, cert: string, owner: string) {
      data.certs.find((c: { name: string }) => c.name === cert).owner = owner;
    }
    // demo-org gets a second certificate of its own (B's key under another name) for mortise-web-a.
    function secondCertificate(data: any) {
      const copy = data.certs.find((c: { name: string }) => c.name === "cert-demo-org-b");
      data.certs.push({ ...copy, owner: "demo-org", name: "cert-demo-org-2" });
      app(data, "mortise-web-a").cert = "cert-demo-org-2";
    }
    for (const [name, change, message] of broken) {
      const data = JSON.parse(original);
      change(data);
      writeFileSync(initFile, JSON.stringify(data));
      init = data;
      served.issuer = "http://127.0.0.1:18081";
      served.jwks = (name) => [
        jwk(name, certOf(name) === "cert-missing" ? "cert-demo-org" : certOf(name), certOf(name)),
      ];
      expect(await run(), name).toBe(message);
      expect(existsSync(join(directory, "oauth-jwks.json")), name).toBe(false);
    }
    writeFileSync(initFile, original);
    init = JSON.parse(original);
    // Fields Casdoor might add and extra chain entries are not carried over: the file is rebuilt
    // from the generated certificates.
    served.jwks = (name) => [{ ...jwk(name), x5t: "synthetic", x5c: [...jwk(name).x5c, "c3ludA"] }];

    expect(await run()).toBe("ok");
    const jwks = JSON.parse(readFileSync(join(directory, "oauth-jwks.json"), "utf8"));
    expect(jwks.keys.map((key: { kid: string }) => key.kid)).toEqual([
      "cert-demo-org",
      "cert-demo-org-b",
    ]);
    expect(jwks.keys).toEqual([jwk("mortise-mcp-a"), jwk("mortise-mcp-b")]);
    const clients = JSON.parse(readFileSync(join(directory, "casdoor-clients.json"), "utf8"));
    const oauth = JSON.parse(readFileSync(join(directory, "oauth-config.json"), "utf8"));
    expect(statSync(join(directory, "oauth-config.json")).mode & 0o777).toBe(0o600);
    expect(oauth.organizations["demo-org"]).toMatchObject({
      clients: [clients["mortise-mcp-a"].clientId],
      webClientId: clients["mortise-web-a"].clientId,
      kids: ["cert-demo-org"],
    });
    expect(oauth.organizations["demo-org-b"]).toMatchObject({
      clients: [clients["mortise-mcp-b"].clientId],
      webClientId: clients["mortise-web-b"].clientId,
      kids: ["cert-demo-org-b"],
    });
  } finally {
    await new Promise<void>((done) => fake.close(() => done()));
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);

test("12 第 3 步: down 查不清残留或者有残留时报错、留着演示目录，查清了才删", () => {
  const bin = mkdtempSync(join(tmpdir(), "casdoor-fake-docker-"));
  const fake = join(bin, "docker");
  // [名字, 假 docker 的脚本, 期望的退出码]; the fake answers compose down and the three listings.
  const cases: [string, string, number][] = [
    ["卷列不出来", 'case "$1 $2" in "volume ls") exit 1;; esac; exit 0', 1],
    ["网络列不出来", 'case "$1 $2" in "network ls") exit 1;; esac; exit 0', 1],
    ["容器列不出来", 'case "$1" in ps) exit 1;; esac; exit 0', 1],
    ["compose down 失败", 'case "$1" in compose) exit 1;; esac; exit 0', 1],
    [
      "留下本项目的卷",
      'case "$1 $2" in "volume ls") echo "${PROJECT}_casdoor-db";; esac; exit 0',
      1,
    ],
    ["别的项目的卷不算", 'case "$1 $2" in "volume ls") echo other_casdoor-db;; esac; exit 0', 0],
  ];
  try {
    for (const [name, script, status] of cases) {
      const directory = demoDirectory();
      const project = /^COMPOSE_PROJECT_NAME=(\S+)$/m.exec(
        readFileSync(join(directory, "compose.env"), "utf8"),
      )![1];
      writeFileSync(fake, `#!/bin/sh\nPROJECT=${project}\n${script}\n`);
      chmodSync(fake, 0o700);
      try {
        const run = spawnSync(process.execPath, [casdoor, "down", directory], {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        });
        expect(run.status, name).toBe(status);
        expect(existsSync(directory), name).toBe(status !== 0);
        if (status !== 0) expect(run.stderr, name).toContain(`kept ${directory}`);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("12 第 3 步: 意外的错误只打印类型，不带它的消息", async () => {
  const probe = `const m = await import(${JSON.stringify(pathToFileURL(casdoor).href)});
process.stdout.write(m.failureReason(new TypeError("secret-ish message")));`;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--input-type=module", "-e", probe],
    { encoding: "utf8" },
  );
  expect(stdout).toBe("unexpected TypeError");
  expect(stdout.includes("secret-ish")).toBe(false);
});

test("12 第 3 步: 18081 有程序在听时 up 报错退出，不调 docker", async () => {
  const directory = demoDirectory();
  const bin = mkdtempSync(join(tmpdir(), "casdoor-fake-docker-"));
  const calls = join(bin, "calls");
  writeFileSync(join(bin, "docker"), `#!/bin/sh\necho "$*" >> '${calls}'\nexit 1\n`);
  chmodSync(join(bin, "docker"), 0o700);
  // Hold 18081 here; if something else already holds it, the port is just as taken.
  const listener = createNetServer();
  const held = await new Promise<boolean>((done) => {
    listener.once("error", () => done(false));
    listener.listen(18081, "127.0.0.1", () => done(true));
  });
  try {
    let status = 0;
    let stderr = "";
    try {
      ({ stderr } = await promisify(execFile)(process.execPath, [casdoor, "up", directory], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      }));
    } catch (error) {
      ({ code: status, stderr } = error as { code: number; stderr: string });
    }
    expect(status).toBe(1);
    expect(stderr).toBe(
      "Casdoor up failed: 127.0.0.1:18081 is already in use; stop whatever listens there first\n",
    );
    expect(existsSync(calls)).toBe(false);
  } finally {
    if (held) await new Promise<void>((done) => listener.close(() => done()));
    rmSync(bin, { recursive: true, force: true });
    rmSync(directory, { recursive: true, force: true });
  }
});

test("12 第 3 步: up 之前先探端口，有程序在听就当占用", async () => {
  const listener = createNetServer();
  await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  // The port goes in the environment: casdoor.mjs resolves argv[1] to see whether it was run as a script.
  const probe = `const m = await import(${JSON.stringify(pathToFileURL(casdoor).href)});
process.stdout.write(String(await m.portInUse(Number(process.env.PROBE_PORT))));`;
  const run = async () =>
    (
      await promisify(execFile)(process.execPath, ["--input-type=module", "-e", probe], {
        encoding: "utf8",
        env: { ...process.env, PROBE_PORT: String(address.port) },
      })
    ).stdout;
  try {
    expect(await run()).toBe("true");
  } finally {
    await new Promise<void>((done) => listener.close(() => done()));
  }
  expect(await run()).toBe("false");
});

test("12 第 5 步: 演示开 03 的 web 和 oauth.web、加桌面第一步的集成，服务照这份配置能启动", async () => {
  const directory = demoDirectory();
  const file = (name: string) => join(directory, name);
  let init: {
    certs: { name: string; certificate: string }[];
    applications: { name: string; cert: string; redirectUris: string[] }[];
  };
  // A fake Casdoor publishing the generated certificates, so writeKeys writes the oauth block.
  const fake = createServer((req, res) => {
    const app = /^\/\.well-known\/([^/]+)\/jwks$/.exec(req.url ?? "")?.[1];
    const name = init.applications.find((a) => a.name === app)?.cert;
    const cert = init.certs.find((c) => c.name === name);
    let body: unknown;
    if (req.url === "/.well-known/openid-configuration")
      body = { issuer: "http://127.0.0.1:18081" };
    else if (cert) {
      const x509 = new X509Certificate(cert.certificate);
      const { n, e } = x509.publicKey.export({ format: "jwk" });
      const x5c = [x509.raw.toString("base64")];
      body = { keys: [{ alg: "RS256", e, kid: cert.name, kty: "RSA", n, use: "sig", x5c }] };
    }
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  const address = fake.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  const run = (probe: string, ...args: string[]) =>
    promisify(execFile)(process.execPath, ["--input-type=module", "-e", probe, ...args], {
      encoding: "utf8",
    });
  const href = (path: string) => JSON.stringify(pathToFileURL(path).href);
  const writeServeConfig = `const m = await import(${href(oauthDemo)});
m.writeServeConfig(process.argv[1]);`;
  try {
    expect(spawnSync(process.execPath, [casdoor, "setup", directory]).status).toBe(0);
    init = JSON.parse(readFileSync(file("casdoor-conf/init_data.json"), "utf8"));
    await run(
      `const m = await import(${href(casdoor)});
await m.writeKeys(process.argv[1], process.argv[2]);`,
      directory,
      `http://127.0.0.1:${address.port}`,
    );
    const before = JSON.parse(readFileSync(file("serve-config.json"), "utf8"));
    const written = await run(writeServeConfig, directory);
    expect([written.stdout, written.stderr]).toEqual(["", ""]);
    for (const name of [
      "serve-config.json",
      "web-csrf-key",
      "desktop-credential",
      "desktop-requester-claims.json",
      "desktop-reviewer-claims.json",
    ])
      expect(statSync(file(name)).mode & 0o777, name).toBe(0o600);

    const raw = readFileSync(file("serve-config.json"), "utf8");
    const credential = readFileSync(file("desktop-credential"), "utf8").trim();
    expect(raw.includes(credential)).toBe(false);
    // Only these changes to what setup.mjs wrote: the desktop integration has no service account
    // and binds a tenant no Casdoor organization maps to (D15).
    expect(JSON.parse(raw)).toEqual({
      ...before,
      integrations: [
        ...before.integrations,
        {
          id: "desktop-legacy",
          credentialSha256: createHash("sha256").update(credential).digest("hex"),
          tenantIds: ["demo-legacy"],
          tools: ["demo_read", "demo_write"],
          issuers: ["demo-issuer"],
        },
      ],
      approvalBaseUrl: "http://127.0.0.1:18080/approvals",
      web: { origin: "http://127.0.0.1:18080", csrfKeyFile: "web-csrf-key" },
      oauth: JSON.parse(readFileSync(file("oauth-config.json"), "utf8")),
    });
    for (const role of ["requester", "reviewer"])
      expect(JSON.parse(readFileSync(file(`desktop-${role}-claims.json`), "utf8")), role).toEqual({
        iss: "demo-issuer",
        aud: "mortise-demo",
        sub: `synthetic-desktop-${role}`,
        client_id: "desktop-legacy",
        "urn:mortise:tenant": "demo-legacy",
        "urn:mortise:role": role,
      });

    // The service starts on it: 03's web, oauth.web and the D15 check all pass the startup checks.
    const config = loadRequestConfig(raw, {
      registeredTools: ["demo_read", "demo_write"],
      systems: ["demo"],
      baseDirectory: directory,
    });
    expect(config.web?.csrfKey.length).toBe(32);
    expect(config.web?.csrfKey.equals(readFileSync(file("web-csrf-key")))).toBe(true);
    // The web origin is the published service, and its callback is the one mortise-web-* registers.
    expect(new URL(config.oauth!.resource).origin).toBe(config.web?.origin);
    for (const app of init.applications.filter((a) => a.name.startsWith("mortise-web-")))
      expect(app.redirectUris, app.name).toEqual([`${config.web?.origin}/login/oidc/callback`]);
    // The browser goes to Casdoor's published origin; the service exchanges the code inside compose.
    expect(config.oauth?.web).toEqual({
      authorizationEndpoint: "http://127.0.0.1:18081/login/oauth/authorize",
      tokenEndpoint: "http://casdoor:8000/api/login/oauth/access_token",
    });
    const clients = JSON.parse(readFileSync(file("casdoor-clients.json"), "utf8"));
    const organizations = Object.entries(config.oauth!.organizations);
    expect(organizations.map(([org, o]) => [org, o.webClientId, o.tenantId])).toEqual([
      ["demo-org", clients["mortise-web-a"].clientId, "tenant-casdoor-a"],
      ["demo-org-b", clients["mortise-web-b"].clientId, "tenant-casdoor-b"],
    ]);

    // A second run overwrites nothing, so the desktop integration cannot be added twice.
    await expect(run(writeServeConfig, directory)).rejects.toThrow();
    expect(readFileSync(file("serve-config.json"), "utf8") === raw).toBe(true);
  } finally {
    await new Promise<void>((done) => fake.close(() => done()));
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);
