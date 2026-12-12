import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { accessSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const serverDirectory = fileURLToPath(new URL("../../packages/server/", import.meta.url));

type Event = { kind: string; port?: number };
function childProgram(kind: "serve" | "worker"): string {
  const module = new URL(`../../packages/server/src/cli/${kind}.ts`, import.meta.url).href;
  if (kind === "worker")
    return `
    import { runWorker } from ${JSON.stringify(module)};
    import { Pool } from "pg";
    const keepAlive = setInterval(() => {}, 1000);
    const originalEnd = Pool.prototype.end;
    Pool.prototype.end = function (...args) {
      clearInterval(keepAlive);
      process.send({ kind: "pool_closed" });
      return originalEnd.apply(this, args);
    };
    await runWorker(process.env, async () => [], [], async () => ({
      status: () => ({}),
      stop: () => {
        process.send({ kind: "stop_called" });
        return new Promise((resolve) => setTimeout(resolve, 350));
      },
    }));
    process.send({ kind: "ready" });
  `;
  return `
    import { createServer } from "node:http";
    import { runServe } from ${JSON.stringify(module)};
    const server = createServer((_req, res) => {
      process.send({ kind: "started" });
      setTimeout(() => { res.writeHead(200, { connection: "close" }); res.end("ok"); }, 350);
    });
    let stops = 0;
    const stop = () => {
      process.send({ kind: "stop_called", count: ++stops });
      return new Promise((resolve) => server.close(() => { process.send({ kind: "drained" }); resolve(true); }));
    };
    server.listen(0, "127.0.0.1", async () => {
      await runServe({}, async () => ({ server, ready: async () => true, stop }));
      process.send({ kind: "ready", port: server.address().port });
    });
  `;
}

async function exercise(kind: "serve" | "worker") {
  let directory: string | undefined;
  let healthFile: string | undefined;
  let env = process.env;
  if (kind === "worker") {
    directory = mkdtempSync(join(tmpdir(), "mortise-worker-signal-"));
    healthFile = join(directory, "health.json");
    const keyFile = join(directory, "audit.pem");
    const configFile = join(directory, "worker.json");
    writeFileSync(healthFile, "synthetic-health-marker", { mode: 0o600 });
    writeFileSync(
      keyFile,
      generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
      { mode: 0o600 },
    );
    writeFileSync(
      configFile,
      JSON.stringify({ authorities: [{ name: "synthetic", url: "http://127.0.0.1:1/tsa" }] }),
    );
    env = {
      ...process.env,
      WORKER_CONFIG_FILE: configFile,
      WORKER_DATABASE_URL: "postgresql://127.0.0.1:1/synthetic",
      WORKER_HEALTH_FILE: healthFile,
      AUDIT_SIGNING_KEY_FILE: keyFile,
      AUDIT_SIGNING_KEY_ID: "synthetic-audit-key",
    };
  }
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", childProgram(kind)],
    { cwd: serverDirectory, stdio: ["ignore", "pipe", "pipe", "ipc"], env },
  );
  const events: Event[] = [];
  child.on("message", (message) => events.push(message as Event));
  const next = async (name: string, timeoutMs = 3000): Promise<Event> => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const found = events.find((event) => event.kind === name);
      if (found) return found;
      if (Date.now() >= end || child.exitCode !== null || child.signalCode !== null)
        throw new Error(`child ended before ${name}`);
      await delay(10);
    }
  };
  try {
    const ready = await next("ready");
    const request =
      kind === "serve"
        ? fetch(`http://127.0.0.1:${ready.port}/slow`)
            .then(async (response) => {
              await response.text();
              return response.status;
            })
            .catch(() => -1)
        : Promise.resolve(200);
    if (kind === "serve") await next("started");
    child.kill("SIGTERM");
    await next("stop_called");
    await delay(100);
    child.kill("SIGTERM");
    expect(await request).toBe(200);
    await next(kind === "serve" ? "drained" : "pool_closed");
    expect(events.filter((event) => event.kind === "stop_called")).toHaveLength(1);
    await new Promise<void>((resolve, reject) => {
      if (child.exitCode !== null)
        return child.exitCode === 0 ? resolve() : reject(new Error("child exit nonzero"));
      child.once("exit", (code, signal) =>
        code === 0 && signal === null ? resolve() : reject(new Error("child exit nonzero")),
      );
    });
    if (healthFile) expect(() => accessSync(healthFile)).toThrow();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
}

test("02 验收 14: serve 重复 SIGTERM 等在途响应和模拟资源收尾", async () => {
  await exercise("serve");
}, 10000);

test("02 验收 14: 真实 runWorker 入口重复 SIGTERM 只停一次并关闭池", async () => {
  await exercise("worker");
}, 10000);
