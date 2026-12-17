import { generateKeyPairSync, randomBytes } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createFailedDeliveryReader,
  createGovernance,
  createWebSessionStore,
} from "../../packages/core/src/index.js";
import type { Pool } from "../../packages/core/test/postgres.js";
import { loadRequestConfig } from "../../packages/server/src/config.js";
import { createHttpApp } from "../../packages/server/src/http.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { createTelemetry } from "../../packages/server/src/telemetry.js";
import { oauthFixture } from "./oauth-fixture.js";

export const mcpConsentOrigin = "https://mortise.example.test";

export function mcpConsentFixture(pool: Pool) {
  const { dir, raw } = oauthFixture();
  const telemetry = createTelemetry();
  const host = new URL(mcpConsentOrigin).host;
  const tools = ["demo_read", "demo_write"];
  const systems = createRuntimeSystems({ demoEnabled: true });
  const connectors = systems.map((system) => system.connector);
  const signingKey = generateKeyPairSync("ed25519").privateKey;
  writeFileSync(
    join(dir, "mortise-signing.pem"),
    signingKey.export({ type: "pkcs8", format: "pem" }),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, "mortise-grants.key"), randomBytes(32).toString("base64url"), {
    mode: 0o600,
  });
  writeFileSync(join(dir, "csrf.key"), randomBytes(32), { mode: 0o600 });

  function start(authorizationServerEnabled = true, readTools = ["demo_read"]) {
    const approvalBaseUrl = `${mcpConsentOrigin}/approvals`;
    const authorizationServer = {
      signingKeyFile: "mortise-signing.pem",
      grantKeyFile: "mortise-grants.key",
      readTools,
      accessTokenSeconds: 900,
      refreshTokenDays: 30,
      personalTokenDays: 30,
    };
    const organizations = Object.fromEntries(
      Object.entries(raw.oauth.organizations).map(([name, org]) => [
        name,
        {
          ...org,
          clients: authorizationServerEnabled ? [] : org.clients,
          roles: [{ casdoor: "employee", role: "requester" }],
        },
      ]),
    );
    const config = loadRequestConfig(
      JSON.stringify({
        ...raw,
        integrations: raw.integrations.map((integration) => ({ ...integration, tools })),
        allowedHosts: [host],
        allowedOrigins: [mcpConsentOrigin],
        approvalBaseUrl,
        web: { origin: mcpConsentOrigin, csrfKeyFile: "csrf.key" },
        oauth: {
          ...raw.oauth,
          resource: `${mcpConsentOrigin}/mcp`,
          organizations,
          tools,
          ...(authorizationServerEnabled ? { authorizationServer } : {}),
        },
      }),
      { baseDirectory: dir, registeredTools: tools, systems: ["demo"] },
    );
    const governance = createGovernance({
      pool,
      systems,
      signer: { keyId: "synthetic-mcp-consent-audit", privateKey: signingKey },
      approvalBaseUrl,
    });
    const options = {
      config,
      connectors,
      governance,
      approvals: governance,
      telemetry,
      pool,
      web: {
        sessions: createWebSessionStore({ pool }),
        failedDeliveries: createFailedDeliveryReader({ pool, systems }),
      },
    };
    const app = createHttpApp(options);
    return (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("host", host);
      return app.request(`${mcpConsentOrigin}${path}`, { ...init, headers });
    };
  }

  return {
    start,
    async close() {
      try {
        await telemetry.shutdown();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
