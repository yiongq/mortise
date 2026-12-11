import { randomUUID } from "node:crypto";
import { lstat, open, readFile, rename, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SystemBinding } from "@mortise/core";
import { createRfc3161Authority } from "@mortise/connectors";
import type { Pool } from "pg";
import { assertDatabaseRole } from "../database-role.js";
import { createDatabasePool } from "../db-pool.js";
import { createLifecycle } from "../lifecycle.js";
import {
  loadAuditSigner,
  loadWorkerRuntimeConfig,
  readSystemsConfigFile,
  resolveHealthFile,
  type WorkerRuntimeConfig,
} from "../runtime-config.js";
import { logEvent } from "../safe-log.js";
import { startWorker, type WorkerStatus } from "../worker.js";
import { createFeishuApprovalBridge } from "../../../connectors/src/feishu-approval.js";
import { createRuntimeSystems, type LoadedSystems } from "../systems.js";

async function writeHealth(file: string, status: WorkerStatus): Promise<void> {
  const temporary = `${file}.${randomUUID()}`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(JSON.stringify(status));
    await handle.sync();
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function workerHealthy(
  file: string,
  config: WorkerRuntimeConfig,
  pool: Pool,
  now = Date.now(),
): Promise<boolean> {
  try {
    const resolved = await resolveHealthFile(file);
    const info = await lstat(resolved);
    if ((info.mode & 0o777) !== 0o600 || !info.isFile()) return false;
    const state = JSON.parse(await readFile(resolved, "utf8")) as WorkerStatus;
    if (!Number.isSafeInteger(state.pid) || state.pid < 1 || state.stopping) return false;
    process.kill(state.pid, 0);
    for (const [name, interval] of [
      ["delivery", config.deliveryIntervalMs],
      ["anchor", config.anchorIntervalMs],
    ] as const) {
      const round = state[name];
      if (
        !round ||
        !round.ok ||
        !Number.isSafeInteger(round.at) ||
        round.at > now ||
        now - round.at > Math.max(5000, interval * 3)
      )
        return false;
    }
    await assertDatabaseRole(pool, "mortise_worker");
    return true;
  } catch {
    return false;
  }
}

export function parseWorkerArgs(args: string[]): "run" | "health" {
  const values = args[0] === "--" ? args.slice(1) : args;
  if (values.length === 0) return "run";
  if (values.length === 1 && values[0] === "health") return "health";
  throw new Error("invalid worker arguments");
}

function installWorkerSignalHandlers(
  stop: () => Promise<boolean>,
  afterStop: () => Promise<void>,
): void {
  let stopping: Promise<void> | undefined;
  const onSignal = () => {
    if (stopping) return;
    stopping = Promise.resolve()
      .then(stop)
      .then(async (clean) => {
        await afterStop();
        if (!clean) {
          logEvent("shutdown_failed");
          process.exit(1);
        }
      })
      .catch(() => {
        logEvent("shutdown_failed");
        process.exit(1);
      });
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}

export async function runWorker(
  env: NodeJS.ProcessEnv = process.env,
  systemsFactory: (options: {
    demoEnabled: boolean;
    systemsConfig?: Uint8Array;
  }) => Promise<SystemBinding[] | LoadedSystems> = async (options) =>
    createRuntimeSystems({ ...options, env }),
  args: string[] = process.argv.slice(2),
  startRuntime: typeof startWorker = startWorker,
): Promise<void> {
  let pool: Pool | undefined;
  let healthFile: string | undefined;
  let command: "run" | "health" = "run";
  try {
    command = parseWorkerArgs(args);
    if (!env.WORKER_CONFIG_FILE || !env.WORKER_DATABASE_URL || !env.WORKER_HEALTH_FILE)
      throw new Error();
    const config = await loadWorkerRuntimeConfig(env.WORKER_CONFIG_FILE);
    healthFile = await resolveHealthFile(env.WORKER_HEALTH_FILE);
    if (command === "health") {
      pool = createDatabasePool(
        {
          connectionString: env.WORKER_DATABASE_URL,
          max: 1,
          connectionTimeoutMillis: 3000,
          query_timeout: 3000,
        },
        () => {},
      );
      if (!(await workerHealthy(healthFile, config, pool))) throw new Error();
      console.log("ok");
      return;
    }
    const signer = await loadAuditSigner(env);
    const systemsConfig = readSystemsConfigFile(env);
    const systems = await systemsFactory({
      demoEnabled: config.demoEnabled,
      ...(systemsConfig === undefined ? {} : { systemsConfig }),
    });
    // The worker runs no tool calls, so the core's limit of calls in flight does not apply; its
    // two loops run one round at a time.
    pool = createDatabasePool(
      {
        connectionString: env.WORKER_DATABASE_URL,
        connectionTimeoutMillis: 5000,
        query_timeout: 5000,
      },
      () => logEvent("database_connection_lost"),
    );
    const authorities = config.authorities.map((authority) => createRfc3161Authority(authority));
    const approval = (systems as LoadedSystems).feishuApproval;
    const worker = await startRuntime({
      pool,
      systems,
      ...(approval
        ? {
            operations: createFeishuApprovalBridge({
              appId: approval.appId,
              approvalCode: approval.approvalCode!,
              env,
            }).operations,
          }
        : {}),
      signer,
      authorities,
      deliveryIntervalMs: config.deliveryIntervalMs,
      anchorIntervalMs: config.anchorIntervalMs,
      onFailure: (loop) =>
        logEvent(loop === "delivery" ? "worker_delivery_failed" : "worker_anchor_failed"),
      onRound: (status) => writeHealth(healthFile!, status),
    });
    const lifecycle = createLifecycle({
      stopLoops: () => worker.stop(),
      closePool: () => pool!.end(),
      forceClose: () => pool!.end().catch(() => {}),
    });
    installWorkerSignalHandlers(
      () => lifecycle.stop(),
      async () => {
        if (healthFile) await unlink(healthFile).catch(() => {});
      },
    );
  } catch {
    logEvent(command === "health" ? "worker_health_failed" : "startup_failed");
    process.exitCode = 1;
  } finally {
    if (command === "health" || process.exitCode === 1) await pool?.end().catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await runWorker();
