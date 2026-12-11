import { type ChildProcess, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  createAdminPool,
  installForTest,
  type Pool,
  type PoolClient,
} from "../../packages/core/test/postgres.js";
import { serviceUserId } from "../../packages/server/src/identity.js";
import { identityFixture } from "./identity-fixture.js";

// serve and worker as real processes on their real pools (packages/server/src/db-pool.ts): the
// backend of a connection checked out mid-transaction is terminated. Without a listener on the
// checked-out client, pg's `error` event ends the process with exit code 1 and a stack trace.
const serverDirectory = fileURLToPath(new URL("../../packages/server/", import.meta.url));
let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let scratch: string;
let keyFile: string;
beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  await admin.query("DROP SCHEMA IF EXISTS demo CASCADE");
  await admin.query(
    readFileSync(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
  );
  scratch = mkdtempSync(join(tmpdir(), "mortise-connection-loss-"));
  keyFile = join(scratch, "audit.pem");
  writeFileSync(
    keyFile,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
    { mode: 0o600 },
  );
});
afterAll(async () => {
  if (admin) {
    await admin.query("DROP SCHEMA IF EXISTS demo CASCADE");
    await admin.end();
  }
  await installed?.cleanup();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

interface Child {
  process: ChildProcess;
  stdout(): string;
  stderr(): string;
  ready: Promise<void>;
}
function child(program: string, env: NodeJS.ProcessEnv): Child {
  const process_ = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", program],
    { cwd: serverDirectory, stdio: ["ignore", "pipe", "pipe", "ipc"], env },
  );
  let stdout = "";
  let stderr = "";
  process_.stdout!.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  process_.stderr!.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const ready = new Promise<void>((resolve, reject) => {
    process_.once("message", () => resolve());
    process_.once("exit", () => reject(new Error(`child exited before ready: ${stderr}`)));
  });
  return { process: process_, stdout: () => stdout, stderr: () => stderr, ready };
}
const alive = (c: Child) => c.process.exitCode === null && c.process.signalCode === null;
async function stop(c: Child | undefined) {
  if (!c || !alive(c)) return;
  const exited = new Promise((resolve) => c.process.once("exit", resolve));
  c.process.kill("SIGTERM");
  const timer = setTimeout(() => c.process.kill("SIGKILL"), 20_000);
  await exited;
  clearTimeout(timer);
}
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === "string") throw new Error("expected TCP address");
  return address.port;
}

/**
 * Holds `lockSql` in an open admin transaction until `run` ends, calls `start` once the lock is
 * held, finds the backend of `role` that waits on it and terminates that backend once.
 */
async function terminateWaiter(
  role: string,
  lockSql: string,
  run: () => Promise<void>,
  start: () => void = () => {},
) {
  const lockPool = createAdminPool();
  const holder: PoolClient = await lockPool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query(lockSql);
    start();
    let pid: number | undefined;
    for (let i = 0; i < 200 && pid === undefined; i++) {
      const { rows } = await admin.query<{ pid: number }>(
        `SELECT pid FROM pg_stat_activity
          WHERE usename = $1 AND wait_event_type = 'Lock' AND datname = current_database()`,
        [role],
      );
      pid = rows[0]?.pid;
      if (pid === undefined) await sleep(25);
    }
    expect(pid, `a ${role} backend waiting on the lock`).toBeTypeOf("number");
    await admin.query("SELECT pg_terminate_backend($1)", [pid]);
    await run();
  } finally {
    await holder.query("ROLLBACK").catch(() => {});
    holder.release();
    await lockPool.end();
  }
}

test("04 验收 5: serve 的调用在事务中途后端被终止时进程不退出，那次调用得到固定的执行失败，之后的调用成功（真 Postgres）", async () => {
  const port = await freePort();
  const fixture = identityFixture();
  try {
    fixture.raw.integrations[0].tools = ["demo_read"];
    fixture.raw.integrations[0].serviceAccount.role = "readOnly";
    const integration = fixture.raw.integrations[0];
    await admin.query(
      "INSERT INTO demo.records (tenant_id, id, owner, value, secret) VALUES ($1, 'r1', $2, 'v', 's')",
      [
        integration.serviceAccount.tenantId,
        serviceUserId(integration.id, integration.serviceAccount.userId),
      ],
    );
    const origin = `http://127.0.0.1:${port}`;
    const configFile = join(fixture.dir, "request.json");
    writeFileSync(
      configFile,
      JSON.stringify({
        ...fixture.raw,
        integrations: [fixture.raw.integrations[0]],
        allowedHosts: [`127.0.0.1:${port}`],
        allowedOrigins: [origin],
        approvalBaseUrl: `${origin}/approvals`,
      }),
    );
    const module = new URL("../../packages/server/src/cli/serve.ts", import.meta.url).href;
    let serve: Child | undefined;
    try {
      serve = child(
        `import { startServe } from ${JSON.stringify(module)};
         await startServe(process.env);
         process.send({ kind: "ready" });`,
        {
          ...process.env,
          SERVER_CONFIG_FILE: configFile,
          SERVER_PORT: String(port),
          SERVER_DEMO_ENABLED: "true",
          DATABASE_URL: installed.configs.mortise_app.connectionString,
          AUDIT_SIGNING_KEY_FILE: keyFile,
          AUDIT_SIGNING_KEY_ID: "synthetic-connection-loss",
        },
      );
      await serve.ready;
      const call = async () => {
        const response = await fetch(`${origin}/api/v1/tools/demo_read`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${fixture.credential}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ id: "r1" }),
        });
        return {
          status: response.status,
          body: (await response.json()) as Record<string, unknown>,
        };
      };
      const first = await call();
      expect(first, JSON.stringify(first)).toMatchObject({
        status: 200,
        body: { kind: "ok", data: { id: "r1" } },
      });
      // The call starts once the lock is held: its audit transaction then waits on the audit heads
      // with its connection checked out.
      let pending: ReturnType<typeof call> | undefined;
      await terminateWaiter(
        "mortise_app",
        "LOCK TABLE mortise.audit_heads IN EXCLUSIVE MODE",
        async () => {
          await sleep(200);
          expect(alive(serve!), serve!.stderr()).toBe(true);
        },
        () => void (pending = call()),
      );
      const lost = await pending!;
      expect(lost).toEqual({
        status: 500,
        body: { kind: "error", message: "工具执行失败", traceId: lost.body.traceId },
      });
      expect(lost.body.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(await call()).toMatchObject({ status: 200, body: { kind: "ok", data: { id: "r1" } } });
      // A connection lost while idle in the pool is reported on the pool itself.
      const { rows: idle } = await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE usename = 'mortise_app' AND state = 'idle' AND datname = current_database()`,
      );
      expect(idle.length).toBeGreaterThan(0);
      await sleep(200);
      expect(alive(serve), serve.stderr()).toBe(true);
      expect(await call()).toMatchObject({ status: 200, body: { kind: "ok", data: { id: "r1" } } });
      expect(alive(serve)).toBe(true);
      expect(serve.stdout()).toContain('"category":"database_connection_lost"');
      expect(serve.stderr()).toBe("");
      expect(serve.stdout()).not.toContain("terminating connection");
    } finally {
      await stop(serve);
    }
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
}, 60_000);

test("04 验收 5: worker 的投递轮在事务中途后端被终止时进程不退出，那一轮记固定的失败，之后的轮成功（真 Postgres）", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mortise-worker-connection-loss-"));
  const healthFile = join(directory, "health.json");
  const configFile = join(directory, "worker.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      authorities: [{ name: "synthetic", url: "http://127.0.0.1:1/tsa" }],
      deliveryIntervalMs: 100,
      anchorIntervalMs: 100,
    }),
  );
  const module = new URL("../../packages/server/src/cli/worker.ts", import.meta.url).href;
  const health = () => {
    try {
      return JSON.parse(readFileSync(healthFile, "utf8")) as {
        delivery: { at: number; ok: boolean } | null;
      };
    } catch {
      return undefined;
    }
  };
  let worker: Child | undefined;
  try {
    worker = child(
      `import { runWorker } from ${JSON.stringify(module)};
       await runWorker(process.env, async () => [], []);
       process.send({ kind: "ready" });`,
      {
        ...process.env,
        WORKER_CONFIG_FILE: configFile,
        WORKER_DATABASE_URL: installed.configs.mortise_worker.connectionString,
        WORKER_HEALTH_FILE: healthFile,
        AUDIT_SIGNING_KEY_FILE: keyFile,
        AUDIT_SIGNING_KEY_ID: "synthetic-connection-loss",
      },
    );
    await worker.ready;
    await expect.poll(() => health()?.delivery?.ok, { timeout: 10_000 }).toBe(true);
    let killedAt = 0;
    // The delivery round's claim transaction waits on the outbox with its connection checked out.
    await terminateWaiter(
      "mortise_worker",
      "LOCK TABLE mortise.outbox IN EXCLUSIVE MODE",
      async () => {
        killedAt = Date.now();
        await expect
          .poll(() => worker!.stdout(), { timeout: 10_000 })
          .toContain('"category":"worker_delivery_failed"');
        expect(alive(worker!), worker!.stderr()).toBe(true);
      },
    );
    await expect
      .poll(
        () => {
          const delivery = health()?.delivery;
          return !!delivery && delivery.ok && delivery.at > killedAt;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(alive(worker)).toBe(true);
    expect(worker.stdout()).toContain('"category":"database_connection_lost"');
    expect(worker.stderr()).toBe("");
    expect(worker.stdout()).not.toContain("terminating connection");
  } finally {
    await stop(worker);
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);
