// Fake Docker reports an empty project, interrupts a build, and optionally fails down.
// Neither the host Docker daemon nor a real volume is touched. The browser suite covers both.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

test("interactive-demo 验收 11: 启动被打断时回收，清理失败保留可重试命令", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "interactive-launch-")));
  try {
    // The real port-conflict path is exercised by the browser suite. In this child only,
    // report both probes as refused so a running local demo cannot mask the signal test.
    const ports = join(scratch, "empty-ports.cjs");
    writeFileSync(
      ports,
      `const net = require("node:net");
net.connect = () => {
  const socket = new net.Socket();
  process.nextTick(() => socket.destroy(Object.assign(new Error(), {code:"ECONNREFUSED"})));
  return socket;
};
require("node:module").syncBuiltinESMExports();`,
    );
    writeFileSync(
      join(scratch, "docker"),
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0]==="compose" && args.includes("build")) {
 process.kill(process.ppid,process.env.INTERRUPT);
}
if(args[0]==="compose" && args.includes("down")) {
 require("node:fs").writeFileSync(process.env.TMPDIR+"/down-"+process.env.INTERRUPT,"");
 process.exit(process.env.FAIL_DOWN==="yes"?1:0);
}
`,
      { mode: 0o700 },
    );
    for (const [signal, fail] of [
      ["SIGINT", false],
      ["SIGTERM", true],
    ] as const) {
      const result = spawnSync(
        process.execPath,
        ["--require", ports, "packages/server/demo/oauth-demo.mjs", "--interactive"],
        {
          encoding: "utf8",
          timeout: 20000,
          env: {
            ...process.env,
            TMPDIR: scratch,
            PATH: scratch + ":" + process.env.PATH,
            INTERRUPT: signal,
            FAIL_DOWN: fail ? "yes" : "no",
          },
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(signal === "SIGINT" ? 130 : 143);
      expect(result.stderr).toContain("interrupted");
      const directory = /Demo files .*?: (.+)\n/.exec(result.stderr)?.[1];
      expect(directory?.startsWith(scratch + "/mortise-demo-")).toBe(true);
      expect(existsSync(join(scratch, "down-" + signal))).toBe(true);
      expect(existsSync(directory!)).toBe(fail);
      if (fail) {
        expect(result.stderr).toContain("cleanup failed");
        expect(result.stderr).toContain("node packages/server/demo/oauth-demo.mjs down");
        expect(result.stderr).toContain(directory!);
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 45000);

test("interactive-demo 验收 1: 启动输出给全入口、账号、密码文件和清理命令，不含密码", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "interactive-launch-")));
  try {
    // 端口都当空闲；登录服务的公钥接口按本轮生成的证书作答。真容器和真登录由浏览器测试跑。
    const preload = join(scratch, "stand-ins.cjs");
    writeFileSync(
      preload,
      `const net = require("node:net");
const { X509Certificate } = require("node:crypto");
const { readFileSync } = require("node:fs");
net.connect = () => {
  const socket = new net.Socket();
  process.nextTick(() => socket.destroy(Object.assign(new Error(), {code:"ECONNREFUSED"})));
  return socket;
};
require("node:module").syncBuiltinESMExports();
globalThis.fetch = async (url) => {
  const { origin, pathname } = new URL(url);
  if (pathname.endsWith("/openid-configuration")) return Response.json({ issuer: origin });
  const init = JSON.parse(readFileSync(process.argv[3] + "/casdoor-conf/init_data.json", "utf8"));
  const app = init.applications.find((a) => a.name === decodeURIComponent(pathname.split("/")[2]));
  const x509 = new X509Certificate(init.certs.find((c) => c.name === app.cert).certificate);
  const { n, e } = x509.publicKey.export({ format: "jwk" });
  const x5c = [x509.raw.toString("base64")];
  return Response.json({ keys: [{ kty:"RSA", alg:"RS256", use:"sig", kid: app.cert, n, e, x5c }] });
};`,
    );
    writeFileSync(
      join(scratch, "docker"),
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "volume" && args[1] === "inspect") process.exit(1);
if (args[0] === "run") require("node:fs").readFileSync(0);
if (args.includes("casdoor-db") && args.includes("psql"))
  console.log("00000000-0000-4000-8000-000000000001");
else if (args.includes("psql")) console.log("t");
`,
      { mode: 0o700 },
    );
    const result = spawnSync(
      process.execPath,
      ["packages/server/demo/oauth-demo.mjs", "--interactive"],
      {
        encoding: "utf8",
        timeout: 40000,
        env: {
          ...process.env,
          TMPDIR: scratch,
          PATH: scratch + ":" + process.env.PATH,
          NODE_OPTIONS: `--require ${preload}`,
        },
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const directory = /^Demo files: (.+)$/m.exec(result.stdout)?.[1] ?? "";
    expect(directory.startsWith(scratch + "/mortise-demo-")).toBe(true);
    const passwordFile = join(directory, "reviewer-password");
    for (const hint of [
      "Open http://127.0.0.1:18080/approvals",
      "demo-org",
      "Username: mgr-a",
      `Password file: ${passwordFile}`,
      `node packages/server/demo/oauth-demo.mjs down ${directory}`,
    ])
      expect(result.stdout).toContain(hint);
    expect(result.stdout).toMatch(/build.*Casdoor.*PostgreSQL.*Mortise/is);

    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(passwordFile).mode & 0o777).toBe(0o600);
    const users: Record<string, string> = JSON.parse(
      readFileSync(join(directory, "casdoor-users.json"), "utf8"),
    );
    const password = readFileSync(passwordFile, "utf8").trimEnd();
    // 只比真假，失败时不把密码打进测试输出。
    expect(password.length > 0 && password === users["demo-org/mgr-a"]).toBe(true);
    const admin = readFileSync(join(directory, "casdoor-admin-password"), "utf8").trim();
    const output = result.stdout + result.stderr;
    expect([...Object.values(users), admin].some((secret) => output.includes(secret))).toBe(false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 45000);
