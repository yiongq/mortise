// spec 12：本机一条命令起 Casdoor（钉死版本、合成账号）和服务（带 oauth 配置块），留着给人用。
//   node packages/server/demo/oauth-demo.mjs              起，最后打印演示目录和地址
//   pnpm demo:web                                        起交互演示，等待使用者审批
//   node packages/server/demo/oauth-demo.mjs down <演示目录>   删掉本轮的容器、卷、网络和演示目录
// 步骤和 verify.mjs 相同（生成、构建、装卷、装库、起服务），多了 casdoor.mjs 的 setup / up，
// 再由 writeServeConfig 改写 serve-config.json（oauth 配置块、03 的 web、桌面第一步的集成）。
// 中途失败或被 Ctrl-C、SIGTERM 打断就整个删掉；演示目录一建好就先把路径打到 stderr
// （被 SIGKILL 时照它手动 down）。输出不含任何生成的值。
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { demoCompose } from "./compose-command.mjs";
import {
  checkEmptyDemo,
  checkInteractiveWorker,
  configureReviewer,
  prepareInteractive,
} from "./interactive-launch.mjs";
import { setupDemo } from "./setup.mjs";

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

const interactive = process.argv[2] === "--interactive";
let interrupted;
let cancel;

if (invoked)
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      interrupted ??= signal;
      cancel?.();
    });

// 子步骤（含调用 docker 的脚本）独占进程组。先等本步退出再 down，防止清理期间继续建容器。
async function run(bin, args, env = process.env, capture = true) {
  if (interrupted) throw new Error("interrupted");
  const child = spawn(bin, args, {
    env,
    detached: true,
    stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"],
  });
  let output = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
  });
  let cancelled = false;
  cancel = () => {
    cancelled = true;
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // 子进程可能已退出；无论如何本步算失败。
      }
    }
  };
  const timer = setTimeout(cancel, timeout);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code !== 0 || cancelled || interrupted) throw new Error("demo step failed");
    return output;
  } finally {
    clearTimeout(timer);
    cancel = undefined;
  }
}

const tool = (name, ...args) => run(process.execPath, [script(name), ...args], process.env, false);
const down = (directory) =>
  spawnSync(process.execPath, [script("casdoor.mjs"), "down", directory], {
    timeout,
    stdio: "inherit",
  });
const stopCommand = (directory) => {
  const argument = /^[A-Za-z0-9_./-]+$/.test(directory)
    ? directory
    : "'" + directory.replaceAll("'", "'\\''") + "'";
  return `Stop and remove everything: node packages/server/demo/oauth-demo.mjs down ${argument}`;
};

if (invoked && process.argv[2] === "down") {
  process.exitCode = down(process.argv[3] ?? "").status ?? 1;
} else if (invoked) {
  let stage = "setup";
  let directory;
  let mayRemoveProject = !interactive;
  const progress = (message) => {
    if (interactive) process.stdout.write(message + "\n");
  };
  try {
    directory = setupDemo();
    const compose = (...args) => {
      const command = demoCompose(directory, args);
      return run("docker", command.args, command.env, args[0] === "exec");
    };
    process.stderr.write(
      `Demo files (removed again if this run fails or is interrupted): ${directory}\n`,
    );
    if (interactive) {
      stage = "Docker project and ports 18080/18081";
      await prepareInteractive(directory, run);
      mayRemoveProject = true;
      process.stderr.write(stopCommand(directory) + "\n");
    }
    stage = "Casdoor setup";
    await tool("casdoor.mjs", "setup", directory);
    stage = "build";
    progress("[1/4] Building the demo image. The first build may take a few minutes.");
    await compose("config", "--quiet");
    await compose("build", "serve");
    stage = "Casdoor";
    progress("[2/4] Starting Casdoor with synthetic accounts.");
    await tool("casdoor.mjs", "up", directory);
    stage = "serve config";
    writeServeConfig(directory);
    if (interactive) {
      await configureReviewer(directory, compose);
      checkInteractiveWorker(directory);
    }
    stage = "install";
    progress("[3/4] Preparing PostgreSQL and the local timestamp service.");
    await tool("stage-volumes.mjs", directory);
    await compose("up", "-d", "--wait", "--wait-timeout", "90", "db");
    await compose("run", "--rm", "bootstrap");
    if (interactive) await checkEmptyDemo(compose);
    stage = "serve";
    progress("[4/4] Starting Mortise and submitting two synthetic repair requests.");
    await compose("up", "-d", "--wait", "--wait-timeout", "90", "tsa", "serve", "worker");
    await new Promise((resolve) => setImmediate(resolve));
    if (interrupted) throw new Error("interrupted");
    const instructions = interactive
      ? [
          `Open ${WEB_ORIGIN}/approvals`,
          "Choose demo-org for company login. Username: mgr-a",
          `Password file: ${join(directory, "reviewer-password")}`,
        ]
      : [
          "Casdoor: http://127.0.0.1:18081 (global admin built-in/admin, password in casdoor-admin-password)",
          "Synthetic users and their passwords: casdoor-users.json; client ids: casdoor-clients.json",
          "MCP resource: http://127.0.0.1:18080/mcp",
          `Approval web: ${WEB_ORIGIN}/login (company login for demo-org and demo-org-b)`,
          `Desktop step 1: integration ${DESKTOP_INTEGRATION}, credential in desktop-credential (docs/ops/desktop-clients.md)`,
        ];
    process.stdout.write(
      [`Demo files: ${directory}`, ...instructions, stopCommand(directory), ""].join("\n"),
    );
  } catch {
    const name = interactive ? "Interactive demo" : "OAuth demo";
    process.stderr.write(`${name} ${interrupted ? "interrupted" : "failed"} at ${stage}.\n`);
    if (directory) {
      try {
        if (!mayRemoveProject) rmSync(directory, { recursive: true, force: true });
        else if (down(directory).status !== 0)
          process.stderr.write(`${name} cleanup failed.\n${stopCommand(directory)}\n`);
      } catch {
        process.stderr.write(`${name} cleanup failed removing local files in ${directory}.\n`);
      }
    }
    process.exitCode = { SIGINT: 130, SIGTERM: 143 }[interrupted] ?? 1;
  }
}
