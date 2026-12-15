import { spawn, spawnSync } from "node:child_process";
import { createPublicKey, X509Certificate } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import { parse } from "yaml";
import { runSystemsCheck } from "../../packages/server/src/cli/systems-check.js";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { createHttpApp } from "../../packages/server/src/http.js";
import {
  loadAuditSigner,
  parseServeRuntimeConfig,
  parseWorkerRuntimeConfig,
} from "../../packages/server/src/runtime-config.js";
import { createTelemetry } from "../../packages/server/src/telemetry.js";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const script = join(repository, "packages/server/deploy/setup.mjs");
const readTemplate = () =>
  readFileSync(join(repository, "packages/server/deploy/cloudflared/config.template.yml"), "utf8");
const SERVICE = "app.example.com";
const LOGIN = "login.example.com";
const TUNNEL = "11111111-2222-4333-8444-555555555555";
/** 登录专用飞书应用的合成值；setup 从环境变量拿。 */
const LOGIN_APP = {
  FEISHU_LOGIN_APP_ID: "cli_synthetic0login",
  FEISHU_LOGIN_APP_SECRET: "syntheticFeishuLoginSecret000001",
};

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function emptyParent(): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "mortise-deploy-"));
  scratch.push(dir);
  return dir;
}
function run(dir: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", script, ...args], {
    cwd: repository,
    encoding: "utf8",
    env: { ...process.env, ...LOGIN_APP, DEPLOY_DIR: dir, ...extra },
  });
}
const hosts = (service = SERVICE, login = LOGIN) => [
  "--service-host",
  service,
  "--login-host",
  login,
];
function install(args = hosts()): string {
  const dir = join(emptyParent(), "deploy");
  const result = run(dir, args);
  expect(result.status, result.stderr).toBe(0);
  return dir;
}
function walk(dir: string): { path: string; mode: number; directory: boolean }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    const item = { path, mode: statSync(path).mode & 0o777, directory: entry.isDirectory() };
    return entry.isDirectory() ? [item, ...walk(path)] : [item];
  });
}
const json = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), "utf8"));
const secretsOf = (dir: string) =>
  Object.fromEntries(
    walk(join(dir, "secrets")).map(({ path }) => [path, readFileSync(path).toString("hex")]),
  );
function envFile(dir: string, name: string): Record<string, string> {
  return Object.fromEntries(
    readFileSync(join(dir, `env/${name}.env`), "utf8")
      .trim()
      .split("\n")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}
async function setupModule() {
  return (await import(pathToFileURL(script).href)) as {
    assertLoginPath(path: string): void;
    hardenCasdoor(options: { dir: string; baseUrl: string }): Promise<void>;
    tunnelConfig(
      source: string,
      options: { serviceHost: string; loginHost: string; tunnelId: string; localLogin: boolean },
    ): string;
  };
}

test("deploy-tunnel 验收 4: 隧道配置模板只转发两个主机名，最后兜底 404，协议是 http2", async () => {
  const config = parse(readTemplate()) as {
    tunnel: string;
    "credentials-file": string;
    protocol: string;
    ingress: { hostname?: string; path?: string; service: string }[];
  };
  expect(config.protocol).toBe("http2");
  expect(config.tunnel).toBe("<隧道编号>");
  expect(config["credentials-file"]).toBe("/etc/cloudflared/<隧道编号>.json");
  expect(config.ingress.map(({ hostname, service }) => [hostname, service])).toEqual([
    ["<服务域名>", "http://serve:8000"],
    ["<登录域名>", "http://casdoor:8000"],
    [undefined, "http_status:404"],
  ]);
  expect(config.ingress[0]!.path).toBeUndefined();
  // 路径等探针 P3：要么还是占位（setup 就不写登录域名这条），要么是过得了检查的正则。
  const path = config.ingress[1]!.path!;
  if (!path.startsWith("<")) (await setupModule()).assertLoginPath(path);
});

test("deploy-tunnel 验收 4: 登录域名的放行正则不锚定、放行了登录用不到的路径或漏了跳转要用的路径，setup 拒绝", async () => {
  const { assertLoginPath } = await setupModule();
  const required = "/login/oauth/authorize|/api/get-app-login|/ProviderHintRedirect\\.js";
  const good = `^(?:${required}|/api/login|/static/[A-Za-z0-9._/-]+)$`;
  expect(() => assertLoginPath(good)).not.toThrow();
  // 跳过登录页要的三条少一条都不行（feishu-login 第 4 节）。
  for (const path of required.split("|"))
    expect(() => assertLoginPath(good.replace(`${path}|`, "")), path).toThrow();
  // 每条都放行跳转要的三条路径，保证只因为注释里那个原因被拒。
  const refused = [
    required, // 不锚定
    `^(?:${required})`, // 尾巴不锚定
    `(?:${required})$`,
    `^${required}|/api/login$`, // 竖线在锚外面，两头都漏
    `^(?:${required}|/api/login)|(?:/callback)$`,
    `^(?:${required}|/static/)|(?:/callback)$`, // 同上，但没碰到下面任何一条禁止的路径
    `^(?:${required}|/api/(?!signup).*)$`, // Go 正则没有前瞻
    `^(?:${required}|/api/login$`, // 不是合法的正则
    "^(?:.*)$",
    // 复现：这几条 JavaScript 和 Go 认得不一样，按 Go 会放行 /、/login、/api/signup。
    `^(?:${required}|/[[:alpha:]]*)$`,
    `^(?:${required}|/api/[[:alpha:]]+)$`,
    `^(?:${required}|/\\pL+)$`,
    `^(?:${required}|/[]a-z]+)$`,
    `^(?:${required}|/[^]a]+)$`,
  ];
  for (const path of [
    "/",
    "/login",
    "/login/built-in",
    "/api/signup",
    "/api/get-organizations",
    "/api/oauth/register",
    "/api/device-auth",
    "/api/login/oauth/introspect",
  ])
    refused.push(`^(?:${required}|/callback|${path})$`);
  for (const path of refused) expect(() => assertLoginPath(path), path).toThrow();
});

test("deploy-tunnel 验收 4: 隧道配置平时带登录域名那条，--local-login 或路径还是占位时只有服务域名", async () => {
  const dir = join(emptyParent(), "deploy");
  mkdirSync(join(dir, "cloudflared"), { recursive: true });
  // 凭证是建隧道时 cloudflared 给的，setup 只认文件名里的隧道编号，不改内容。
  const credentials = join(dir, "cloudflared", `${TUNNEL}.json`);
  writeFileSync(credentials, "{}", { mode: 0o644 });
  const onlyService = {
    tunnel: TUNNEL,
    "credentials-file": `/etc/cloudflared/${TUNNEL}.json`,
    protocol: "http2",
    ingress: [{ hostname: SERVICE, service: "http://serve:8000" }, { service: "http_status:404" }],
  };
  const file = join(dir, "cloudflared/config.yml");
  // --local-login（Casdoor 开着密码登录）时不带登录域名。
  expect(run(dir, [...hosts(), "--local-login"]).status).toBe(0);
  expect(parse(readFileSync(file, "utf8"))).toEqual(onlyService);
  expect(readFileSync(credentials, "utf8")).toBe("{}");
  expect(statSync(credentials).mode & 0o777).toBe(0o600);
  // 模板里的路径已按 P3 定稿：平时带登录域名这条，路径照模板。
  const template = readTemplate();
  const path = /^ {4}path: '([^'\n]+)'$/m.exec(template)![1]!;
  expect(run(dir, hosts()).status).toBe(0);
  expect(parse(readFileSync(file, "utf8")).ingress).toEqual([
    { hostname: SERVICE, service: "http://serve:8000" },
    { hostname: LOGIN, path, service: "http://casdoor:8000" },
    { service: "http_status:404" },
  ]);

  // 路径换回占位（P3 之前的样子）时，setup 不写登录域名那条。
  const { tunnelConfig } = await setupModule();
  const options = { serviceHost: SERVICE, loginHost: LOGIN, tunnelId: TUNNEL };
  const placeholder = template.replace(
    /^ {4}path: .*$/m,
    () => "    path: <登录要用的路径的正则，等探针 P3>",
  );
  expect(placeholder).not.toBe(template);
  expect(parse(tunnelConfig(placeholder, { ...options, localLogin: false }))).toEqual(onlyService);
  const open = template.replace(/^ {4}path: .*$/m, () => "    path: '^(?:/login)$'");
  expect(() => tunnelConfig(open, { ...options, localLogin: false })).toThrow();
  // 模板里少了 path，cloudflared 会把整个登录域名放出去，所以也拒绝。
  const missing = template.replace(/^ +path: .*\n/m, "");
  expect(() => tunnelConfig(missing, { ...options, localLogin: false })).toThrow();
});

test("deploy-tunnel 验收 4: 没有隧道凭证时不留旧的隧道配置，有两份凭证时拒绝", () => {
  const dir = install();
  expect(existsSync(join(dir, "cloudflared/config.yml"))).toBe(false);
  const first = join(dir, "cloudflared", `${TUNNEL}.json`);
  writeFileSync(first, "{}");
  expect(run(dir, hosts()).status).toBe(0);
  expect(existsSync(join(dir, "cloudflared/config.yml"))).toBe(true);
  writeFileSync(join(dir, "cloudflared", `${TUNNEL.replace("1", "9")}.json`), "{}");
  expect(run(dir, hosts("new.example.com")).status).not.toBe(0);
  expect(readFileSync(join(dir, "hosts"), "utf8")).toContain(SERVICE);
  rmSync(first);
  rmSync(join(dir, "cloudflared", `${TUNNEL.replace("1", "9")}.json`));
  expect(run(dir, hosts()).status).toBe(0);
  expect(existsSync(join(dir, "cloudflared/config.yml"))).toBe(false);
});

test("deploy-tunnel 验收 5: setup 的文件都在仓库外，目录 0700、文件 0600，输出里没有密钥", () => {
  const dir = join(emptyParent(), "deploy");
  // 目录已经在、权限开得太大时也收紧。
  mkdirSync(join(dir, "cloudflared"), { recursive: true, mode: 0o755 });
  chmodSync(dir, 0o755);
  const result = run(dir, hosts());
  expect(result.status, result.stderr).toBe(0);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  const entries = walk(dir);
  expect(entries.length).toBeGreaterThan(20);
  for (const { path, mode, directory } of entries)
    expect(mode, path).toBe(directory ? 0o700 : 0o600);
  expect(readFileSync(join(dir, "hosts"), "utf8")).toBe(`${SERVICE}\n${LOGIN}\n`);
  for (const { path } of walk(join(dir, "secrets")))
    expect(result.stdout + result.stderr).not.toContain(readFileSync(path, "utf8").trim());
  // 每个进程只拿到自己要的密码：超级用户的只给 migrate 和 backup。
  const secret = (name: string) => readFileSync(join(dir, "secrets", name), "utf8").trim();
  const holders = (value: string) =>
    entries
      .filter(({ directory, path }) => !directory && !path.includes("/secrets/"))
      .filter(({ path }) => readFileSync(path, "utf8").includes(value))
      .map(({ path }) => path.slice(dir.length + 1))
      .sort();
  expect(holders(secret("db-password"))).toEqual(["env/backup.env", "env/migrate.env"]);
  expect(holders(secret("db-owner-password"))).toEqual(["env/migrate.env"]);
  expect(holders(secret("db-app-password"))).toEqual(["env/migrate.env", "env/serve.env"]);
  expect(holders(secret("db-worker-password"))).toEqual(["env/migrate.env", "env/worker.env"]);
  expect(holders(secret("casdoor-db-password"))).toEqual(["casdoor/app.conf", "env/backup.env"]);
  expect(holders(secret("casdoor-admin-password"))).toEqual(["casdoor/app.conf"]);
  // 库里的表强制行级隔离，只有超级用户备份得全。
  expect(readFileSync(join(dir, "env/backup.env"), "utf8")).toMatch(
    /^BACKUP_MORTISE_URL=postgresql:\/\/postgres:[0-9a-f]{64}@db:5432\/mortise$/m,
  );
});

test("deploy-tunnel 验收 5: 换域名重跑，密钥逐字节不变、自己改过的文件还在、带域名的配置换新", () => {
  const dir = install();
  const before = secretsOf(dir);
  expect(Object.keys(before).length).toBeGreaterThan(9);
  writeFileSync(join(dir, "env/feishu.env"), "FEISHU_APP_SECRET=synthetic\n");
  const again = run(dir, hosts("new-app.example.com", "new-login.example.com"));
  expect(again.status, again.stderr).toBe(0);
  expect(secretsOf(dir)).toEqual(before);
  expect(readFileSync(join(dir, "env/feishu.env"), "utf8")).toBe("FEISHU_APP_SECRET=synthetic\n");
  const stale = walk(dir)
    .filter(({ directory }) => !directory)
    .filter(({ path }) => {
      const text = readFileSync(path, "utf8");
      return /(?<!new-)(?:app|login)\.example\.com/.test(text);
    });
  expect(stale).toEqual([]);
  expect(json(dir, "serve/serve-config.json").web.origin).toBe("https://new-app.example.com");
  expect(readFileSync(join(dir, "casdoor/app.conf"), "utf8")).toContain(
    'origin = "https://new-login.example.com"',
  );
  expect(readFileSync(join(dir, "casdoor/init_data.json"), "utf8")).toContain(
    "https://new-app.example.com/login/oidc/callback",
  );
});

test("deploy-tunnel 验收 5: 两次空目录装机的 Casdoor 管理员密码不同，都是随机的，不是 123", () => {
  const passwords = [install(), install()].map((dir) => {
    const password = readFileSync(join(dir, "secrets/casdoor-admin-password"), "utf8").trim();
    expect(readFileSync(join(dir, "casdoor/app.conf"), "utf8")).toContain(
      `initAdminPassword = "${password}"`,
    );
    return password;
  });
  expect(passwords[0]).not.toBe(passwords[1]);
  for (const password of passwords) expect(password).toMatch(/^[0-9a-f]{64}$/);
});

// 每种输入独立计时，避免多次启动 Node 和 tsx 共用一个用例的超时。
const invalidSetupArgs: [string, string[], string][] = [
  ["缺服务域名", ["--login-host", LOGIN], "--service-host must be"],
  ["缺登录域名", ["--service-host", SERVICE], "--login-host must be"],
  ["没有参数", [], "--service-host must be"],
  ["未知参数", [...hosts(), "--unknown"], "unknown or repeated argument"],
  ["重复参数", [...hosts(), "--service-host", "other.example.com"], "unknown or repeated argument"],
  ["域名相同", hosts(SERVICE, SERVICE), "must differ"],
  ["占位符", hosts("<服务域名>", LOGIN), "--service-host must be"],
  ["带协议", hosts(`https://${SERVICE}`, LOGIN), "--service-host must be"],
  ["带端口", hosts(`${SERVICE}:8443`, LOGIN), "--service-host must be"],
  ["含换行", hosts(`${SERVICE}"\nprotocol: quic`, LOGIN), "--service-host must be"],
  ["本机名", hosts("localhost", LOGIN), "--service-host must be"],
  ["IP 地址", hosts("127.0.0.1", LOGIN), "--service-host must be"],
  ["大写字母", hosts("App.Example.com", LOGIN), "--service-host must be"],
];
test.each(invalidSetupArgs)(
  "deploy-tunnel 验收 5: 参数不对时退出码非 0，什么都不写（%s）",
  (_, args, reason) => {
    const parent = emptyParent();
    const result = run(join(parent, "deploy"), args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(reason);
    expect(readdirSync(parent)).toEqual([]);
  },
);

test("deploy-tunnel 验收 5: 拒绝在 git 仓库中写部署文件", () => {
  const parent = emptyParent();
  mkdirSync(join(parent, ".git"));
  const result = run(join(parent, "deploy"), hosts());
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("DEPLOY_DIR must be outside a git repository");
  expect(readdirSync(parent)).toEqual([".git"]);
});

/** 抄一份样例系统配置进去再跑 setup：工具和角色从这份文件来。 */
function withExampleSystems(dir: string): string[] {
  const example = join(repository, "skill-packs/manufacturing/examples/systems.json");
  writeFileSync(join(dir, "systems.json"), readFileSync(example));
  const result = run(dir, hosts());
  expect(result.status, result.stderr).toBe(0);
  return Object.keys(json(dir, "systems.json").systems[0].rbac.roles);
}

test("deploy-tunnel 验收 7: 生成的服务配置每一项都用传进来的域名，配置校验通过", async () => {
  const dir = install();
  const origin = `https://${SERVICE}`;
  const config = json(dir, "serve/serve-config.json");
  expect(config.allowedHosts).toEqual([SERVICE, "127.0.0.1:8000"]);
  expect(config.allowedOrigins).toEqual([origin]);
  expect(config.approvalBaseUrl).toBe(`${origin}/approvals`);
  expect(config.web).toEqual({ origin, csrfKeyFile: "web-csrf-key" });
  expect(config.oauth.resource).toBe(`${origin}/mcp`);
  expect(config.oauth.issuer).toBe(`https://${LOGIN}`);
  expect(config.oauth.web).toEqual({
    authorizationEndpoint: `https://${LOGIN}/login/oauth/authorize`,
    tokenEndpoint: "http://casdoor:8000/api/login/oauth/access_token",
    providerHint: "feishu",
  });
  // feishu-login 验收 14：跳过登录页用的名字就是模板里网页客户端唯一的飞书登录方式。
  const casdoorInit = JSON.parse(
    readFileSync(
      join(repository, "packages/server/deploy/casdoor/init-data.template.json"),
      "utf8",
    ),
  );
  const web = casdoorInit.applications.find((app: { name: string }) => app.name === "mortise-web");
  expect(web.providers.map((item: { name: string }) => item.name)).toEqual(["feishu"]);
  expect(
    casdoorInit.providers.filter((item: { name: string }) => item.name === "feishu"),
  ).toMatchObject([{ type: "Lark", category: "OAuth" }]);
  // 空的系统配置能起来；换成样例以后，工具和角色都从它来。
  const check = async () => {
    const out: string[] = [];
    const io = { out: (text: string) => out.push(text), err: (text: string) => out.push(text) };
    expect(await runSystemsCheck([join(dir, "serve/systems.json")], io, {}), out.join("")).toBe(0);
  };
  await check();
  const roles = withExampleSystems(dir);
  await check();
  const full = json(dir, "serve/serve-config.json");
  expect(roles.length).toBeGreaterThan(1);
  expect(Object.values(full.oauth.organizations)).toMatchObject([
    { roles: roles.map((role) => ({ casdoor: role, role })) },
  ]);
  expect(full.oauth.tools.length).toBeGreaterThan(0);
  const loaded = loadRequestConfig(readFileSync(join(dir, "serve/serve-config.json")), {
    registeredTools: full.oauth.tools,
    systems: [],
    baseDirectory: join(dir, "serve"),
  });
  expect(loaded.web!.csrfKey).toHaveLength(32);
  // 公钥文件就是初始化文件里那张证书的公钥，证书归这个组织。
  const init = json(dir, "casdoor/init_data.json");
  const [org] = Object.entries(full.oauth.organizations) as [
    string,
    { kids: string[]; clients: string[]; webClientId: string },
  ][];
  expect(init.organizations).toMatchObject([{ name: org![0], dcrPolicy: "disabled" }]);
  expect(init.certs).toMatchObject([{ owner: org![0], name: org![1].kids[0] }]);
  expect(
    loaded.oauth!.jwks.keys[0]!.key.equals(
      createPublicKey(
        new X509Certificate(init.certs[0].certificate).publicKey.export({
          type: "spki",
          format: "pem",
        }),
      ),
    ),
  ).toBe(true);
  // Casdoor 里只有网页客户端；给 MCP 用的编号照旧写进服务配置（格式要求非空），Casdoor 不认它。
  expect(init.applications.map((app: { clientId: string }) => app.clientId)).toEqual([
    org![1].webClientId,
  ]);
  expect(org![1].clients).toHaveLength(1);
  expect(JSON.stringify(init)).not.toContain(org![1].clients[0]);
  expect(init.users).toEqual([]);
});

test("deploy-tunnel 验收 7: --local-login 时登录地址和 Casdoor 的 origin 用本机端口，其余不变", () => {
  const dir = install([...hosts(), "--local-login"]);
  const port = /^LOGIN_PORT=(\d+)$/m.exec(readFileSync(join(dir, "compose.env"), "utf8"))![1];
  const local = `http://127.0.0.1:${port}`;
  const config = json(dir, "serve/serve-config.json");
  expect(config.oauth.issuer).toBe(local);
  expect(config.oauth.web.authorizationEndpoint).toBe(`${local}/login/oauth/authorize`);
  expect(config.oauth.resource).toBe(`https://${SERVICE}/mcp`);
  expect(readFileSync(join(dir, "casdoor/app.conf"), "utf8")).toContain(`origin = "${local}"`);
  expect(() =>
    loadRequestConfig(JSON.stringify(config), {
      registeredTools: [],
      systems: [],
      baseDirectory: join(dir, "serve"),
    }),
  ).not.toThrow();
});

test("deploy-tunnel 验收 7: 带服务域名的审批页 POST 不被来源检查拦下，别的主机和来源照样拦", async () => {
  const dir = install();
  const env = envFile(dir, "serve");
  // 真起服务在 deploy-backup.pg.test.ts 的验收 9 里，用的也是这份生成的配置。
  expect(parseServeRuntimeConfig(env)).toMatchObject({ host: "0.0.0.0", port: 8000 });
  expect(env.SERVER_DEMO_ENABLED).toBe("false");
  expect(env.SERVER_CONFIG_FILE).toBe("/run/mortise/serve-config.json");
  expect(env.SYSTEMS_CONFIG_FILE).toBe("/run/mortise/systems.json");
  const config = loadRequestConfig(readFileSync(join(dir, "serve/serve-config.json")), {
    registeredTools: [],
    systems: [],
    baseDirectory: join(dir, "serve"),
  });
  const telemetry = createTelemetry();
  const app = createHttpApp({
    config,
    connectors: [],
    governance: {} as never,
    approvals: {} as never,
    telemetry,
    web: { sessions: {} as never, failedDeliveries: {} as never },
  });
  const id = "00000000-0000-4000-8000-000000000000";
  const post = (host: string, origin: string) =>
    app.request(`https://${host}/approvals/${id}/decision`, {
      method: "POST",
      headers: { host, origin, "content-type": "application/x-www-form-urlencoded" },
      body: "decision=approved&csrf=x",
    });
  try {
    // 没登录：过了主机和来源检查才会被送去登录。
    const passed = await post(SERVICE, `https://${SERVICE}`);
    expect(passed.status).toBe(303);
    expect(passed.headers.get("location")).toMatch(/^\/login/);
    expect((await post(SERVICE, "https://evil.example.com")).status).toBe(403);
    expect((await post("evil.example.com", `https://${SERVICE}`)).status).toBe(403);
  } finally {
    await telemetry.shutdown();
  }
});

test("deploy-tunnel 验收 5: 后台进程配置用公开的时间戳服务，审计钥匙两个进程是同一把", async () => {
  const dir = install();
  const worker = parseWorkerRuntimeConfig(readFileSync(join(dir, "worker/worker-config.json")));
  expect(worker.authorities).toEqual([{ name: "digicert", url: "http://timestamp.digicert.com/" }]);
  expect(worker.demoEnabled).toBe(false);
  // 时间戳服务连不上时一分钟试一次，不是每秒打一次别人的公开服务。
  expect(worker.anchorIntervalMs).toBeGreaterThanOrEqual(60_000);
  const id = (name: string) => envFile(dir, name).AUDIT_SIGNING_KEY_ID!;
  expect(id("serve")).toBe(id("worker"));
  for (const name of ["serve", "worker"]) {
    const signer = await loadAuditSigner({
      AUDIT_SIGNING_KEY_FILE: join(dir, name, "audit-private.pem"),
      AUDIT_SIGNING_KEY_ID: id(name),
    });
    expect(
      createPublicKey(signer.privateKey).equals(
        createPublicKey(readFileSync(join(dir, "audit-public.pem"))),
      ),
    ).toBe(true);
  }
});

test("deploy-tunnel 规矩: --casdoor-hardening 用管理员给内置组织设 IP 白名单，值来自本机配置，别的字段原样带回", async () => {
  const dir = install();
  const password = readFileSync(join(dir, "secrets/casdoor-admin-password"), "utf8").trim();
  const organization: Record<string, unknown> = {
    owner: "admin",
    name: "built-in",
    displayName: "Built-in Organization",
    masterPassword: "***",
    ipWhitelist: "",
  };
  const updates: unknown[] = [];
  let keep = true;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const url = new URL(req.url!, "http://casdoor");
      const reply = (data: unknown, headers = {}) => {
        res.writeHead(200, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(data));
      };
      if (url.pathname === "/api/login") {
        const form = JSON.parse(body);
        const ok =
          form.application === "app-built-in" &&
          form.organization === "built-in" &&
          form.username === "admin" &&
          form.password === password;
        return ok
          ? reply({ status: "ok" }, { "set-cookie": "casdoor_session_id=synthetic; Path=/" })
          : reply({ status: "error", msg: "wrong" });
      }
      if (req.headers.cookie !== "casdoor_session_id=synthetic")
        return reply({ status: "error", msg: "login" });
      if (url.searchParams.get("id") !== "admin/built-in") return reply({ status: "error" });
      if (url.pathname === "/api/get-organization")
        return reply({ status: "ok", data: organization });
      if (url.pathname === "/api/update-organization" && req.method === "POST") {
        updates.push(JSON.parse(body));
        if (keep) Object.assign(organization, JSON.parse(body));
        return reply({ status: "ok", data: "Affected" });
      }
      reply({ status: "error" });
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { hardenCasdoor } = await setupModule();
  try {
    // 值等探针 P3，没填就不设，也不猜一个。
    await expect(hardenCasdoor({ dir, baseUrl })).rejects.toThrow(/casdoor-admin-ip-whitelist/);
    writeFileSync(join(dir, "casdoor-admin-ip-whitelist"), "0.0.0.0/0\n");
    await expect(hardenCasdoor({ dir, baseUrl })).rejects.toThrow();
    expect(updates).toEqual([]);
    writeFileSync(join(dir, "casdoor-admin-ip-whitelist"), "192.0.2.1/32\n");
    await hardenCasdoor({ dir, baseUrl });
    expect(updates).toEqual([{ ...organization, ipWhitelist: "192.0.2.1/32" }]);
    expect((updates[0] as typeof organization).masterPassword).toBe("***");
    // Casdoor 说改好了、读回来却没变，也算失败。
    keep = false;
    organization.ipWhitelist = "";
    await expect(hardenCasdoor({ dir, baseUrl })).rejects.toThrow();
    // 管理员密码只发给本机。
    await expect(hardenCasdoor({ dir, baseUrl: "https://login.example.com" })).rejects.toThrow();
  } finally {
    server.close();
  }
  // 命令行走的是同一段：Casdoor 没起来时退出码非 0，不打印密码。
  const child = spawn(process.execPath, ["--import", "tsx", script, "--casdoor-hardening"], {
    cwd: repository,
    env: { ...process.env, DEPLOY_DIR: join(emptyParent(), "none") },
  });
  expect(await new Promise((done) => child.on("close", done))).not.toBe(0);
});

const readInitTemplate = () =>
  readFileSync(join(repository, "packages/server/deploy/casdoor/init-data.template.json"), "utf8");

test("feishu-login 验收 1: 上线模板的登录页只显示标志和飞书按钮，没有密码、注册、页脚和语言切换", () => {
  const init = json(install(), "casdoor/init_data.json");
  const [app] = init.applications;
  type Item = { name: string; visible: boolean; rule?: string };
  // 没列出来的项 Casdoor 不画；空数组会被它补成全套默认项，所以要明写。
  expect(
    app.signinItems.filter((item: Item) => item.visible).map((item: Item) => item.name),
  ).toEqual(["Logo", "Providers"]);
  expect(app.signinItems.find((item: Item) => item.name === "Providers").rule).toBe("big");
  expect(app.enablePassword).toBe(false);
  // 一个方式都不开，Casdoor 会自动加上人脸登录；只开飞书，它不停在登录页、直接跳走。
  // 所以开着「验证码」但不配任何发信方式，谁也用不了（待探针 P5 确认）。
  expect(app.signinMethods.map((method: Item) => method.name)).toEqual(["Verification code"]);
  expect(init.providers.map((provider: { category: string }) => provider.category)).toEqual([
    "OAuth",
  ]);
  // 配色锁成浅色，标志上的深色字才看得见。
  expect(app.signinItems).toContainEqual({ name: "Theme", visible: false, rule: "None" });
  // 只有一种语言时 Casdoor 强制用它、不显示切换；中文页面的按钮是「{名字}登录」。
  expect(init.organizations[0].languages).toEqual(["zh"]);
  expect(init.providers[0].displayName).toBe("用飞书");
  // 不为空才盖得掉 Casdoor 自带的页脚，里面不能有字。
  expect(app.footerHtml).not.toBe("");
  expect(app.footerHtml.replace(/<[^>]*>/g, "")).toBe("");
  expect(app.formCssMobile).toBe(app.formCss);
  // 标志就是标签页上那个 Mortise 图标，组织和应用用同一个。这几列 Casdoor 最多存 200 个字符，超了整个起不来；
  // 图标加字放不下，品牌字样由 formCss 画在图标右边。
  for (const owner of [init.organizations[0], app]) {
    expect(owner.logo).toBe(app.favicon);
    expect(owner.favicon).toBe(app.favicon);
  }
  expect(app.favicon.length).toBeLessThanOrEqual(200);
  expect(app.formCss).toContain('.login-logo-box::after { content: "mortise";');
  // 空数组会被 Casdoor 补成默认的可见注册项，所以要明写、全藏。
  expect(app.signupItems.length).toBeGreaterThan(0);
  expect(app.signupItems.filter((item: Item) => item.visible)).toEqual([]);
});

test("feishu-login 验收 9: 上线模板不开动态注册、设备码、密码登录，只许飞书注册，令牌只带 Owner、Roles", () => {
  const init = json(install(), "casdoor/init_data.json");
  expect(init.organizations).toHaveLength(1);
  expect(init.organizations[0].dcrPolicy).toBe("disabled");
  expect(init.applications).toHaveLength(1);
  const [app] = init.applications;
  expect(app).toMatchObject({
    name: "mortise-web",
    organization: init.organizations[0].name,
    enablePassword: false,
    enableSignUp: true,
    disableSelfSignup: true,
    enableGuestSignin: false,
    isShared: false,
    grantTypes: ["authorization_code", "refresh_token"],
    redirectUris: [`https://${SERVICE}/login/oidc/callback`],
    tokenFormat: "JWT-Custom",
    tokenFields: ["Owner", "Roles"],
    tokenAttributes: [],
  });
  expect(app.refreshExpireInHours).toBeGreaterThanOrEqual(720);
  // 登录方式里没有设备登录、密码：在验收 1 里逐个断言。
  expect(app.providers).toEqual([
    {
      owner: "admin",
      name: "feishu",
      canSignUp: true,
      canSignIn: true,
      canUnlink: false,
      // 不按邮箱、手机号把飞书登录并到已有账号上。
      bindingRule: [],
      rule: "None",
    },
  ]);
  expect(init.providers).toEqual([
    {
      owner: "admin",
      name: "feishu",
      displayName: "用飞书",
      category: "OAuth",
      type: "Lark",
      clientId: LOGIN_APP.FEISHU_LOGIN_APP_ID,
      clientSecret: LOGIN_APP.FEISHU_LOGIN_APP_SECRET,
    },
  ]);
  expect(init.users).toEqual([]);
  expect(init.roles).toEqual([]);
});

test("feishu-login 验收 10: 模板里飞书密钥只有占位；生成的文件里是真值、0600、只在这一个文件里，输出不带它", () => {
  expect(JSON.parse(readInitTemplate()).providers).toMatchObject([
    { clientId: "${FEISHU_LOGIN_APP_ID}", clientSecret: "${FEISHU_LOGIN_APP_SECRET}" },
  ]);
  const dir = join(emptyParent(), "deploy");
  const result = run(dir, hosts());
  expect(result.status, result.stderr).toBe(0);
  const secret = LOGIN_APP.FEISHU_LOGIN_APP_SECRET;
  expect(result.stdout + result.stderr).not.toContain(secret);
  const holders = walk(dir).filter(
    ({ path, directory }) => !directory && readFileSync(path, "utf8").includes(secret),
  );
  expect(holders).toEqual([
    { path: join(dir, "casdoor/init_data.json"), mode: 0o600, directory: false },
  ]);
  expect(json(dir, "casdoor/init_data.json").providers[0].clientSecret).toBe(secret);
});

// 每种输入独立计时，理由同上面的 invalidSetupArgs。
const invalidLoginApp: [string, string, string | undefined][] = [
  ["密钥没设", "FEISHU_LOGIN_APP_SECRET", undefined],
  ["密钥是空的", "FEISHU_LOGIN_APP_SECRET", ""],
  ["密钥带空格", "FEISHU_LOGIN_APP_SECRET", "has space"],
  ["密钥还是占位", "FEISHU_LOGIN_APP_SECRET", "${FEISHU_LOGIN_APP_SECRET}"],
  ["App ID 没设", "FEISHU_LOGIN_APP_ID", undefined],
  ["App ID 不像", "FEISHU_LOGIN_APP_ID", "not-an-app-id"],
  // 合法值后面多一截：正则少了尾部锚点时，只有这几条会放过去。
  ["密钥对、后面多一个换行", "FEISHU_LOGIN_APP_SECRET", `${LOGIN_APP.FEISHU_LOGIN_APP_SECRET}\n`],
  ["密钥对、后面多一个回车", "FEISHU_LOGIN_APP_SECRET", `${LOGIN_APP.FEISHU_LOGIN_APP_SECRET}\r`],
  [
    "密钥对、后面多一个非法字符",
    "FEISHU_LOGIN_APP_SECRET",
    `${LOGIN_APP.FEISHU_LOGIN_APP_SECRET}!`,
  ],
  ["App ID 对、后面多一个换行", "FEISHU_LOGIN_APP_ID", `${LOGIN_APP.FEISHU_LOGIN_APP_ID}\n`],
  ["App ID 对、后面多一个非法字符", "FEISHU_LOGIN_APP_ID", `${LOGIN_APP.FEISHU_LOGIN_APP_ID}!`],
];
test.each(invalidLoginApp)(
  "feishu-login 验收 10: 登录应用的变量没设或不像话时退出码非 0、不写文件，已装好的目录一个字节不变（%s）",
  (_, name, value) => {
    const refused = (dir: string, args: string[]) => {
      const result = run(dir, args, { [name]: value });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${name} is missing or malformed`);
      if (value) expect(result.stderr).not.toContain(value);
    };
    const parent = emptyParent();
    refused(join(parent, "deploy"), hosts());
    expect(readdirSync(parent)).toEqual([]);
    // 换域名重跑时也一样：先查完再动文件。
    const installed = install();
    const snapshot = () =>
      walk(installed).map(({ path, directory }) => [
        path,
        directory ? "" : readFileSync(path).toString("hex"),
      ]);
    const before = snapshot();
    refused(installed, hosts("new.example.com"));
    expect(snapshot()).toEqual(before);
  },
);
