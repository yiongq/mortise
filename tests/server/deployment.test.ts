import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import YAML from "yaml";
import { expect, test } from "vitest";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const setup = join(repository, "packages/server/demo/setup.mjs");

test("02 验收 14、17: 演示凭证只写仓库外 0600 文件且 compose 隔离角色和网络", () => {
  const output = execFileSync(process.execPath, [setup], { encoding: "utf8" });
  const directory = output.match(/^Demo files: (.+)\n$/)?.[1];
  expect(directory).toBeTruthy();
  if (!directory) throw new Error("Expected demo directory");
  try {
    expect(directory.startsWith(`${repository}/`)).toBe(false);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    for (const name of readdirSync(directory)) {
      const file = join(directory, name);
      if (name === "tsa-public") {
        expect(statSync(file).mode & 0o777).toBe(0o700);
      } else {
        expect(statSync(file).mode & 0o777).toBe(0o600);
      }
    }
    const platform = readFileSync(join(directory, "platform-credential"), "utf8").trim();
    const actorPrivate = readFileSync(join(directory, "actor-private.pem"), "utf8");
    const auditPrivate = readFileSync(join(directory, "audit-private.pem"), "utf8");
    const serveConfig = JSON.parse(readFileSync(join(directory, "serve-config.json"), "utf8"));
    const serveEnv = readFileSync(join(directory, "serve.env"), "utf8");
    const workerEnv = readFileSync(join(directory, "worker.env"), "utf8");
    expect(output).not.toContain(platform);
    expect(output).not.toContain(actorPrivate);
    expect(output).not.toContain(auditPrivate);
    expect(JSON.stringify(serveConfig)).not.toContain(platform);
    expect(serveConfig.integrations[0].credentialSha256).toBe(
      createHash("sha256").update(platform).digest("hex"),
    );
    expect(serveEnv).not.toContain("WORKER_DATABASE_URL");
    expect(serveEnv).not.toContain(actorPrivate);
    expect(workerEnv).not.toMatch(/^DATABASE_URL=/m);

    const compose = YAML.parse(readFileSync(join(repository, "compose.demo.yaml"), "utf8"));
    expect(compose.networks.demo.internal).toBe(true);
    expect(compose.services.worker.networks).toEqual(["demo"]);
    expect(compose.services.db.networks).toEqual(["demo"]);
    expect(compose.services.tsa.networks).toEqual(["demo"]);
    expect(compose.services.serve.networks).toEqual(["demo", "ingress"]);
    expect(compose.services.serve.ports).toEqual(["127.0.0.1:18080:8000"]);
    expect(compose.services.worker.ports).toBeUndefined();
    expect(compose.services.serve.volumes).toEqual(["serve-secret:/run/demo:ro"]);
    expect(compose.services.worker.volumes).toContain("worker-secret:/run/demo:ro");
    expect(compose.services.serve.stop_grace_period).toBe("30s");
    expect(compose.services.worker.stop_grace_period).toBe("30s");

    const helper = pathToFileURL(join(repository, "packages/server/demo/compose-command.mjs")).href;
    const probe = `import { demoCompose } from ${JSON.stringify(helper)}; const c = demoCompose(process.argv[1], ["down", "-v"]); process.stdout.write(JSON.stringify(c));`;
    const invocation = JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", probe, directory], {
        encoding: "utf8",
        env: {
          ...process.env,
          COMPOSE_PROJECT_NAME: "other-project",
          DEMO_RUN_DIR: "/tmp/other-project",
          DEMO_BUILD_CONTEXT: "/tmp/other-project",
        },
      }),
    );
    const project = readFileSync(join(directory, "compose.env"), "utf8").match(
      /^COMPOSE_PROJECT_NAME=(mortisedemo[a-f0-9]{8})$/m,
    )?.[1];
    expect(invocation.args.slice(0, 4)).toEqual([
      "compose",
      "--project-name",
      project,
      "--env-file",
    ]);
    expect(invocation.env.COMPOSE_PROJECT_NAME).toBe(project);
    expect(invocation.env.DEMO_RUN_DIR).toBe(directory);
    expect(invocation.env.DEMO_BUILD_CONTEXT).toBe(repository);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("02 验收 14: 停机检查拒绝非零退出和超出总截止", () => {
  const directory = execFileSync(process.execPath, [setup], { encoding: "utf8" }).match(
    /^Demo files: (.+)\n$/,
  )?.[1];
  expect(directory).toBeTruthy();
  if (!directory) throw new Error("Expected demo directory");
  try {
    writeFileSync(join(directory, "requester-token"), "synthetic-token", { mode: 0o600 });
    const bin = join(directory, "fake-bin");
    mkdirSync(bin, { mode: 0o700 });
    const docker = join(bin, "docker");
    writeFileSync(
      docker,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "inspect") process.stdout.write((process.env.DEMO_FAKE_INSPECT_EXIT ?? "0") + "\\n");
else if (args[0] === "compose" && args.includes("psql")) process.stdout.write("1\\n");
`,
      { mode: 0o700 },
    );
    chmodSync(docker, 0o700);
    const preload = join(directory, "fake-fetch.mjs");
    writeFileSync(
      preload,
      `globalThis.fetch = async () => ({ status: 200, text: async () => "ok" });
if (process.env.DEMO_FAKE_CLOCK === "slow") {
  let time = 0;
  performance.now = () => (time += 21_000);
}
`,
      { mode: 0o600 },
    );
    const check = join(repository, "packages/server/demo/check-stop.mjs");
    const run = (overrides: Record<string, string>) =>
      spawnSync(process.execPath, ["--import", preload, check, directory], {
        cwd: repository,
        encoding: "utf8",
        timeout: 5_000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...overrides },
      });
    const accepted = run({});
    expect(accepted.error).toBeUndefined();
    expect(accepted.status, accepted.stderr).toBe(0);
    expect(accepted.stdout).toContain("Worker idle SIGTERM:");

    const nonzero = run({ DEMO_FAKE_INSPECT_EXIT: "7" });
    expect(nonzero.error).toBeUndefined();
    expect(nonzero.status).toBe(1);
    expect(nonzero.stderr).toContain("Synthetic shutdown check failed at in-flight stop.");

    const overtime = run({ DEMO_FAKE_CLOCK: "slow" });
    expect(overtime.error).toBeUndefined();
    expect(overtime.status).toBe(1);
    expect(overtime.stderr).toContain("Synthetic shutdown check failed at in-flight stop.");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("02 验收 14: 一键验收传播构建与清理失败", () => {
  const scratch = mkdtempSync(join(tmpdir(), "mortise-demo-fake-"));
  try {
    const docker = join(scratch, "docker");
    const openssl = join(scratch, "openssl");
    const record = join(scratch, "run-directory");
    writeFileSync(
      docker,
      `#!/usr/bin/env node
const { writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "compose" && args.includes("config")) {
  process.stderr.write("synthetic-build-detail");
  process.exit(1);
}
if (args[0] === "compose" && args.includes("down")) {
  writeFileSync(process.env.DEMO_FAKE_RUN_RECORD, process.env.DEMO_RUN_DIR);
  process.exit(process.env.DEMO_FAKE_DOWN_FAIL === "1" ? 1 : 0);
}
`,
      { mode: 0o700 },
    );
    writeFileSync(openssl, "#!/usr/bin/env node\nprocess.stdout.write('OpenSSL 3.0.0\\n');\n", {
      mode: 0o700,
    });
    chmodSync(docker, 0o700);
    chmodSync(openssl, 0o700);
    const verify = join(repository, "packages/server/demo/verify.mjs");
    const run = (downFail: boolean, publicEntry = false) =>
      spawnSync(publicEntry ? "pnpm" : process.execPath, publicEntry ? ["demo"] : [verify], {
        cwd: repository,
        encoding: "utf8",
        timeout: 10_000,
        env: {
          ...process.env,
          PATH: `${scratch}:${process.env.PATH}`,
          OPENSSL_BIN: openssl,
          DEMO_FAKE_RUN_RECORD: record,
          DEMO_FAKE_DOWN_FAIL: downFail ? "1" : "0",
        },
      });
    const buildFailure = run(false);
    expect(buildFailure.error).toBeUndefined();
    expect(buildFailure.status).toBe(1);
    expect(buildFailure.stderr).toContain("Synthetic demo verification failed at build.");
    expect(buildFailure.stdout).not.toContain("Building the demo image");
    expect(buildFailure.stdout).toContain(
      "Synthetic demo containers, volumes and local files removed.",
    );
    expect(existsSync(readFileSync(record, "utf8"))).toBe(false);

    const cleanupFailure = run(true);
    expect(cleanupFailure.error).toBeUndefined();
    expect(cleanupFailure.status).toBe(1);
    expect(cleanupFailure.stderr).toContain("Synthetic demo cleanup failed.");

    // 新用户入口也要传播失败，不能回显构建输出或提前宣告成功。
    rmSync(record);
    const demo = run(false, true);
    expect(demo.error).toBeUndefined();
    expect(demo.status).toBe(1);
    expect(demo.stdout).toContain("Building the demo image");
    expect(demo.stderr).toContain("Synthetic demo verification failed at build.");
    expect(demo.stderr).toContain("docker compose version");
    expect(demo.stdout + demo.stderr).not.toContain("synthetic-build-detail");
    expect(demo.stdout).not.toContain("replayed");
    expect(demo.stdout).toContain("Synthetic demo containers, volumes and local files removed.");
    expect(existsSync(readFileSync(record, "utf8"))).toBe(false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
