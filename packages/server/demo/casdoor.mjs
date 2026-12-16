// spec 12 §Casdoor 本机部署和配置：本机演示和 test:oauth 用的 Casdoor（compose.demo.yaml 的 casdoor、casdoor-db）。
//   node packages/server/demo/casdoor.mjs setup <演示目录>  按 casdoor/ 下的模板生成初始化文件
//   node packages/server/demo/casdoor.mjs up <演示目录>     装卷、起 Casdoor、下载并核对公钥、写服务的 oauth 配置块
//   node packages/server/demo/casdoor.mjs down <演示目录>   删掉本轮的容器、卷和网络，再删演示目录（删不干净就留着它）
// <演示目录> 是 setup.mjs 建的仓库外 0700 目录。证书私钥、应用 clientSecret、管理员和库的密码、
// 合成用户密码只写进这个目录里的 0600 文件；输出只有路径和阶段，不打印这些值。
import { spawnSync } from "node:child_process";
import { randomBytes, X509Certificate } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { demoCompose } from "./compose-command.mjs";
import { styleInteractiveLogin } from "./casdoor/interactive-login.mjs";

/** app.conf 里写死的 origin，也是令牌的 iss（E7）。 */
const CASDOOR = "http://127.0.0.1:18081";
/**
 * 装卷用的一次性容器：compose 里 Casdoor 的库本来就用它，不为装卷再拉别的镜像。初始化文件（证书私钥、
 * clientSecret、合成用户密码）经它的 stdin 进卷，所以和 casdoor-db 一样按 index digest 钉死。
 */
export const HELPER_IMAGE =
  "postgres:18.6@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42";
/** Casdoor 镜像以 uid 1000 运行（E17）。 */
const CASDOOR_OWNER = "1000:1000";
const PLACEHOLDER = /^\{\{([A-Za-z]+)(?::([^{}]+))?\}\}$/;
const NAME = /^[A-Za-z0-9_.-]+$/;
const TIMEOUT = 300_000;

/** 只有这类错误的文字会打印出来；别的错误（子进程、JSON 解析）可能带上文件内容，只打印类型。 */
class DemoError extends Error {}

const template = (name) => new URL(`./casdoor/${name}`, import.meta.url);

function makeDirectory(path) {
  mkdirSync(path, { mode: 0o700 });
  chmodSync(path, 0o700);
}
function writeSecret(path, content) {
  writeFileSync(path, content, { flag: "wx", mode: 0o600 });
  chmodSync(path, 0o600);
}
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new DemoError(`cannot read ${path}`);
  }
}

/** 换掉模板里的 `{{种类}}` 和 `{{种类:名字}}`；整串不是占位却含 `{{` 的值直接拒绝。 */
function fill(value, resolve) {
  if (typeof value === "string") {
    const match = PLACEHOLDER.exec(value);
    if (match) return resolve(match[1], match[2]);
    if (value.includes("{{")) throw new DemoError("template has a malformed placeholder");
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => fill(item, resolve));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, resolve)]));
  return value;
}

function openssl() {
  return process.env.OPENSSL_BIN || "openssl";
}

/** 自签 RS256 证书（Casdoor 从证书算 jwks 的 n、e 和 x5c）；私钥只经过 0700 目录里的临时文件。 */
function certificate(scratch, name) {
  if (!NAME.test(name)) throw new DemoError("invalid certificate name");
  const key = join(scratch, `${name}.key`);
  const crt = join(scratch, `${name}.crt`);
  const made = spawnSync(
    openssl(),
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-sha256",
      "-days",
      "365",
      "-subj",
      `/CN=${name}/O=mortise demo`,
      "-keyout",
      key,
      "-out",
      crt,
    ],
    { stdio: "ignore", timeout: TIMEOUT },
  );
  if (made.status !== 0 || made.error)
    throw new DemoError("openssl could not create a certificate");
  chmodSync(key, 0o600);
  return { certificate: readFileSync(crt, "utf8"), privateKey: readFileSync(key, "utf8") };
}

function setup(directory) {
  const { directory: dir, interactive } = demoCompose(directory, []);
  if ((statSync(dir).mode & 0o777) !== 0o700) throw new DemoError("demo directory must be 0700");
  if (existsSync(join(dir, "casdoor-conf"))) throw new DemoError("Casdoor files already exist");
  const values = new Map();
  const once = (key, make) => {
    if (!values.has(key)) values.set(key, make());
    return values.get(key);
  };
  const hex = (bytes) => () => randomBytes(bytes).toString("hex");
  const scratch = join(dir, "casdoor-cert-scratch");
  makeDirectory(scratch);
  let initData;
  let appConf;
  try {
    const resolve = (kind, name) => {
      if (["adminPassword", "dbPassword", "radiusSecret"].includes(kind) && name === undefined)
        return once(kind, hex(24));
      if (name === undefined || !NAME.test(name.replace("/", "_")))
        throw new DemoError(`template placeholder ${kind} needs a name`);
      if (kind === "clientId") return once(`${kind}:${name}`, hex(10));
      if (kind === "clientSecret") return once(`${kind}:${name}`, hex(20));
      if (kind === "password")
        return once(`${kind}:${name}`, () => randomBytes(18).toString("base64url"));
      if (kind === "certificate" || kind === "privateKey")
        return once(`cert:${name}`, () => certificate(scratch, name))[kind];
      throw new DemoError(`unknown template placeholder ${kind}`);
    };
    initData = fill(JSON.parse(readFileSync(template("init-data.template.json"), "utf8")), resolve);
    if (interactive) styleInteractiveLogin(initData);
    appConf = readFileSync(template("app.conf.template"), "utf8").replace(
      /\{\{([A-Za-z]+)\}\}/g,
      (_, kind) => resolve(kind),
    );
    if (appConf.includes("{{"))
      throw new DemoError("app.conf template has a malformed placeholder");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const conf = join(dir, "casdoor-conf");
  makeDirectory(conf);
  writeSecret(join(conf, "app.conf"), appConf);
  writeSecret(join(conf, "init_data.json"), JSON.stringify(initData, null, 1) + "\n");
  const dbSecret = join(dir, "casdoor-db-secret");
  makeDirectory(dbSecret);
  writeSecret(join(dbSecret, "casdoor-db-password"), values.get("dbPassword") + "\n");
  writeSecret(join(dir, "casdoor-admin-password"), values.get("adminPassword") + "\n");
  writeSecret(
    join(dir, "casdoor-users.json"),
    JSON.stringify(
      Object.fromEntries(
        initData.users.map((user) => [`${user.owner}/${user.name}`, user.password]),
      ),
    ),
  );
  writeSecret(
    join(dir, "casdoor-clients.json"),
    JSON.stringify(
      Object.fromEntries(
        initData.applications.map((app) => [
          app.name,
          { organization: app.organization, clientId: app.clientId, cert: app.cert },
        ]),
      ),
    ),
  );
  process.stdout.write(`Casdoor files: ${dir}\n`);
}

function compose(dir, args) {
  const command = demoCompose(dir, args);
  const result = spawnSync("docker", command.args, {
    env: command.env,
    stdio: "ignore",
    timeout: TIMEOUT,
  });
  if (result.status !== 0 || result.error) throw new DemoError(`docker compose ${args[0]} failed`);
}

/** 按文件白名单装进 named volume，属主和 0400 在卷里改（本机 Colima 下 bind mount 临时文件会变成目录）。 */
function stage(project, volume, source, names, owner) {
  if (!names.every((name) => NAME.test(name))) throw new DemoError("invalid staged file name");
  const packed = spawnSync("tar", ["-C", source, "-cf", "-", ...names], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (packed.status !== 0 || packed.error) throw new DemoError("Casdoor files could not be packed");
  const files = names.map((name) => `/out/${name}`).join(" ");
  const copied = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "-i",
      "-v",
      `${project}_${volume}:/out`,
      "--entrypoint",
      "sh",
      HELPER_IMAGE,
      "-c",
      `tar --no-same-owner -xf - -C /out && chown ${owner} ${files} && chmod 0400 ${files}`,
    ],
    { input: packed.stdout, stdio: ["pipe", "ignore", "ignore"], timeout: TIMEOUT },
  );
  if (copied.status !== 0 || copied.error) throw new DemoError(`could not stage ${volume}`);
}

async function getJson(url) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (response.status !== 200) throw new DemoError(`GET ${url} answered ${response.status}`);
  return response.json();
}

/**
 * 公钥文件（spec §Casdoor 本机部署和配置）：每个应用的 jwks 只许有一把钥匙、kid 等于它的证书名
 * （多了说明应用名写错、回落成了全部证书，E13），而且就是我们生成的那张证书，证书的 owner 是这个
 * 应用的组织（D19）；同组织两个应用共用一张证书，同一个 kid 只留一份；不许有 cert-built-in。写进文件
 * 的钥匙由本地证书重建。再按模板写服务的 oauth 配置块。
 * `base` 只给测试换成仿 Casdoor；签发方照样必须等于写死的 origin。
 */
export async function writeKeys(dir, base = CASDOOR) {
  const initData = readJson(join(dir, "casdoor-conf", "init_data.json"));
  const clients = readJson(join(dir, "casdoor-clients.json"));
  const discovery = await getJson(`${base}/.well-known/openid-configuration`);
  if (discovery.issuer !== CASDOOR) throw new DemoError("Casdoor issuer is not its pinned origin");
  const certs = new Map(initData.certs.map((cert) => [cert.name, cert]));
  const downloaded = new Map();
  const merged = new Map();
  const kids = new Map(initData.organizations.map((org) => [org.name, new Set()]));
  for (const app of initData.applications) {
    const jwks = await getJson(`${base}/.well-known/${encodeURIComponent(app.name)}/jwks`);
    if (!Array.isArray(jwks.keys) || jwks.keys.length !== 1)
      throw new DemoError(`jwks of ${app.name} must hold exactly one key`);
    const [key] = jwks.keys;
    // Only a certificate generated into the init data passes, so cert-built-in never does.
    if (key.kid !== app.cert || !certs.has(key.kid))
      throw new DemoError(`jwks of ${app.name} is not signed by its own certificate`);
    const x509 = new X509Certificate(certs.get(key.kid).certificate);
    const expected = x509.publicKey.export({ format: "jwk" });
    if (
      key.kty !== "RSA" ||
      key.alg !== "RS256" ||
      key.use !== "sig" ||
      key.n !== expected.n ||
      key.e !== expected.e ||
      !Array.isArray(key.x5c) ||
      key.x5c[0] !== x509.raw.toString("base64")
    )
      throw new DemoError(`jwks of ${app.name} is not the generated certificate`);
    if (downloaded.has(key.kid) && !isDeepStrictEqual(downloaded.get(key.kid), key))
      throw new DemoError(`two different keys are published as ${key.kid}`);
    downloaded.set(key.kid, key);
    // 写进文件的是用本地证书重建的钥匙；下载的只拿来核对，多出来的字段和 x5c 条目都不带过去。
    merged.set(key.kid, {
      kty: "RSA",
      kid: key.kid,
      alg: "RS256",
      use: "sig",
      n: expected.n,
      e: expected.e,
      x5c: [x509.raw.toString("base64")],
    });
    if (!kids.has(app.organization)) throw new DemoError(`unknown organization of ${app.name}`);
    // 证书要归用它的应用的组织（D19）：全局证书任何组织的应用都能选，进了这个组织的 kids，
    // 别的组织的管理员就签得出改写成这个组织的令牌。
    if (certs.get(key.kid).owner !== app.organization)
      throw new DemoError(
        `certificate ${key.kid} of ${app.name} is not owned by ${app.organization}`,
      );
    kids.get(app.organization).add(key.kid);
  }
  for (const [org, set] of kids)
    if (set.size !== 1) throw new DemoError(`organization ${org} must sign with one certificate`);
  writeSecret(join(dir, "oauth-jwks.json"), JSON.stringify({ keys: [...merged.values()] }) + "\n");
  const oauth = fill(readJson(template("oauth.template.json")), (kind, name) => {
    if (kind === "clientId" && Object.hasOwn(clients, name)) return clients[name].clientId;
    if (kind === "kid" && kids.has(name)) return [...kids.get(name)][0];
    throw new DemoError(`unknown oauth template placeholder ${kind}`);
  });
  writeSecret(join(dir, "oauth-config.json"), JSON.stringify(oauth, null, 2) + "\n");
}

/**
 * 有东西在 127.0.0.1 的这个端口上听就回 true（连得上、或者既没连上也没被拒）。`up` 先探 18081：
 * 否则核对公钥和 test:oauth 的用例会连到占着端口的那个程序，把合成用户和管理员的密码发给它。
 */
export function portInUse(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    socket.setTimeout(2000);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", (error) => resolve(error.code !== "ECONNREFUSED"));
  });
}

async function up(directory) {
  const { project, directory: dir } = demoCompose(directory, []);
  const origin = new URL(CASDOOR);
  if (await portInUse(Number(origin.port), origin.hostname))
    throw new DemoError(`${origin.host} is already in use; stop whatever listens there first`);
  for (const volume of ["casdoor-db", "casdoor-db-secret", "casdoor-conf"]) {
    const name = `${project}_${volume}`;
    if (spawnSync("docker", ["volume", "inspect", name], { stdio: "ignore" }).status === 0)
      throw new DemoError("Casdoor volumes already exist");
  }
  compose(dir, ["create", "casdoor-db", "casdoor"]);
  stage(
    project,
    "casdoor-db-secret",
    join(dir, "casdoor-db-secret"),
    ["casdoor-db-password"],
    "0:0",
  );
  stage(
    project,
    "casdoor-conf",
    join(dir, "casdoor-conf"),
    ["app.conf", "init_data.json"],
    CASDOOR_OWNER,
  );
  compose(dir, ["up", "-d", "--wait", "--wait-timeout", "180", "casdoor"]);
  await writeKeys(dir);
  process.stdout.write(`Casdoor ready at ${CASDOOR}; public keys and oauth block in ${dir}\n`);
}

function down(directory) {
  const command = demoCompose(directory, ["down", "-v", "--remove-orphans", "--timeout", "10"]);
  const { project, directory: dir } = command;
  let clean = true;
  const result = spawnSync("docker", command.args, {
    env: command.env,
    stdio: "ignore",
    timeout: TIMEOUT,
  });
  if (result.status !== 0 || result.error) clean = false;
  // 查不了也算不干净；不干净时留着演示目录（0700），好再跑一次 down。
  const list = (args) => {
    const listed = spawnSync("docker", args, { encoding: "utf8", timeout: TIMEOUT });
    if (listed.status !== 0 || listed.error) return undefined;
    return listed.stdout.split("\n").filter(Boolean);
  };
  const label = `label=com.docker.compose.project=${project}`;
  const mine = (names) => names?.filter((name) => name.startsWith(`${project}_`));
  const left = [
    list(["ps", "-a", "--format", "{{.Names}}", "--filter", label]),
    mine(list(["volume", "ls", "--format", "{{.Name}}"])),
    mine(list(["network", "ls", "--format", "{{.Name}}"])),
  ];
  if (left.some((names) => names === undefined || names.length > 0)) clean = false;
  // 仅交互演示在启动前核对过镜像标签未占用。保留其他标签及共用的基础镜像。
  if (clean && command.interactive) {
    const image = `mortise-demo:${project}`;
    const built = list(["image", "ls", "-q", image]);
    if (!built || (built.length && !list(["image", "rm", "--no-prune", image]))) clean = false;
  }
  if (!clean)
    throw new DemoError(
      `compose project ${project} may have left containers, volumes, networks or image; kept ${dir} for another down`,
    );
  rmSync(dir, { recursive: true, force: true });
  process.stdout.write(`Removed compose project ${project} and ${dir}\n`);
}

export function failureReason(error) {
  return error instanceof DemoError ? error.message : `unexpected ${error?.name ?? "error"}`;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const [command, directory] = process.argv.slice(2);
  try {
    if (command === "setup") setup(directory);
    else if (command === "up") await up(directory);
    else if (command === "down") down(directory);
    else throw new DemoError("usage: casdoor.mjs setup|up|down <demo directory>");
  } catch (error) {
    process.stderr.write(`Casdoor ${command ?? ""} failed: ${failureReason(error)}\n`);
    process.exitCode = 1;
  }
}
