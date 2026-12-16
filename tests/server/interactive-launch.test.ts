// Fake Docker reports an empty project, interrupts a build, and optionally fails down.
// Neither the host Docker daemon nor a real volume is touched. The browser suite covers both.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
