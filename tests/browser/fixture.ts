import { spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test as base, expect } from "@playwright/test";
import { verifyAuditExport } from "../../packages/core/src/audit-export.js";
import { createAdminPool, installForTest } from "../../packages/core/test/postgres.js";
import { checkTestDatabase } from "../../packages/core/test/pg-global-setup.js";
import { generateCredential } from "../../packages/server/src/principal.js";
import { ROLE_CLAIM, TENANT_CLAIM } from "../../packages/server/src/token.js";
import { casdoorJwks, ISSUER, ORG_A, WEB_A } from "../server/oauth-fixture.js";
import { startAuthorizationServer, type GrantOptions } from "../server/oidc-fixture.js";

const serverDirectory = fileURLToPath(new URL("../../packages/server/", import.meta.url));
const tenant = "synthetic-browser-tenant";
const integrationId = "synthetic-browser-integration";
// Deciding takes a company login (approval-decision-channel). Tickets to decide live in the
// company organization's tenant, raised by a service account there; caller tokens only read.
const companyTenant = "synthetic-browser-company";
const serviceIntegrationId = "synthetic-browser-service";

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback listener");
  return address.port;
}

async function closeServer(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

// Pass only process-launch essentials: never inherit production DB, telemetry or signing settings.
function childEnvironment(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["PATH", "SystemRoot", "TMPDIR", "TMP", "TEMP"])
    if (process.env[name]) env[name] = process.env[name];
  return { ...env, ...extra };
}

function launch(script: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, ["--import", "tsx", `src/cli/${script}.ts`, ...args], {
    cwd: serverDirectory,
    env: childEnvironment(env),
    // Do not put config paths, generated credentials or underlying SQL errors in reports.
    stdio: "ignore",
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", () => reject(new Error(`${script} could not start`)));
    child.once("exit", resolve);
  });
  void exited.catch(() => {});
  return { child, exited };
}

async function stopProcess(child: ChildProcess, exited: Promise<number | null>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const clean = await Promise.race([
      exited.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), 20_000);
      }),
    ]);
    if (!clean) {
      child.kill("SIGKILL");
      await exited;
      throw new Error("serve exceeded its shutdown deadline");
    }
  } finally {
    clearTimeout(timer);
  }
}

async function createHarness() {
  await checkTestDatabase(process.env.TEST_DATABASE_URL);
  const installed = await installForTest();
  const admin = createAdminPool();
  let scratch: string | undefined;
  const services: Array<() => Promise<void>> = [];
  let attacker: Server | undefined;
  async function cleanup() {
    const failures: unknown[] = [];
    for (const stop of services.reverse()) {
      try {
        await stop();
      } catch (error) {
        failures.push(error);
      }
    }
    if (attacker?.listening) {
      try {
        await closeServer(attacker);
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await admin.query("DROP SCHEMA IF EXISTS demo CASCADE");
    } catch (error) {
      failures.push(error);
    } finally {
      await admin.end();
    }
    try {
      await installed.cleanup();
    } catch (error) {
      failures.push(error);
    }
    if (scratch) await rm(scratch, { recursive: true, force: true });
    if (failures.length)
      throw new Error(`Browser fixture cleanup failed (${failures.length} steps)`);
  }
  try {
    scratch = await mkdtemp(join(tmpdir(), "mortise-browser-"));
    const dir = scratch;
    await admin.query(
      await readFile(new URL("../../packages/server/demo/install.sql", import.meta.url), "utf8"),
    );
    const identityKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const auditKeys = generateKeyPairSync("ed25519");
    const auditKeyId = "synthetic-browser-audit";
    const credential = generateCredential();
    const serviceCredential = generateCredential();
    const authorization = await startAuthorizationServer({
      now: () => Math.floor(Date.now() / 1000),
    });
    services.push(() => authorization.close());
    await writeFile(join(dir, "casdoor-jwks.json"), JSON.stringify(casdoorJwks), { mode: 0o600 });
    await writeFile(
      join(dir, "jwks.json"),
      JSON.stringify({
        keys: [
          {
            ...identityKeys.publicKey.export({ format: "jwk" }),
            kid: "synthetic",
            alg: "ES256",
            use: "sig",
          },
        ],
      }),
      { mode: 0o600 },
    );
    await writeFile(
      join(dir, "audit.pem"),
      auditKeys.privateKey.export({ type: "pkcs8", format: "pem" }),
      { mode: 0o600 },
    );
    await writeFile(join(dir, "csrf.key"), randomBytes(32), { mode: 0o600 });

    function token(role: "requester" | "reviewer") {
      const now = Math.floor(Date.now() / 1000);
      const header = Buffer.from(
        JSON.stringify({ alg: "ES256", typ: "mortise-actor+jwt", kid: "synthetic" }),
      ).toString("base64url");
      const payload = Buffer.from(
        JSON.stringify({
          iss: "synthetic-browser-issuer",
          aud: "mortise",
          sub: `synthetic-${role}`,
          client_id: integrationId,
          iat: now,
          exp: now + 900,
          jti: randomUUID(),
          [TENANT_CLAIM]: tenant,
          [ROLE_CLAIM]: role,
        }),
      ).toString("base64url");
      const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
        key: identityKeys.privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64url");
      return `${header}.${payload}.${signature}`;
    }

    async function startServer(webEnabled: boolean) {
      // Reserve a fresh loopback port before writing the exact origin into static config.
      const reservation = createServer();
      const port = await listen(reservation);
      await closeServer(reservation);
      const origin = `http://127.0.0.1:${port}`;
      const file = join(dir, `request-${port}.json`);
      await writeFile(
        file,
        JSON.stringify({
          integrations: [
            {
              id: integrationId,
              credentialSha256: credential.credentialSha256,
              tenantIds: [tenant],
              tools: ["demo_read", "demo_write"],
              issuers: ["synthetic-browser-issuer"],
            },
            {
              id: serviceIntegrationId,
              credentialSha256: serviceCredential.credentialSha256,
              tenantIds: [companyTenant],
              tools: ["demo_read", "demo_write"],
              issuers: [],
              serviceAccount: {
                tenantId: companyTenant,
                userId: "synthetic-service-requester",
                role: "requester",
              },
            },
          ],
          issuers: [
            { issuer: "synthetic-browser-issuer", audience: "mortise", jwksFile: "jwks.json" },
          ],
          allowedHosts: [new URL(origin).host],
          allowedOrigins: [origin],
          approvalBaseUrl: `${origin}/approvals`,
          ...(webEnabled
            ? {
                web: { origin, csrfKeyFile: join(dir, "csrf.key") },
                oauth: {
                  id: "synthetic-browser-casdoor",
                  resource: `${origin}/mcp`,
                  issuer: ISSUER,
                  jwksFile: "casdoor-jwks.json",
                  requiredScope: "mortise.mcp",
                  organizations: {
                    [ORG_A]: {
                      tenantId: companyTenant,
                      clients: ["synthetic-browser-mcp-client"],
                      webClientId: WEB_A,
                      kids: ["cert-demo-org"],
                      roles: [{ casdoor: "approver", role: "reviewer" }],
                    },
                  },
                  tools: [],
                  web: {
                    authorizationEndpoint: `${ISSUER}/login/oauth/authorize`,
                    tokenEndpoint: authorization.tokenEndpoint,
                  },
                },
              }
            : {}),
        }),
        { mode: 0o600 },
      );
      const { child, exited } = launch("serve", [], {
        DATABASE_URL: installed.configs.mortise_app.connectionString,
        SERVER_CONFIG_FILE: file,
        SERVER_HOST: "127.0.0.1",
        SERVER_PORT: String(port),
        SERVER_DEMO_ENABLED: "true",
        AUDIT_SIGNING_KEY_FILE: join(dir, "audit.pem"),
        AUDIT_SIGNING_KEY_ID: auditKeyId,
      });
      const stop = () => stopProcess(child, exited);
      services.push(stop);
      for (let attempt = 0; attempt < 100; attempt++) {
        if (child.exitCode !== null || child.signalCode !== null)
          throw new Error(
            `serve exited before readiness (exit ${child.exitCode}); check 03 web config/routes are integrated`,
          );
        try {
          const response = await fetch(`${origin}/health/ready`, {
            signal: AbortSignal.timeout(500),
          });
          const ready = response.status === 200;
          await response.body?.cancel();
          if (ready) return { origin, stop };
        } catch {
          /* Only poll this local child, never an external service. */
        }
        await delay(100);
      }
      throw new Error("serve did not become ready within the browser fixture deadline");
    }
    const service = await startServer(true);
    attacker = createServer((_req, res) => {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end("<!doctype html><title>Synthetic cross-site form</title><body></body>");
    });
    const attackPort = await listen(attacker);
    // localhost and 127.0.0.1 are distinct sites; both servers are loopback-only.
    const attackerOrigin = `http://localhost:${attackPort}`;
    return {
      origin: service.origin,
      attackerOrigin,
      integrationId,
      token,
      organization: ORG_A,
      authorizationEndpoint: `${ISSUER}/login/oauth/authorize`,
      /** The fake Casdoor's answer to an authorization request: where to send the browser back. */
      authorize: (location: string, grant: GrantOptions) =>
        authorization.authorize(location, grant),
      serviceHeaders: { authorization: `Bearer ${serviceCredential.credential}` },
      startServer,
      cleanup,
      headers: (actorToken: string) => ({
        authorization: `Bearer ${credential.credential}`,
        "x-actor-token": actorToken,
      }),
      async counts() {
        const result = await admin.query(`SELECT
          (SELECT count(*)::int FROM demo.records) AS business,
          (SELECT count(*)::int FROM mortise.approvals) AS approvals,
          (SELECT count(*)::int FROM mortise.idempotency_records) AS idempotency,
          (SELECT count(*)::int FROM mortise.outbox) AS outbox,
          (SELECT count(*)::int FROM mortise.audit_records) AS audit`);
        return result.rows[0] as Record<string, number>;
      },
      async approvalStatus(id: string): Promise<string> {
        const result = await admin.query(
          "SELECT status FROM mortise.approvals WHERE tenant_id=$1 AND id=$2",
          [companyTenant, id],
        );
        return result.rows[0]?.status;
      },
      async verifyAudit() {
        const row = (
          await admin.query(
            "SELECT seq::int AS seq, hash FROM mortise.audit_heads WHERE tenant_id=$1",
            [companyTenant],
          )
        ).rows[0];
        expect(row).toBeTruthy();
        const file = join(dir, `audit-${randomUUID()}.jsonl`);
        const { child, exited } = launch(
          "audit-export",
          ["--tenant", companyTenant, "--output", file],
          {
            DATABASE_URL: installed.configs.mortise_app.connectionString,
          },
        );
        const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
        try {
          expect(await exited).toBe(0);
        } finally {
          clearTimeout(timer);
        }
        return verifyAuditExport(await readFile(file, "utf8"), {
          publicKeys: { [auditKeyId]: auditKeys.publicKey },
          tsaCaFiles: [],
          opensslBin: "openssl",
          allowUnanchored: true,
          expect: { seq: row.seq, headHash: row.hash },
        });
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;
export const test = base.extend<{}, { harness: Harness }>({
  harness: [
    async ({ browserName }, use) => {
      if (browserName !== "chromium") throw new Error("This gate requires system Chrome");
      const harness = await createHarness();
      try {
        await use(harness);
      } finally {
        await harness.cleanup();
      }
    },
    { scope: "worker", timeout: 90_000 },
  ],
});
export { expect };
