// spec 12：本机一条命令起 Casdoor（钉死版本、合成账号）和服务（带 oauth 配置块），留着给人用。
//   node packages/server/demo/oauth-demo.mjs              起，最后打印演示目录和地址
//   node packages/server/demo/oauth-demo.mjs down <演示目录>   删掉本轮的容器、卷、网络和演示目录
// 步骤和 verify.mjs 相同（生成、构建、装卷、装库、起服务），多了 casdoor.mjs 的 setup / up，
// 再由 writeServeConfig 改写 serve-config.json（oauth 配置块、03 的 web、桌面第一步的集成）。
// 中途失败或被 Ctrl-C、SIGTERM 打断就整个删掉；演示目录一建好就先把路径打到 stderr
// （被 SIGKILL 时照它手动 down）。输出不含任何生成的值。
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { demoCompose } from "./compose-command.mjs";

/** 审批网页的源，就是服务发布的地址；Casdoor 的 `mortise-web-*` 只登记了它的 `/login/oidc/callback`。 */
export const WEB_ORIGIN = "http://127.0.0.1:18080";
/** Claude Desktop 第一步（手动签的调用者令牌，docs/ops/desktop-clients.md）用的平台集成和租户。 */
export const DESKTOP_INTEGRATION = "desktop-legacy";
/** 不映射给任何 Casdoor 组织，所以和 oauth 块同在一份配置里也不违反 D15。 */
export const DESKTOP_TENANT = "demo-legacy";

function writeSecret(path, content) {
  writeFileSync(path, content, { flag: "wx", mode: 0o600 });
  chmodSync(path, 0o600);
}

/**
 * 把 setup.mjs 写的 serve-config.json 改成演示要的样子（新文件都是 0600、不覆盖已有的）：
 * - 并进 casdoor.mjs up 写的 oauth 配置块，它的 `web.tokenEndpoint` 在 compose 里经 http://casdoor:8000 换令牌；
 * - 开 03 的 web（spec 12 §对 03 的增补 要它和 oauth.web 都在）：CSRF 密钥是新生成的 32 字节 web-csrf-key，
 *   审批链接按 03 改成 `<origin>/approvals`；
 * - 加 desktop-legacy 集成：不配服务账号，只绑 demo-legacy，签发方沿用 setup.mjs 的那一个；平台凭证只写进
 *   desktop-credential，配置里是摘要；另写两份合成声明，给 mint-token 签桌面第一步的员工和主管令牌。
 */
export function writeServeConfig(directory) {
  const file = join(directory, "serve-config.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  const oauth = JSON.parse(readFileSync(join(directory, "oauth-config.json"), "utf8"));
  const [{ issuer, audience }] = config.issuers;
  writeSecret(join(directory, "web-csrf-key"), randomBytes(32));
  const credential = randomBytes(32).toString("base64url");
  writeSecret(join(directory, "desktop-credential"), `${credential}\n`);
  for (const role of ["requester", "reviewer"])
    writeSecret(
      join(directory, `desktop-${role}-claims.json`),
      JSON.stringify({
        iss: issuer,
        aud: audience,
        sub: `synthetic-desktop-${role}`,
        client_id: DESKTOP_INTEGRATION,
        "urn:mortise:tenant": DESKTOP_TENANT,
        "urn:mortise:role": role,
      }),
    );
  const desktop = {
    id: DESKTOP_INTEGRATION,
    credentialSha256: createHash("sha256").update(credential).digest("hex"),
    tenantIds: [DESKTOP_TENANT],
    tools: ["demo_read", "demo_write"],
    issuers: [issuer],
  };
  writeFileSync(
    file,
    JSON.stringify({
      ...config,
      integrations: [...config.integrations, desktop],
      approvalBaseUrl: `${WEB_ORIGIN}/approvals`,
      web: { origin: WEB_ORIGIN, csrfKeyFile: "web-csrf-key" },
      oauth,
    }),
    { mode: 0o600 },
  );
  chmodSync(file, 0o600);
}

const script = (name) => fileURLToPath(new URL(name, import.meta.url));
const timeout = 900_000;
const invoked = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);

// spawnSync 期间信号处理跑不了；每步之后让出一次事件循环，收到过信号就当失败、去清理。
let interrupted;
if (invoked)
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (interrupted ??= signal));
async function checkpoint() {
  await new Promise((resolve) => setImmediate(resolve));
  if (interrupted) throw new Error(`interrupted by ${interrupted}`);
}

function tool(name, ...args) {
  const result = spawnSync(process.execPath, [script(name), ...args], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0 || result.error) throw new Error(`${name} failed`);
  return result.stdout;
}
function compose(directory, ...args) {
  const command = demoCompose(directory, args);
  const result = spawnSync("docker", command.args, {
    env: command.env,
    stdio: "ignore",
    timeout,
  });
  if (result.status !== 0 || result.error) throw new Error(`docker compose ${args[0]} failed`);
}

if (invoked && process.argv[2] === "down") {
  const result = spawnSync(
    process.execPath,
    [script("casdoor.mjs"), "down", process.argv[3] ?? ""],
    {
      stdio: "inherit",
    },
  );
  process.exitCode = result.status ?? 1;
} else if (invoked) {
  let stage = "setup";
  let directory;
  try {
    const match = /^Demo files: (.+)\n$/.exec(tool("setup.mjs"));
    if (!match) throw new Error("demo setup failed");
    directory = realpathSync(resolve(match[1]));
    process.stderr.write(
      `Demo files (removed again if this run fails or is interrupted): ${directory}\n`,
    );
    await checkpoint();
    tool("casdoor.mjs", "setup", directory);
    await checkpoint();
    stage = "build";
    compose(directory, "config", "--quiet");
    compose(directory, "build", "serve");
    await checkpoint();
    stage = "Casdoor";
    tool("casdoor.mjs", "up", directory);
    await checkpoint();
    stage = "serve config";
    writeServeConfig(directory);
    stage = "install";
    tool("stage-volumes.mjs", directory);
    compose(directory, "up", "-d", "--wait", "--wait-timeout", "90", "db");
    await checkpoint();
    compose(directory, "run", "--rm", "bootstrap");
    await checkpoint();
    compose(directory, "up", "-d", "--wait", "--wait-timeout", "90", "tsa", "serve", "worker");
    await checkpoint();
    process.stdout.write(
      [
        `Demo files: ${directory}`,
        "Casdoor: http://127.0.0.1:18081 (global admin built-in/admin, password in casdoor-admin-password)",
        "Synthetic users and their passwords: casdoor-users.json; client ids: casdoor-clients.json",
        "MCP resource: http://127.0.0.1:18080/mcp",
        `Approval web: ${WEB_ORIGIN}/login (company login for demo-org and demo-org-b)`,
        `Desktop step 1: integration ${DESKTOP_INTEGRATION}, credential in desktop-credential (docs/ops/desktop-clients.md)`,
        `Stop and remove everything: node packages/server/demo/oauth-demo.mjs down ${directory}`,
        "",
      ].join("\n"),
    );
  } catch {
    process.stderr.write(`OAuth demo ${interrupted ? "interrupted" : "failed"} at ${stage}.\n`);
    if (directory)
      spawnSync(process.execPath, [script("casdoor.mjs"), "down", directory], { stdio: "inherit" });
    process.exitCode = { SIGINT: 130, SIGTERM: 143 }[interrupted] ?? 1;
  }
}
