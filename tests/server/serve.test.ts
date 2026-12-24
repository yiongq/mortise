import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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

// 停机上限是 20 秒，该马上停下的都在毫秒级。界限取 8 秒，机器忙时也不误报；用例时限更长，坏了由断言报。
const PROMPT = 8000;
const soon = { timeout: PROMPT };
const credential = "synthetic-stop-credential";

/** 真起 startServe，只有连接池是替身。answer 决定就绪检查那条查询什么时候返回。 */
async function running(answer: () => Promise<void> = async () => {}) {
  const config = join(dir, "stop-request.json");
  const key = join(dir, "stop-audit.pem");
  await writeFile(
    config,
    JSON.stringify({
      integrations: [
        {
          id: "synthetic-stop",
          credentialSha256: createHash("sha256").update(credential).digest("hex"),
          tenantIds: ["tenant-a"],
          tools: ["demo_read"],
          issuers: [],
          serviceAccount: { tenantId: "tenant-a", userId: "synthetic-user", role: "requester" },
        },
      ],
      issuers: [],
      allowedHosts: ["127.0.0.1"],
      allowedOrigins: [],
      approvalBaseUrl: "http://127.0.0.1:8000/approve",
    }),
  );
  await writeFile(
    key,
    generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  const role = {
    active_role: "mortise_app",
    login_role: "mortise_app",
    superuser: false,
    bypass_rls: false,
  };
  let started = false;
  const state = { poolEnded: false };
  const pool = {
    on() {},
    async end() {
      state.poolEnded = true;
    },
    async query() {
      if (started) await answer();
      return { rows: [role] };
    },
  };
  const service = await startServe(
    {
      SERVER_CONFIG_FILE: config,
      SERVER_PORT: "0",
      SERVER_DEMO_ENABLED: "true",
      DATABASE_URL: "synthetic",
      AUDIT_SIGNING_KEY_FILE: key,
      AUDIT_SIGNING_KEY_ID: "synthetic-key",
    },
    () => pool as never,
  );
  started = true;
  const address = service.server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP address");
  const { port } = address;
  /** 裸连接：按原文发字节，收到的都攒进 text。自己从不主动断开。 */
  async function open(sent = "") {
    const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    const peer = { socket, text: "", ended: false };
    socket.on("data", (chunk) => (peer.text += chunk.toString()));
    socket.on("error", () => (peer.ended = true));
    socket.on("end", () => (peer.ended = true));
    await new Promise((resolve) => socket.once("connect", resolve));
    if (sent) socket.write(sent);
    return peer;
  }
  /** 停机要在界限内干净结束；没停下时返回文字，不等到 20 秒。 */
  const stops = (stopped: Promise<boolean>) =>
    Promise.race([stopped, delay(PROMPT, "界限内没停下")]);
  return { service, open, stops, state };
}
const get = (path: string) => `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`;
const answers = (text: string) => text.split("HTTP/1.1 200").length - 1;

test("02 验收 14 复现: 没有请求在处理的连接不拖住停机，不管它一个字节没发、只发了半个请求还是答完了在等", async () => {
  const { service, open, stops } = await running();
  const half = "GET /health/live HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Half: ";
  const peers = {
    一个字节没发: await open(),
    第一个请求只发了半个: await open(half),
    答完一个在等: await open(get("/health/live")),
    答完一个又发了半个: await open(get("/health/live")),
  };
  try {
    await expect.poll(() => answers(peers.答完一个在等.text), soon).toBe(1);
    // 没停机时答完不断开，同一条连接接着用。
    await delay(100);
    peers.答完一个在等.socket.write(get("/health/live"));
    await expect.poll(() => answers(peers.答完一个在等.text), soon).toBe(2);
    await expect.poll(() => answers(peers.答完一个又发了半个.text), soon).toBe(1);
    peers.答完一个又发了半个.socket.write(half);
    await delay(100);
    expect(await stops(service.stop())).toBe(true);
    for (const [message, peer] of Object.entries(peers))
      await expect.poll(() => peer.ended, { ...soon, message }).toBe(true);
  } finally {
    for (const { socket } of Object.values(peers)) socket.destroy();
    await service.stop();
  }
}, 40_000);

test("02 验收 14: 停机时正在处理的请求照样答完，再由服务端关连接，不等客户端", async () => {
  // 每个就绪检查都停在查询里，按到达的先后逐个放行。
  const held: (() => void)[] = [];
  const { service, open, stops, state } = await running(
    () => new Promise((resolve) => void held.push(resolve)),
  );
  const single = await open(get("/health/ready"));
  // 同一条连接连发两个：前一个马上答完，后一个还在处理。
  const queued = await open(get("/health/live") + get("/health/ready"));
  await expect.poll(() => held.length, soon).toBe(2);
  // 连发的两个都还在处理：前一个答完，不能把后一个的答复断掉。
  const both = await open(get("/health/ready") + get("/health/ready"));
  // 请求头和一半请求体到了就算在处理；参数不合格，要读完整个请求体才答得出 400。
  const body = JSON.stringify({ id: 1 });
  const upload = await open(
    `POST /api/v1/tools/demo_read HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${credential}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 3)}`,
  );
  const silent = await open();
  const peers = [single, queued, both, upload];
  try {
    await expect.poll(() => held.length, soon).toBe(4);
    await expect.poll(() => answers(queued.text), soon).toBe(1);
    await delay(100);
    const stopped = service.stop();
    await expect.poll(() => silent.ended, soon).toBe(true);
    expect(peers.map((peer) => peer.ended)).toEqual([false, false, false, false]);
    upload.socket.write(body.slice(3));
    await expect.poll(() => upload.text, soon).toMatch(/^HTTP\/1\.1 400 [\s\S]*"invalid_request"/);
    // 复用连接的客户端：收到一个答复就接着发下一个，不能靠它自己停。
    single.socket.on("data", () =>
      setTimeout(() => single.socket.writable && single.socket.write(get("/health/live")), 200),
    );
    for (const release of held.slice(0, 3)) release();
    await expect.poll(() => answers(both.text), soon).toBe(1);
    // 还有一个没答完：停机没结束，连接池也没关。
    expect(await Promise.race([stopped, delay(100, "还在等")])).toBe("还在等");
    expect(state.poolEnded).toBe(false);
    held[3]();
    expect(await stops(stopped)).toBe(true);
    await expect
      .poll(() => peers.map((peer) => peer.ended), soon)
      .toEqual([true, true, true, true]);
    expect([single, queued, both].map((peer) => answers(peer.text))).toEqual([1, 2, 2]);
  } finally {
    for (const release of held) release();
    for (const { socket } of [...peers, silent]) socket.destroy();
    await service.stop();
  }
}, 40_000);
