import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LoadedRequestConfig } from "../config.js";
import { createDatabasePool } from "../db-pool.js";
import { actorUserId } from "../identity.js";
import { startInteractiveDemo } from "../interactive-demo.js";
import { logEvent } from "../safe-log.js";
import { runServe, SERVE_POOL, startServe } from "./serve.js";

const origin = "http://127.0.0.1:18080";
const issuer = "http://127.0.0.1:18081";

// Fail closed before opening a connection. Ordinary serve never imports this entry point.
export function interactiveReviewer(env: NodeJS.ProcessEnv, config: LoadedRequestConfig): string {
  const { oauth } = config;
  const sub = env.INTERACTIVE_REVIEWER_SUB;
  if (
    env.SERVER_DEMO_ENABLED !== "true" ||
    env.SYSTEMS_CONFIG_FILE !== undefined ||
    env.OTLP_ENDPOINT !== undefined ||
    env.SERVER_HOST !== "0.0.0.0" ||
    env.SERVER_PORT !== "8000" ||
    env.SERVER_CONFIG_FILE !== "/run/demo/serve-config.json" ||
    !/^postgresql:\/\/mortise_app:[a-f0-9]{64}@db:5432\/mortise_demo$/.test(
      env.DATABASE_URL ?? "",
    ) ||
    config.web?.origin !== origin ||
    config.approvalBaseUrl !== origin + "/approvals" ||
    config.allowedHosts.join(",") !== "127.0.0.1:18080,127.0.0.1:8000" ||
    config.allowedOrigins.join(",") !== origin ||
    oauth?.id !== "casdoor-mcp" ||
    oauth.resource !== origin + "/mcp" ||
    oauth.issuer !== issuer ||
    oauth.web?.authorizationEndpoint !== issuer + "/login/oauth/authorize" ||
    oauth.web.tokenEndpoint !== "http://casdoor:8000/api/login/oauth/access_token" ||
    oauth.web.providerHint !== undefined ||
    oauth.organizations["demo-org"]?.tenantId !== "tenant-casdoor-a" ||
    !sub ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(sub)
  )
    throw new Error("invalid interactive demo configuration");
  return actorUserId(issuer, sub);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runServe(process.env, (env = process.env) =>
    startServe(
      env,
      (url) =>
        createDatabasePool({ connectionString: url, ...SERVE_POOL, statement_timeout: 2000 }, () =>
          logEvent("database_connection_lost"),
        ),
      { reviewer: interactiveReviewer, start: startInteractiveDemo },
    ),
  );
}
