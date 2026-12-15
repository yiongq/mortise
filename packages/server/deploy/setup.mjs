// deploy-tunnel「本机配置目录和 setup」：在仓库外的本机配置目录里装出上线要的全部文件。
//   pnpm deploy:setup --service-host <服务域名> --login-host <登录域名> [--local-login]
//   pnpm deploy:setup --casdoor-hardening   Casdoor 起来以后，给它的内置组织设 IP 白名单
// secrets/ 里的密钥只在没有时生成一次；其余文件每次由密钥、两个域名和 systems.json 重新拼出来。
// 登录专用飞书应用从环境变量 FEISHU_LOGIN_APP_ID、FEISHU_LOGIN_APP_SECRET 拿，每次跑都要，只写进 Casdoor 的初始化文件。
// 输出只有路径和下一步，不打印密钥，也不打印域名。
import { spawnSync } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  X509Certificate,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSystemsConfig } from "../src/systems.ts";
import { deployDirectory } from "./directory.mjs";

/** 本机端口：和演示 compose 的 18080、18081 错开，两套能同时起。 */
const SERVE_PORT = 18090;
const LOGIN_PORT = 18091;
const LOCAL_LOGIN = `http://127.0.0.1:${LOGIN_PORT}`;
/** Casdoor 里唯一的业务组织，也是它在 Mortise 里的租户；systems.json 的 tenantId 要写成它。 */
const ORGANIZATION = "company";
const CERTIFICATE = "cert-company";
const WHITELIST = "casdoor-admin-ip-whitelist";
const HOSTNAME =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** 登录专用飞书应用（feishu-login「上线用的 Casdoor 初始化模板」）：变量名也是模板里的占位名。 */
const LOGIN_APP = {
  FEISHU_LOGIN_APP_ID: /^cli_[0-9a-z]+$/,
  FEISHU_LOGIN_APP_SECRET: /^[A-Za-z0-9]{16,}$/,
};
const HEX_32_BYTES = /^[0-9a-f]{64}$/;
/** 登录用不到、放出去就出事的路径，放行正则一条都不许匹配（spec 验收 4）。 */
const FORBIDDEN_LOGIN_PATHS = [
  "/",
  "/login",
  "/login/built-in",
  "/api/signup",
  "/api/get-organizations",
  "/api/oauth/register",
  "/api/device-auth",
  "/api/login/oauth/introspect",
];
/** 跳过登录页那一跳要用的路径，放行正则必须都放行（feishu-login 第 4 节，deploy-tunnel 验收 4）。 */
const REQUIRED_LOGIN_PATHS = [
  "/login/oauth/authorize",
  "/api/get-app-login",
  "/ProviderHintRedirect.js",
];

/** 只有这类错误的文字会打印出来；别的错误可能带上文件内容，只打印类型。 */
class SetupError extends Error {}

const template = (name) => readFileSync(new URL(name, import.meta.url), "utf8");

function parseArgs(args) {
  const values = args[0] === "--" ? args.slice(1) : args;
  if (values.length === 1 && values[0] === "--casdoor-hardening") return { hardening: true };
  const options = { localLogin: false };
  const names = { "--service-host": "serviceHost", "--login-host": "loginHost" };
  for (let i = 0; i < values.length; i++) {
    if (values[i] === "--local-login" && !options.localLogin) {
      options.localLogin = true;
      continue;
    }
    const name = Object.hasOwn(names, values[i]) ? names[values[i]] : undefined;
    if (!name || options[name] !== undefined)
      throw new SetupError("unknown or repeated argument; see docs/ops/runbook.md");
    options[name] = values[++i] ?? "";
  }
  for (const [flag, name] of Object.entries(names))
    if (!HOSTNAME.test(options[name] ?? ""))
      throw new SetupError(`${flag} must be a lowercase domain name without scheme or port`);
  if (options.serviceHost === options.loginHost)
    throw new SetupError("--service-host and --login-host must differ");
  return options;
}

/** 目录还没建时从最近的已有上级看起：任何一级是 git 仓库就拒绝。 */
function assertOutsideRepository(dir) {
  let current = dir;
  while (!existsSync(current)) current = dirname(current);
  for (current = realpathSync(current); ; current = dirname(current)) {
    if (existsSync(join(current, ".git")))
      throw new SetupError("DEPLOY_DIR must be outside a git repository");
    if (dirname(current) === current) return;
  }
}

/** 先写临时文件再改名：中途断了不会留下半个文件，正在跑的容器也读不到半个。 */
function write(file, content) {
  const temporary = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
  renameSync(temporary, file);
}

/** 整个目录收紧：目录 0700，文件 0600，包括自己放进来的隧道凭证和改过的文件。 */
function tighten(dir) {
  chmodSync(dir, 0o700);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) tighten(path);
    else if (entry.isFile()) chmodSync(path, 0o600);
    else throw new SetupError(`${path} is neither a file nor a directory`);
  }
}

const hex = () => `${randomBytes(32).toString("hex")}\n`;
const isHex = (content) => HEX_32_BYTES.test(content.toString("utf8").trim());

/** 自签证书和它的私钥放一个文件：Casdoor 用它签令牌，服务用它的公钥验。 */
function signingCertificate() {
  const scratch = mkdtempSync(join(tmpdir(), "mortise-cert-"));
  try {
    const [key, certificate] = [join(scratch, "key"), join(scratch, "crt")];
    const made = spawnSync(
      process.env.OPENSSL_BIN || "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-sha256",
        "-days",
        "3650",
        "-subj",
        `/CN=${CERTIFICATE}/O=mortise`,
        "-keyout",
        key,
        "-out",
        certificate,
      ],
      { stdio: "ignore", timeout: 60_000 },
    );
    if (made.status !== 0) throw new SetupError("openssl could not create a certificate");
    return readFileSync(certificate, "utf8") + readFileSync(key, "utf8");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
function splitCertificate(content) {
  const pem = content.toString("utf8");
  const at = pem.search(/-----BEGIN (?:RSA )?PRIVATE KEY-----/);
  const [certificate, privateKey] = [pem.slice(0, at), pem.slice(at)];
  const x509 = new X509Certificate(certificate);
  if (!x509.checkPrivateKey(createPrivateKey(privateKey))) throw new Error();
  return { certificate, privateKey, x509 };
}

/** 每把密钥：怎么生成、已有的怎么认。已有的认不出来就停下，不覆盖。 */
const SECRETS = {
  "db-password": [hex, isHex],
  "db-owner-password": [hex, isHex],
  "db-app-password": [hex, isHex],
  "db-worker-password": [hex, isHex],
  "casdoor-db-password": [hex, isHex],
  "casdoor-admin-password": [hex, isHex],
  "casdoor-radius-secret": [hex, isHex],
  "casdoor-clients.json": [
    () =>
      JSON.stringify(
        Object.fromEntries(
          ["mortise-web", "mortise-mcp"].map((name) => [
            name,
            {
              clientId: randomBytes(10).toString("hex"),
              clientSecret: randomBytes(20).toString("hex"),
            },
          ]),
        ),
      ) + "\n",
    (content) =>
      ["mortise-web", "mortise-mcp"].every((name) => {
        const client = JSON.parse(content)[name];
        return /^[0-9a-f]{20}$/.test(client.clientId) && /^[0-9a-f]{40}$/.test(client.clientSecret);
      }),
  ],
  "casdoor-signing.pem": [signingCertificate, (content) => Boolean(splitCertificate(content))],
  "audit-private.pem": [
    () => generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
    (content) => createPrivateKey(content).asymmetricKeyType === "ed25519",
  ],
  "web-csrf-key": [() => randomBytes(32), (content) => content.length === 32],
};

function existingSecrets(dir) {
  const found = {};
  for (const [name, [, valid]] of Object.entries(SECRETS)) {
    const file = join(dir, "secrets", name);
    if (!existsSync(file)) continue;
    found[name] = readFileSync(file);
    let ok = false;
    try {
      ok = valid(found[name]);
    } catch {
      // 认不出来和认出来不对一样处理。
    }
    if (!ok) throw new SetupError(`${file} is damaged; restore it instead of regenerating it`);
  }
  return found;
}

/** systems.json 是自己写的：公司账号能用的工具是它登记的全部工具，Casdoor 角色名就是它的角色名。 */
function readSystems(dir) {
  const file = join(dir, "systems.json");
  const raw = existsSync(file) ? readFileSync(file) : Buffer.from('{ "systems": [] }\n');
  let systems;
  try {
    systems = loadSystemsConfig(raw);
  } catch (error) {
    throw new SetupError(`${file} is rejected:\n${error.message}`);
  }
  return {
    raw,
    tools: systems.flatMap(({ connector }) => connector.tools().map((tool) => tool.name)),
    roles: [...new Set(systems.flatMap(({ rbac }) => Object.keys(rbac.roles)))],
  };
}

/** 报错只说哪个变量，不带它的值。 */
function readLoginApp(env) {
  return Object.fromEntries(
    Object.entries(LOGIN_APP).map(([name, valid]) => {
      if (!valid.test(env[name] ?? ""))
        throw new SetupError(`${name} is missing or malformed; see docs/ops/runbook.md`);
      return [name, env[name]];
    }),
  );
}

/** 隧道编号就是凭证文件的名字；没有凭证时先不写隧道配置。 */
function tunnelId(dir) {
  const folder = join(dir, "cloudflared");
  const ids = (existsSync(folder) ? readdirSync(folder) : [])
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter((name) => UUID.test(name));
  if (ids.length > 1)
    throw new SetupError(`${folder} holds more than one tunnel credentials file; keep one`);
  return ids[0];
}

/**
 * 登录域名的放行正则。cloudflared 用 Go 的正则在路径里找，不自动锚定，所以要求整个包在 ^(?:…)$ 里；
 * 竖线跑到括号外、Go 不支持的前后瞻、放行了登录用不到的路径，都拒绝。
 * 这里用 JavaScript 试匹配，所以两边认得不一样的写法也拒绝：反斜杠加字母或数字（\pL、\A）、
 * 方括号里再出现左方括号（[[:alpha:]]）、紧跟开头的右方括号（[]a]、[^]a]）。
 */
export function assertLoginPath(path) {
  const refuse = () => {
    throw new SetupError("the login path rule in config.template.yml is not safe to publish");
  };
  if (!path.startsWith("^(?:") || !path.endsWith(")$") || /\(\?(?!:)/.test(path)) refuse();
  // 开头那个括号要到最后才关上。
  let depth = 0;
  let inClass = false;
  for (let i = 1; i < path.length - 1; i++) {
    if (path[i] === "\\") {
      if (/[A-Za-z0-9]/.test(path[++i])) refuse();
    } else if (inClass) {
      if (path[i] === "[") refuse();
      inClass = path[i] !== "]";
    } else if (path[i] === "[") {
      if (/^\[\^?\]/.test(path.slice(i))) refuse();
      inClass = true;
    } else if (path[i] === "(") depth++;
    else if (path[i] === ")" && --depth === 0 && i !== path.length - 2) refuse();
  }
  let pattern;
  try {
    pattern = new RegExp(path);
  } catch {
    refuse();
  }
  if (FORBIDDEN_LOGIN_PATHS.some((forbidden) => pattern.test(forbidden))) refuse();
  if (!REQUIRED_LOGIN_PATHS.every((required) => pattern.test(required))) refuse();
}

/** 登录域名那条只在路径定稿、而且不是 --local-login（登录只在本机试）时才写。 */
export function tunnelConfig(source, { serviceHost, loginHost, tunnelId: id, localLogin }) {
  const rule =
    /^ {2}- hostname: <登录域名>\n {4}path: (?:<[^>\n]*>|'([^'\n]+)')\n {4}service: \S+\n/m;
  const match = rule.exec(source);
  if (!match) throw new SetupError("config.template.yml has no login rule with a path");
  const path = match[1];
  if (path !== undefined) assertLoginPath(path);
  const text = path === undefined || localLogin ? source.replace(rule, "") : source;
  return text
    .replace(/^ *#.*\n/gm, "")
    .replaceAll("<隧道编号>", id)
    .replaceAll("<服务域名>", serviceHost)
    .replaceAll("<登录域名>", loginHost);
}

/** {{名字}} 是 setup 自己算出来的值，${名字} 是从环境变量拿的。 */
const PLACEHOLDER = /\{\{([A-Za-z]+(?::[a-z-]+)?)\}\}|\$\{([A-Z_]+)\}/g;
function fill(text, values) {
  return text.replace(PLACEHOLDER, (_, made, given) => {
    const name = made ?? given;
    if (!Object.hasOwn(values, name)) throw new SetupError(`unknown template value ${name}`);
    return values[name];
  });
}
const envFile = (entries) =>
  Object.entries(entries)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
const jsonFile = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** 由密钥、域名和 systems.json 拼出来的全部文件；同样的输入每次一样。 */
function derivedFiles(dir, options, secrets, systems, loginApp) {
  const text = (name) => secrets[name].toString("utf8").trim();
  const clients = JSON.parse(secrets["casdoor-clients.json"]);
  const signing = splitCertificate(secrets["casdoor-signing.pem"]);
  const auditPublic = createPublicKey(secrets["audit-private.pem"]).export({
    type: "spki",
    format: "pem",
  });
  const auditKeyId = `audit-${createHash("sha256").update(auditPublic).digest("hex").slice(0, 12)}`;
  const origin = `https://${options.serviceHost}`;
  const login = options.localLogin ? LOCAL_LOGIN : `https://${options.loginHost}`;
  const url = (user, secret, host, name) =>
    `postgresql://${user}:${text(secret)}@${host}:5432/${name}`;
  const audit = {
    AUDIT_SIGNING_KEY_FILE: "/run/mortise/audit-private.pem",
    AUDIT_SIGNING_KEY_ID: auditKeyId,
  };
  const { n, e } = signing.x509.publicKey.export({ format: "jwk" });
  const values = {
    origin: login,
    serviceOrigin: origin,
    dbPassword: text("casdoor-db-password"),
    adminPassword: text("casdoor-admin-password"),
    radiusSecret: text("casdoor-radius-secret"),
    certificate: signing.certificate,
    privateKey: signing.privateKey,
    ...Object.fromEntries(
      Object.entries(clients).flatMap(([name, client]) => [
        [`clientId:${name}`, client.clientId],
        [`clientSecret:${name}`, client.clientSecret],
      ]),
    ),
    ...loginApp,
  };
  const initData = JSON.parse(template("casdoor/init-data.template.json"), (_, value) =>
    typeof value === "string" ? fill(value, values) : value,
  );
  return {
    hosts: `${options.serviceHost}\n${options.loginHost}\n`,
    "compose.env": envFile({ DEPLOY_DIR: dir, SERVE_PORT, LOGIN_PORT }),
    "systems.json": systems.raw,
    "audit-public.pem": auditPublic,
    "env/migrate.env": envFile({
      ADMIN_DATABASE_URL: url("postgres", "db-password", "db", "mortise"),
      OWNER_DATABASE_URL: url("mortise_owner", "db-owner-password", "db", "mortise"),
      OWNER_DB_PASSWORD: text("db-owner-password"),
      APP_DB_PASSWORD: text("db-app-password"),
      WORKER_DB_PASSWORD: text("db-worker-password"),
    }),
    "env/serve.env": envFile({
      SERVER_CONFIG_FILE: "/run/mortise/serve-config.json",
      SYSTEMS_CONFIG_FILE: "/run/mortise/systems.json",
      SERVER_HOST: "0.0.0.0",
      SERVER_PORT: "8000",
      SERVER_DEMO_ENABLED: "false",
      DATABASE_URL: url("mortise_app", "db-app-password", "db", "mortise"),
      ...audit,
    }),
    "env/worker.env": envFile({
      WORKER_CONFIG_FILE: "/run/mortise/worker-config.json",
      SYSTEMS_CONFIG_FILE: "/run/mortise/systems.json",
      WORKER_DATABASE_URL: url("mortise_worker", "db-worker-password", "db", "mortise"),
      WORKER_HEALTH_FILE: "/run/health/worker.json",
      ...audit,
    }),
    // 表强制行级隔离，业务角色备份会漏行或报错，所以用超级用户。
    "env/backup.env": envFile({
      BACKUP_DIR: "/backups",
      BACKUP_MORTISE_URL: url("postgres", "db-password", "db", "mortise"),
      BACKUP_CASDOOR_URL: url("casdoor", "casdoor-db-password", "casdoor-db", "casdoor"),
    }),
    "serve/serve-config.json": jsonFile({
      integrations: [],
      issuers: [],
      allowedHosts: [options.serviceHost, "127.0.0.1:8000"],
      allowedOrigins: [origin],
      approvalBaseUrl: `${origin}/approvals`,
      web: { origin, csrfKeyFile: "web-csrf-key" },
      oauth: {
        id: "casdoor-mcp",
        resource: `${origin}/mcp`,
        issuer: login,
        jwksFile: "oauth-jwks.json",
        requiredScope: "mortise.mcp",
        maxTokenLifetimeSeconds: 900,
        organizations: {
          [ORGANIZATION]: {
            tenantId: ORGANIZATION,
            // 格式要求非空；上线的 Casdoor 里没有这个客户端，技能接入等 mcp-consent 做好。
            clients: [clients["mortise-mcp"].clientId],
            webClientId: clients["mortise-web"].clientId,
            kids: [CERTIFICATE],
            roles: systems.roles.map((role) => ({ casdoor: role, role })),
          },
        },
        tools: systems.tools,
        web: {
          authorizationEndpoint: `${login}/login/oauth/authorize`,
          tokenEndpoint: "http://casdoor:8000/api/login/oauth/access_token",
          // 模板里飞书登录方式的名字；Casdoor 据此跳过登录页直接去飞书（feishu-login 第 4 节）。
          providerHint: "feishu",
        },
      },
    }),
    "serve/oauth-jwks.json": jsonFile({
      keys: [
        {
          kty: "RSA",
          kid: CERTIFICATE,
          alg: "RS256",
          use: "sig",
          n,
          e,
          x5c: [signing.x509.raw.toString("base64")],
        },
      ],
    }),
    "serve/web-csrf-key": secrets["web-csrf-key"],
    "serve/systems.json": systems.raw,
    "serve/audit-private.pem": secrets["audit-private.pem"],
    "worker/worker-config.json": jsonFile({
      authorities: [{ name: "digicert", url: "http://timestamp.digicert.com/" }],
      deliveryIntervalMs: 1000,
      // 盖章最多一小时一次（核心里定的）；连不上时一分钟重试一次，不猛打别人的公开服务。
      anchorIntervalMs: 60_000,
      demoEnabled: false,
    }),
    "worker/systems.json": systems.raw,
    "worker/audit-private.pem": secrets["audit-private.pem"],
    "casdoor/app.conf": fill(template("casdoor/app.conf.template"), values),
    "casdoor/init_data.json": jsonFile(initData),
  };
}

const FEISHU_ENV = `# 接飞书时自己填，serve 和 worker 都读；setup 不改这个文件。含义见 .env.example。
# FEISHU_APP_SECRET=
# FEISHU_APPROVAL_CALLBACK_TOKEN=
# FEISHU_APPROVAL_CALLBACK_KEY=
# FEISHU_APPROVAL_CONTEXT_KEY=
`;

function setup(dir, options) {
  // 先把能错的都查完、要写的都拼好，再动第一个文件。
  assertOutsideRepository(dir);
  const existing = existingSecrets(dir);
  const systems = readSystems(dir);
  const loginApp = readLoginApp(process.env);
  const id = tunnelId(dir);
  const made = Object.entries(SECRETS)
    .filter(([name]) => !Object.hasOwn(existing, name))
    .map(([name, [make]]) => [name, Buffer.from(make())]);
  const secrets = { ...existing, ...Object.fromEntries(made) };
  const files = derivedFiles(dir, options, secrets, systems, loginApp);
  const tunnel = tunnelConfig(template("cloudflared/config.template.yml"), {
    ...options,
    tunnelId: id ?? "",
  });

  for (const name of ["secrets", "env", "serve", "worker", "casdoor", "cloudflared", "backups"])
    mkdirSync(join(dir, name), { recursive: true, mode: 0o700 });
  tighten(dir);
  for (const [name, content] of made) write(join(dir, "secrets", name), content);
  for (const [name, content] of Object.entries(files)) write(join(dir, name), content);
  if (!existsSync(join(dir, "env/feishu.env"))) write(join(dir, "env/feishu.env"), FEISHU_ENV);
  const tunnelFile = join(dir, "cloudflared/config.yml");
  if (id) write(tunnelFile, tunnel);
  else rmSync(tunnelFile, { force: true });

  const notes = [`Deploy files: ${dir}`];
  if (!id)
    notes.push("No tunnel credentials in cloudflared/ yet: put <tunnel id>.json there and rerun.");
  else if (!tunnel.includes(options.loginHost))
    notes.push("The tunnel publishes the service host only; the login host is not published.");
  process.stdout.write(`${notes.join("\n")}\n`);
}

/** 内置组织是 Casdoor 自己建的，初始化文件改不到；经本机端口的管理接口取出来、改一个字段、整个放回去。 */
export async function hardenCasdoor({ dir, baseUrl = LOCAL_LOGIN }) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl))
    throw new SetupError("the admin password only goes to this machine");
  const file = join(dir, WHITELIST);
  // 值由探针 P3 实测；猜一个会把管理员关在外面，或者形同虚设。
  if (!existsSync(file))
    throw new SetupError(`${WHITELIST} is missing in ${dir}; see docs/ops/runbook.md`);
  const ipWhitelist = readFileSync(file, "utf8").trim();
  const [address, prefix, ...rest] = ipWhitelist.split("/");
  if (rest.length > 0 || { 4: "32", 6: "128" }[isIP(address)] !== prefix)
    throw new SetupError(`${WHITELIST} must hold one address, such as 192.0.2.1/32`);
  const password = readFileSync(join(dir, "secrets/casdoor-admin-password"), "utf8").trim();
  let cookie = "";
  const call = async (path, body) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { cookie, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const answer = await response.json();
    if (response.status !== 200 || answer.status !== "ok")
      throw new SetupError(`Casdoor refused ${path.split("?")[0]}`);
    cookie ||= response.headers
      .getSetCookie()
      .map((value) => value.split(";", 1)[0])
      .join("; ");
    return answer.data;
  };
  await call("/api/login", {
    type: "login",
    application: "app-built-in",
    organization: "built-in",
    username: "admin",
    password,
    signinMethod: "Password",
  });
  const id = "id=admin/built-in";
  const organization = await call(`/api/get-organization?${id}`);
  if (organization?.name !== "built-in")
    throw new SetupError("Casdoor has no built-in organization");
  await call(`/api/update-organization?${id}`, { ...organization, ipWhitelist });
  if ((await call(`/api/get-organization?${id}`)).ipWhitelist !== ipWhitelist)
    throw new SetupError("Casdoor did not keep the IP whitelist");
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const dir = deployDirectory();
    if (options.hardening) {
      await hardenCasdoor({ dir });
      process.stdout.write("The built-in organization only accepts sign-ins from the whitelist.\n");
    } else setup(dir, options);
  } catch (error) {
    const reason = error instanceof SetupError ? error.message : `unexpected ${error?.name}`;
    process.stderr.write(`deploy:setup failed: ${reason}\n`);
    process.exitCode = 1;
  }
}
