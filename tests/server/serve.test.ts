import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { checkInFlightLimits } from "../../packages/core/src/in-flight.js";
import { SERVE_IN_FLIGHT, SERVE_POOL, startServe } from "../../packages/server/src/cli/serve.js";
import { parseServeRuntimeConfig } from "../../packages/server/src/runtime-config.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mortise-server-serve-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("04 验收 5: serve 的在途调用上限明显小于它的连接池，留出拒绝审计、审批和就绪检查用的连接", () => {
  expect(SERVE_POOL).toEqual({ max: 10, connectionTimeoutMillis: 3000, query_timeout: 3000 });
  expect(SERVE_IN_FLIGHT).toEqual({ global: 6, perPrincipal: 3 });
  expect(checkInFlightLimits(SERVE_IN_FLIGHT)).toEqual(SERVE_IN_FLIGHT);
  expect(SERVE_IN_FLIGHT.global).toBeLessThanOrEqual(SERVE_POOL.max - 4);
  expect(SERVE_IN_FLIGHT.perPrincipal * 2).toBeLessThanOrEqual(SERVE_IN_FLIGHT.global);
});

test("02 验收 14: serve 配置默认回环且拒绝混入 worker 数据库凭证", () => {
  const env = { SERVER_CONFIG_FILE: "/tmp/request.json", DATABASE_URL: "synthetic" };
  expect(parseServeRuntimeConfig(env).host).toBe("127.0.0.1");
  expect(parseServeRuntimeConfig(env).port).toBe(8000);
  expect(() => parseServeRuntimeConfig({ ...env, WORKER_DATABASE_URL: "secret" })).toThrow();
  expect(() => parseServeRuntimeConfig({ ...env, SERVER_DEMO_ENABLED: "yes" })).toThrow();
});

test("02 验收 14: serve live/ready 在断连或错角色时失败，停机立即不可用", async () => {
  const port = await new Promise<number>((resolvePort, rejectPort) => {
    const reservation = createNetServer();
    reservation.once("error", rejectPort);
    reservation.listen(0, "127.0.0.1", () => {
      const address = reservation.address();
      if (!address || typeof address === "string")
        return rejectPort(new Error("expected TCP address"));
      reservation.close(() => resolvePort(address.port));
    });
  });
  const config = join(dir, "request.json");
  const key = join(dir, "audit.pem");
  await writeFile(
    config,
    JSON.stringify({
      integrations: [],
      issuers: [],
      allowedHosts: [`127.0.0.1:${port}`],
      allowedOrigins: [],
      approvalBaseUrl: "http://127.0.0.1:8000/approve",
    }),
  );
  await writeFile(
    key,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  let good = true;
  const pool = {
    on: vi.fn(),
    end: vi.fn(async () => {}),
    query: vi.fn(async () => ({
      rows: good
        ? [
            {
              active_role: "mortise_app",
              login_role: "mortise_app",
              superuser: false,
              bypass_rls: false,
            },
          ]
        : [
            {
              active_role: "mortise_worker",
              login_role: "mortise_worker",
              superuser: false,
              bypass_rls: false,
            },
          ],
    })),
  };
  const service = await startServe(
    {
      SERVER_CONFIG_FILE: config,
      SERVER_PORT: String(port),
      DATABASE_URL: "synthetic",
      AUDIT_SIGNING_KEY_FILE: key,
      AUDIT_SIGNING_KEY_ID: "synthetic-key",
    },
    () => pool as never,
  );
  try {
    const address = service.server.address();
    if (!address || typeof address === "string") throw new Error("expected TCP address");
    const base = `http://127.0.0.1:${address.port}`;
    expect((await fetch(`${base}/health/live`)).status).toBe(200);
    expect((await fetch(`${base}/health/ready`)).status).toBe(200);
    good = false;
    const unavailable = await fetch(`${base}/health/ready`);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ status: "unavailable" });
    expect(await service.stop()).toBe(true);
    expect(await service.ready()).toBe(false);
    expect(pool.end).toHaveBeenCalledOnce();
  } finally {
    if (service.server.listening) await service.stop();
  }
});
