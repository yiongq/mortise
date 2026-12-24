import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGovernance, createWebSessionStore, createFailedDeliveryReader } from "@mortise/core";
import type { Pool } from "pg";
import { loadRequestConfig, parseRequestConfig, type LoadedRequestConfig } from "../config.js";
import { assertDatabaseRole, assertWebSessionStorage } from "../database-role.js";
import { createDatabasePool } from "../db-pool.js";
import { compileToolRegistry, createHttpServer, type RegisteredTool } from "../http.js";
import type { FeishuApprovalConfig } from "../feishu-approval-config.js";
import { oidcOrganizations } from "../web-oidc.js";
import { createLifecycle, trackRequests } from "../lifecycle.js";
import {
  loadAuditSigner,
  parseServeRuntimeConfig,
  readSystemsConfigFile,
} from "../runtime-config.js";
import { logEvent } from "../safe-log.js";
import { createFeishuApprovalBridge } from "../../../connectors/src/feishu-approval.js";
import { createApprovalSync, createFeishuCallback } from "../feishu-approval.js";
import { createRuntimeSystems } from "../systems.js";
import { createTelemetry } from "../telemetry.js";
import type { startInteractiveDemo } from "../interactive-demo.js";

async function roleAvailable(pool: Pool): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      assertDatabaseRole(pool, "mortise_app").then(
        () => true,
        () => false,
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), 3000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** serve's pool: 10 connections (pg's default, written out), 3 s to connect, 3 s a query. */
export const SERVE_POOL = { max: 10, connectionTimeoutMillis: 3000, query_timeout: 3000 } as const;
/**
 * Tool calls in flight in serve. Each holds at most one connection at a time, so 6 leaves 4 of
 * the pool for the audits of refused calls, approvals, the web pages and ready checks; 3 per
 * principal keeps one caller (one stuck idempotency key) from taking all 6.
 */
export const SERVE_IN_FLIGHT = { global: 6, perPrincipal: 3 } as const;

/**
 * approval-decision-channel §接口 7: a `pageOnly` tool is approved on the approval page only, and
 * only company-login sessions decide there. Every tenant that can raise one (tool access, read
 * wide: whether its role needs approval is not looked at) must have company login, or the
 * approval could never be decided. An entry whose tool is not its system's never applies.
 * Positions and a reason word only, never a tenant, tool or integration.
 */
export function pageOnlyProblems(
  config: LoadedRequestConfig,
  approval: FeishuApprovalConfig | undefined,
  registry: ReadonlyMap<string, RegisteredTool>,
): string[] {
  if (!approval || approval.pageOnly.length === 0) return [];
  const oauth = config.oauth;
  const company = new Set(
    oidcOrganizations(config).map((name) => oauth!.organizations[name].tenantId),
  );
  const problems: string[] = [];
  approval.pageOnly.forEach(({ system, tool }, index) => {
    if (registry.get(tool)?.connector.system !== system) return;
    const tenants = [
      ...config.integrations.filter((i) => i.tools.includes(tool)).flatMap((i) => i.tenantIds),
      ...(oauth?.tools.includes(tool)
        ? Object.values(oauth.organizations).map((o) => o.tenantId)
        : []),
    ];
    if (tenants.some((tenant) => !company.has(tenant)))
      problems.push(`feishuApproval.pageOnly.${index}: page_unreachable`);
  });
  return problems;
}

export async function startServe(
  env: NodeJS.ProcessEnv = process.env,
  createPool: (url: string) => Pool = (url) =>
    createDatabasePool({ connectionString: url, ...SERVE_POOL }, () =>
      logEvent("database_connection_lost"),
    ),
  interactive?: {
    reviewer(env: NodeJS.ProcessEnv, config: LoadedRequestConfig): string;
    start: typeof startInteractiveDemo;
  },
): Promise<{ server: Server; ready(): Promise<boolean>; stop(): Promise<boolean> }> {
  const runtime = parseServeRuntimeConfig(env);
  const raw = await readFile(runtime.configFile);
  parseRequestConfig(raw); // Reject shape errors before loading keys or opening a connection.
  const signer = await loadAuditSigner(env);
  if (interactive && env.SYSTEMS_CONFIG_FILE !== undefined)
    throw new Error("unexpected systems config");
  const systemsConfig = readSystemsConfigFile(env);
  const systems = createRuntimeSystems({
    demoEnabled: runtime.demoEnabled,
    ...(systemsConfig === undefined ? {} : { systemsConfig }),
    env,
  });
  const connectors = systems.map((binding) => binding.connector);
  const registry = compileToolRegistry(connectors);
  const config = loadRequestConfig(raw, {
    registeredTools: [...registry.keys()],
    systems: connectors.map((connector) => connector.system),
    baseDirectory: dirname(runtime.configFile),
  });
  const reviewerId = interactive?.reviewer(env, config);
  const unreachable = pageOnlyProblems(config, systems.feishuApproval, registry);
  if (unreachable.length > 0) throw new Error(`configuration rejected: ${unreachable.join("; ")}`);
  let pool: Pool | undefined;
  let telemetry: ReturnType<typeof createTelemetry> | undefined;
  let server: Server | undefined;
  let started = false;
  try {
    pool = createPool(env.DATABASE_URL!);
    await assertDatabaseRole(pool, "mortise_app");
    if (config.web) await assertWebSessionStorage(pool);
    const approval = systems.feishuApproval;
    const governance = createGovernance({
      pool,
      systems,
      signer,
      approvalBaseUrl: config.approvalBaseUrl,
      inFlight: SERVE_IN_FLIGHT,
      ...(approval
        ? {
            approvalSync: createApprovalSync({
              config: approval,
              systems,
              approvalBaseUrl: config.approvalBaseUrl,
            }),
          }
        : {}),
    });
    const interactiveDemo =
      interactive && reviewerId
        ? await interactive.start({ pool, governance, connector: connectors[0], reviewerId })
        : undefined;
    // createRuntimeSystems has checked the four variables and the approval code by now.
    const feishuCallback = approval
      ? createFeishuCallback({
          readCallback: createFeishuApprovalBridge({
            appId: approval.appId,
            approvalCode: approval.approvalCode!,
            env,
          }).readCallback,
          config: approval,
          contextKey: env.FEISHU_APPROVAL_CONTEXT_KEY!,
          approvals: governance,
        })
      : undefined;
    telemetry = createTelemetry({ otlpEndpoint: runtime.otlpEndpoint });
    let lifecycle: ReturnType<typeof createLifecycle>;
    const ready = async () => started && !lifecycle.stopping() && roleAvailable(pool!);
    server = createHttpServer({
      config,
      pool,
      connectors,
      governance,
      approvals: governance,
      ...(config.web
        ? {
            web: {
              sessions: createWebSessionStore({ pool }),
              interactiveDemo,
              failedDeliveries: createFailedDeliveryReader({ pool, systems }),
            },
          }
        : {}),
      registry,
      ...(systems.labels ? { labels: systems.labels } : {}),
      ready,
      telemetry,
      ...(feishuCallback ? { feishuCallback } : {}),
    });
    const closeUnused = trackRequests(server);
    let drained: Promise<void> | undefined;
    lifecycle = createLifecycle({
      stopAccepting: () => {
        drained = new Promise<void>((resolveDrain, rejectDrain) => {
          server!.close((error) => (error ? rejectDrain(error) : resolveDrain()));
        });
        void drained.catch(() => {});
        closeUnused();
      },
      waitInFlight: () => drained,
      closeTelemetry: () => telemetry!.shutdown(),
      closePool: () => pool!.end(),
      forceClose: () => {
        server!.closeAllConnections();
        void pool!.end().catch(() => {});
      },
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      const onError = (error: Error) => rejectListen(error);
      server!.once("error", onError);
      server!.listen(runtime.port, runtime.host, () => {
        server!.off("error", onError);
        resolveListen();
      });
    });
    started = true;
    return { server, ready, stop: () => lifecycle.stop() };
  } catch (error) {
    if (server?.listening) {
      server.closeAllConnections();
      server.close();
    }
    await telemetry?.shutdown().catch(() => {});
    await pool?.end().catch(() => {});
    throw error;
  }
}

export async function runServe(
  env: NodeJS.ProcessEnv = process.env,
  start: typeof startServe = startServe,
): Promise<void> {
  try {
    const service = await start(env);
    let stopping: Promise<void> | undefined;
    const stop = () => {
      if (stopping) return;
      stopping = Promise.resolve()
        .then(() => service.stop())
        .then((clean) => {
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
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
  } catch {
    logEvent("startup_failed");
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await runServe();
