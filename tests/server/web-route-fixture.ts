import { generateKeyPairSync, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { expect } from "vitest";
import {
  createGovernance,
  createWebSessionStore,
  createFailedDeliveryReader,
} from "../../packages/core/src/index.js";
import { approvalGate } from "../../packages/core/src/approvals.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type { Pool } from "../../packages/core/test/postgres.js";
import { createHttpApp } from "../../packages/server/src/http.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { createRuntimeSystems } from "../../packages/server/src/systems.js";
import { createTelemetry } from "../../packages/server/src/telemetry.js";
import { ROLE_CLAIM, TENANT_CLAIM } from "../../packages/server/src/token.js";
import { claims, identityFixture, signed } from "./identity-fixture.js";

export const origin = "http://127.0.0.1:8000";
export function formFields(
  html: string,
  action: string,
  decision?: string,
): Record<string, string> {
  const forms = [...html.matchAll(/<form\b[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)];
  const form = forms.find(
    (f) => f[1] === action && (!decision || f[2].includes(`value="${decision}"`)),
  );
  if (!form) throw new Error("Expected form missing");
  return Object.fromEntries(
    [...form[2].matchAll(/name="([^"]+)"\s+value="([^"]*)"/g)].map((m) => [m[1], m[2]]),
  );
}
export function webFixture(pool: Pool) {
  const identity = identityFixture();
  const config = {
    ...identity.load(),
    allowedHosts: [new URL(origin).host],
    allowedOrigins: [origin],
    approvalBaseUrl: `${origin}/approvals`,
    web: { origin, csrfKey: Buffer.alloc(32, 21) },
  };
  const systems = createRuntimeSystems({ demoEnabled: true });
  config.integrations = config.integrations.map((integration) => ({
    ...integration,
    tools: ["demo_read", "demo_write"],
  }));
  const signer = {
    keyId: "synthetic-web-audit",
    privateKey: generateKeyPairSync("ed25519").privateKey,
  };
  let time = new Date();
  const now = () => time;
  const governance = createGovernance({
    pool,
    systems,
    signer,
    now,
    approvalBaseUrl: config.approvalBaseUrl,
  });
  const sessions = createWebSessionStore({ pool, now });
  const failedDeliveries = createFailedDeliveryReader({ pool, systems });
  const telemetry = createTelemetry();
  const options = {
    config,
    connectors: systems.map((s) => s.connector),
    governance,
    approvals: governance,
    telemetry,
    web: { sessions, failedDeliveries, now },
  };
  const app = createHttpApp(options);
  function token(sub = "reviewer", role = "reviewer", tenant = "tenant-a") {
    const seconds = Math.floor(time.getTime() / 1000);
    return signed(
      claims({
        sub,
        iat: seconds,
        exp: seconds + 900,
        [ROLE_CLAIM]: role,
        [TENANT_CLAIM]: tenant,
        client_id: tenant === "tenant-a" ? "integration-a" : "integration-b",
      }),
    );
  }
  function request(path: string, init: RequestInit = {}) {
    return app.request(`${origin}${path}`, {
      ...init,
      headers: { host: new URL(origin).host, ...Object.fromEntries(new Headers(init.headers)) },
    });
  }
  function post(
    path: string,
    fields: Record<string, string>,
    cookie = "",
    headers: Record<string, string> = {},
  ) {
    return request(path, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(fields),
    });
  }
  async function login(
    sub = "reviewer",
    role = "reviewer",
    tenant = "tenant-a",
    returnTo = "/approvals",
  ) {
    const page = await request(`/login?returnTo=${encodeURIComponent(returnTo)}`);
    const fields = formFields(await page.text(), "/login");
    const result = await post(
      "/login",
      {
        ...fields,
        integrationId: tenant === "tenant-a" ? "integration-a" : "integration-b",
        actorToken: token(sub, role, tenant),
      },
      page.headers.getSetCookie()[0].split(";", 1)[0],
    );
    expect(result.status).toBe(303);
    const cookie = result.headers
      .getSetCookie()
      .find((c) => c.startsWith("__Host-biz-session="))!
      .split(";", 1)[0];
    return { cookie, result };
  }
  async function seed(sub = "requester", tenantId = "tenant-a", ttlMs = 60_000) {
    const result = await withTenantTx(pool, tenantId, (client) =>
      approvalGate(client, {
        tenantId,
        system: "demo",
        tool: "demo_write",
        args: { id: randomUUID(), value: '<script>alert("synthetic")</script>' },
        initiatorId: actorUserId("issuer-a", sub),
        ttlMs,
        now: time,
      }),
    );
    return result.approval;
  }
  return {
    ...options,
    app,
    request,
    post,
    login,
    seed,
    token,
    identity,
    setTime: (value: Date) => {
      time = value;
    },
    async close() {
      await telemetry.shutdown();
      rmSync(identity.dir, { recursive: true, force: true });
    },
  };
}
