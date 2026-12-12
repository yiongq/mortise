import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { demoCompose } from "./compose-command.mjs";

const run = promisify(execFile);
const directory = resolve(process.argv[2] ?? "");
const { project } = demoCompose(directory, []);
const compose = (...args) => {
  const command = demoCompose(directory, args);
  return run("docker", command.args, { timeout: 30_000, env: command.env });
};
const sql = (text) =>
  compose("exec", "-T", "db", "psql", "-U", "postgres", "-d", "mortise_demo", "-Atc", text);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await wait(50);
  }
  throw new Error("synthetic condition did not occur");
}

async function stop(service) {
  const name = `${project}-${service}-1`;
  const started = performance.now();
  await run("docker", ["stop", "--time=30", name], { timeout: 35_000 });
  const elapsed = Math.round(performance.now() - started);
  const result = await run("docker", ["inspect", name, "--format", "{{.State.ExitCode}}"]);
  if (elapsed > 20_000 || result.stdout.trim() !== "0") throw new Error("synthetic stop failed");
  return elapsed;
}

const platform = readFileSync(join(directory, "platform-credential"), "utf8").trim();
const requester = readFileSync(join(directory, "requester-token"), "utf8").trim();
const lockerCommand = demoCompose(directory, [
  "exec",
  "-T",
  "db",
  "psql",
  "-U",
  "postgres",
  "-d",
  "mortise_demo",
  "-c",
  "BEGIN; LOCK TABLE demo.records IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(12); COMMIT;",
]);
const locker = spawn("docker", lockerCommand.args, { stdio: "ignore", env: lockerCommand.env });
const lockerExited = new Promise((resolve) => {
  locker.once("close", resolve);
  locker.once("error", resolve);
});
let phase = "lock acquisition";
try {
  try {
    await until(async () => {
      const result = await sql(
        "SELECT count(*) FROM pg_locks l JOIN pg_class c ON c.oid=l.relation WHERE c.relname='records' AND l.mode='AccessExclusiveLock' AND l.granted",
      );
      return Number(result.stdout.trim()) > 0;
    });
    const request = fetch("http://127.0.0.1:18080/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${platform}`,
        "x-actor-token": requester,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 91,
        method: "tools/call",
        params: { name: "demo_read", arguments: { id: "synthetic-lock-target" } },
      }),
    })
      .then((response) => response.text())
      .catch(() => "closed");
    phase = "request lock wait";
    await until(async () => {
      const result = await sql(
        "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SELECT id, owner, value, secret FROM demo.records%' AND wait_event_type='Lock'",
      );
      return Number(result.stdout.trim()) > 0;
    }, 2500);
    phase = "in-flight stop";
    const inFlightMs = await stop("serve");
    await request;
    process.stdout.write(`Serve in-flight SIGTERM: ${inFlightMs} ms.\n`);
  } finally {
    await lockerExited;
  }

  phase = "serve restart";
  await compose("up", "-d", "--no-recreate", "serve");
  await until(async () => {
    try {
      return (await fetch("http://127.0.0.1:18080/health/ready")).status === 200;
    } catch {
      return false;
    }
  }, 10_000);
  phase = "worker idle stop";
  const workerIdleMs = await stop("worker");
  phase = "worker restart";
  await compose("up", "-d", "--no-recreate", "worker");
  phase = "serve idle stop";
  const serveIdleMs = await stop("serve");
  phase = "serve final restart";
  await compose("up", "-d", "--no-recreate", "serve");
  process.stdout.write(
    `Worker idle SIGTERM: ${workerIdleMs} ms; serve idle SIGTERM: ${serveIdleMs} ms.\n`,
  );
} catch {
  process.stderr.write(`Synthetic shutdown check failed at ${phase}.\n`);
  process.exitCode = 1;
}
