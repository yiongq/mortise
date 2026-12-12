import { generateKeyPairSync } from "node:crypto";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { createRfc3161Authority } from "../../packages/connectors/src/tsa.js";
import { createAnchorer, type TimestampAuthority } from "../../packages/core/src/anchor.js";
import { appendAudit, type AuditRecord } from "../../packages/core/src/audit-chain.js";
import { exportAudit, verifyAuditExport } from "../../packages/core/src/audit-export.js";
import { installForTest, Pool } from "../../packages/core/test/postgres.js";
import { createTestTsa } from "../../packages/core/test/tsa.js";
import { createTsaServer, decodeDer } from "../support/tsa-server.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let tsa: ReturnType<typeof createTestTsa>;
const keys = generateKeyPairSync("ed25519");
const signer = { keyId: "anchor-test", privateKey: keys.privateKey };
const pools: Pool[] = [];
const servers: Awaited<ReturnType<typeof createTsaServer>>[] = [];
const base = new Date("2026-11-12T00:00:00Z");
beforeAll(async () => {
  installed = await installForTest();
  tsa = createTestTsa();
});
beforeEach(async () => {
  await installed.pools.mortise_owner.query(
    "TRUNCATE mortise.audit_anchors, mortise.audit_heads, mortise.audit_records",
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(pools.splice(0).map((p) => p.end()));
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
afterAll(async () => {
  tsa?.close();
  await installed?.cleanup();
});
function worker(max = 2) {
  const pool = new Pool({ ...installed.configs.mortise_worker, max });
  pools.push(pool);
  return pool;
}
async function service(name: string, options: Parameters<typeof createTsaServer>[1] = {}) {
  const server = await createTsaServer(tsa, options);
  servers.push(server);
  return { server, authority: createRfc3161Authority({ name, url: server.url }) };
}
async function append(tenant: string, count = 1): Promise<AuditRecord> {
  const client = await installed.pools.mortise_app.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query(
      "SELECT set_config('app.tenant_id', $1, true), set_config('lock_timeout','5s',true)",
      [tenant],
    );
    let record!: AuditRecord;
    for (let i = 0; i < count; i++)
      record = await appendAudit(client, tenant, signer, { tool: "synthetic" });
    await client.query("COMMIT");
    return record;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
async function seed(tenant: string, record: AuditRecord, authority = "prior", createdAt = base) {
  const receipt = tsa.stamp(record.hash);
  await installed.pools.mortise_worker.query(
    "INSERT INTO mortise.audit_anchors (tenant_id, seq, head_hash, authority, response, gen_time, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [tenant, record.seq, record.hash, authority, receipt.response, receipt.genTime, createdAt],
  );
  return receipt;
}
async function rows() {
  return (
    await installed.pools.mortise_worker.query(
      "SELECT * FROM mortise.audit_anchors ORDER BY tenant_id, seq, authority",
    )
  ).rows;
}
async function waitUntil(check: () => boolean) {
  const deadline = performance.now() + 5000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("barrier timed out");
    await delay(5);
  }
}

test("01 验收 15: 按频率向每家盖戳，全失败补盖，闲置租户不盖，跨进程互斥且间隔 1.1 秒", async () => {
  const record = await append("A");
  const a = await service("one", { delayMs: 100 });
  const b = await service("two");
  const first = createAnchorer({
    pool: worker(),
    authorities: [a.authority, b.authority],
    now: () => base,
  });
  // Same named service in a separate process/pool must skip while the first owns its lock.
  const second = createAnchorer({
    pool: worker(),
    authorities: [a.authority],
    minIntervalMs: 0,
    now: () => base,
  });
  const running = first.runOnce();
  await waitUntil(() => a.server.requests.length === 1);
  const skipped = await second.runOnce();
  await running;
  expect(skipped).toEqual({ anchored: 0, pending: 1 });
  expect(a.server.requests).toHaveLength(1);
  const stored = await rows();
  expect(stored).toHaveLength(2);
  for (const [index, item] of [a, b].entries()) {
    const row = stored[index]!;
    expect(row).toMatchObject({
      tenant_id: "A",
      seq: "1",
      head_hash: record.hash,
      authority: item.authority.name,
      created_at: base,
    });
    expect(row.response).toEqual(item.server.requests[0]!.response);
    expect(row.gen_time.toISOString()).toBe(item.server.requests[0]!.genTime);
    const fields = decodeDer(item.server.requests[0]!.query)[0]!.children;
    expect(fields.map((n) => n.tag)).toEqual([2, 0x30, 2, 1]);
    expect(fields[1]!.children[0]!.children[0]!.body.toString("hex")).toBe("608648016503040201");
    expect(fields[1]!.children[1]!.body.toString("hex")).toBe(record.hash);
    expect(fields[3]!.body).toEqual(Buffer.from([255]));
  }
  expect(a.server.maxInflight).toBe(1);
  let text = "";
  const out = new Writable({
    write(chunk, _encoding, done) {
      text += chunk.toString();
      done();
    },
  });
  expect(await exportAudit(installed.pools.mortise_app, "A", out)).toEqual({
    records: 1,
    anchors: 2,
  });
  expect(
    await verifyAuditExport(text, {
      publicKeys: { [signer.keyId]: keys.publicKey },
      tsaCaFiles: [tsa.caFile],
      opensslBin: tsa.opensslBin,
    }),
  ).toMatchObject({ ok: true, anchors: 2, unanchoredTail: 0 });
});

test("01 验收 15: 对方释放后立刻重跑，跨进程最后一次与下一次请求隔满 1.1 秒", async () => {
  await append("A");
  const { authority, server } = await service("handoff", { httpStatus: 500, delayMs: 80 });
  const first = createAnchorer({ pool: worker(), authorities: [authority] });
  const second = createAnchorer({ pool: worker(), authorities: [authority] });
  const running = first.runOnce();
  await waitUntil(() => server.requests.length === 1);
  const skipped = await second.runOnce();
  await running;
  expect(skipped).toEqual({ anchored: 0, pending: 1 });
  expect(server.requests).toHaveLength(1);
  server.options.httpStatus = 200;
  expect(await second.runOnce()).toEqual({ anchored: 1, pending: 0 });
  expect(server.requests[1]!.arrived - server.requests[0]!.ended!).toBeGreaterThanOrEqual(1100);
  expect(server.maxInflight).toBe(1);
  expect(await rows()).toHaveLength(1);
});

test("01 验收 15: 一家失败一家成功算锚定成功且不补失败服务", async () => {
  await append("A");
  const failed = await service("failed", { httpStatus: 500 });
  const good = await service("good");
  const anchorer = createAnchorer({
    pool: worker(),
    authorities: [failed.authority, good.authority],
  });
  expect(await anchorer.runOnce()).toEqual({ anchored: 1, pending: 0 });
  expect((await rows()).map((r) => r.authority)).toEqual(["good"]);
  expect(await anchorer.runOnce()).toEqual({ anchored: 0, pending: 0 });
  expect(failed.server.requests).toHaveLength(1);
  expect(good.server.requests).toHaveLength(1);
});

test("01 验收 15: 全部失败不存回执，下一轮补盖", async () => {
  await append("A");
  const a = await service("a", { httpStatus: 500 });
  const b = await service("b", { status: 2 });
  const anchorer = createAnchorer({ pool: worker(), authorities: [a.authority, b.authority] });
  expect(await anchorer.runOnce()).toEqual({ anchored: 0, pending: 1 });
  expect(await rows()).toHaveLength(0);
  a.server.options.httpStatus = 200;
  b.server.options.status = undefined;
  expect(await anchorer.runOnce()).toEqual({ anchored: 1, pending: 0 });
  expect(await rows()).toHaveLength(2);
});

test("01 验收 15: 没有新记录的租户连续 24 小时不盖", async () => {
  const record = await append("idle");
  await seed("idle", record);
  const { authority, server } = await service("idle-tsa");
  let time = base.getTime();
  const anchorer = createAnchorer({
    pool: worker(),
    authorities: [authority],
    now: () => new Date(time),
  });
  for (let hour = 1; hour <= 24; hour++) {
    time = base.getTime() + hour * 3_600_000;
    expect(await anchorer.runOnce()).toEqual({ anchored: 0, pending: 0 });
  }
  expect(server.requests).toHaveLength(0);
  expect(
    (await installed.pools.mortise_worker.query("SELECT seq FROM mortise.audit_heads")).rows,
  ).toEqual([{ seq: "1" }]);
});

test("01 验收 15: 频率同时不足不盖，满 1 小时或满 1000 条分别盖", async () => {
  await seed("hour", await append("hour"));
  await seed("count", await append("count"));
  await append("hour");
  await append("count", 999);
  const { authority, server } = await service("frequency");
  let time = base.getTime() + 3_600_000 - 1;
  const anchorer = createAnchorer({
    pool: worker(),
    authorities: [authority],
    now: () => new Date(time),
  });
  expect(await anchorer.runOnce()).toEqual({ anchored: 0, pending: 0 });
  expect(server.requests).toHaveLength(0);
  await append("count");
  expect(await anchorer.runOnce()).toEqual({ anchored: 1, pending: 0 });
  expect((await rows()).filter((r) => r.authority === "frequency").map((r) => r.tenant_id)).toEqual(
    ["count"],
  );
  time++;
  expect(await anchorer.runOnce()).toEqual({ anchored: 1, pending: 0 });
  expect((await rows()).filter((r) => r.authority === "frequency").map((r) => r.tenant_id)).toEqual(
    ["count", "hour"],
  );
  expect(
    (await rows()).find((r) => r.tenant_id === "hour" && r.authority === "frequency")!.created_at,
  ).toEqual(new Date(time));
});

test("01 验收 15: 同一链头的重复回执被丢掉而不报错", async () => {
  const record = await append("duplicate");
  let original: Awaited<ReturnType<typeof seed>>;
  const authority: TimestampAuthority = {
    name: "duplicate-tsa",
    async stamp(digest) {
      // Another writer wins after candidate selection, before this request's receipt is inserted.
      original = await seed("duplicate", record, this.name);
      return tsa.stamp(Buffer.from(digest).toString("hex"));
    },
  };
  expect(await createAnchorer({ pool: worker(), authorities: [authority] }).runOnce()).toEqual({
    anchored: 1,
    pending: 0,
  });
  const stored = await rows();
  expect(stored).toHaveLength(1);
  expect(stored[0]!.response).toEqual(original!.response);
});

test("01 验收 15: 同家服务请求结束至下次发出至少 1.1 秒，单连接且外部请求不占事务", async () => {
  await append("A");
  await append("B");
  const pool = worker(1);
  const { authority, server } = await service("gap", { delayMs: 100 });
  const client = await pool.connect();
  await client.query("SET statement_timeout = '2s'");
  await client.query("SET default_transaction_isolation = 'repeatable read'");
  await client.query("SET lock_timeout = '2s'");
  const pid = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  client.release();
  const connect = vi.spyOn(pool, "connect");
  const states: unknown[] = [];
  const originalQuery = client.query.bind(client);
  vi.spyOn(client, "query").mockImplementation((async (
    ...args: Parameters<typeof client.query>
  ) => {
    if (
      typeof args[0] === "string" &&
      (args[0].includes("SELECT h.tenant_id") ||
        args[0].includes("INSERT INTO mortise.audit_anchors"))
    ) {
      states.push(
        (
          await originalQuery(
            "SELECT current_setting('transaction_isolation') AS isolation, current_setting('lock_timeout') AS timeout, current_setting('transaction_read_only') AS ro",
          )
        ).rows[0],
      );
    }
    return originalQuery(...args);
  }) as typeof client.query);
  const inspected: TimestampAuthority = {
    name: authority.name,
    async stamp(digest) {
      const activity = await installed.pools.mortise_worker.query(
        "SELECT state, xact_start FROM pg_stat_activity WHERE pid = $1",
        [pid],
      );
      expect(activity.rows[0]).toEqual({ state: "idle", xact_start: null });
      return authority.stamp(digest);
    },
  };
  expect(await createAnchorer({ pool, authorities: [inspected] }).runOnce()).toEqual({
    anchored: 2,
    pending: 0,
  });
  expect(connect).toHaveBeenCalledTimes(1);
  expect(states).toEqual([
    { isolation: "read committed", timeout: "5s", ro: "on" },
    { isolation: "read committed", timeout: "5s", ro: "off" },
    { isolation: "read committed", timeout: "5s", ro: "off" },
  ]);
  expect(server.requests).toHaveLength(2);
  expect(server.requests[1]!.arrived - server.requests[0]!.ended!).toBeGreaterThanOrEqual(1100);
  expect((await pool.query("SHOW statement_timeout")).rows[0]!.statement_timeout).toBe("0");
  expect(
    (await pool.query("SELECT current_setting('app.tenant_id',true) AS tenant")).rows[0]!.tenant ??
      "",
  ).toBe("");
});

test("01 验收 15: SQL 故障销毁持锁连接并可在下一轮恢复", async () => {
  await append("A");
  const pool = worker(1);
  const client = await pool.connect();
  client.release();
  const original = client.query.bind(client);
  const query = vi.spyOn(client, "query");
  query.mockImplementation(((...args: Parameters<typeof client.query>) => {
    if (typeof args[0] === "string" && args[0].includes("INSERT INTO mortise.audit_anchors"))
      return Promise.reject(new Error("injected insert failure"));
    return original(...args);
  }) as typeof client.query);
  const { authority } = await service("recover");
  await expect(createAnchorer({ pool, authorities: [authority] }).runOnce()).rejects.toThrow(
    "injected insert failure",
  );
  expect(pool.totalCount).toBe(0);
  expect(await rows()).toHaveLength(0);
  query.mockRestore();
  expect(await createAnchorer({ pool: worker(), authorities: [authority] }).runOnce()).toEqual({
    anchored: 1,
    pending: 0,
  });
});

test("01 验收 15: 请求期间真实断连不产生未处理异常，销毁连接并停止后续请求", async () => {
  await append("A");
  await append("B");
  const pool = worker(1);
  const client = await pool.connect();
  const pid = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  client.release();
  let calls = 0;
  const authority: TimestampAuthority = {
    name: "disconnected",
    async stamp(digest) {
      calls++;
      await installed.pools.mortise_worker.query("SELECT pg_terminate_backend($1)", [pid]);
      await delay(50);
      return tsa.stamp(Buffer.from(digest).toString("hex"));
    },
  };
  await expect(createAnchorer({ pool, authorities: [authority] }).runOnce()).rejects.toThrow();
  expect(calls).toBe(1);
  expect(pool.totalCount).toBe(0);
  expect(await rows()).toHaveLength(0);
});

test("01 验收 15: RESET ALL 失败销毁连接", async () => {
  const pool = worker(1);
  const client = await pool.connect();
  client.release();
  const original = client.query.bind(client);
  vi.spyOn(client, "query").mockImplementation(((...args: Parameters<typeof client.query>) => {
    if (args[0] === "RESET ALL") return Promise.reject(new Error("injected reset failure"));
    return original(...args);
  }) as typeof client.query);
  expect(await createAnchorer({ pool, authorities: [] }).runOnce()).toEqual({
    anchored: 0,
    pending: 0,
  });
  expect(pool.totalCount).toBe(0);
});

test("01 验收 15: 跨服务取最大 seq 和 created_at，支持配置频率", async () => {
  const first = await append("A");
  await seed("A", first, "old", base);
  const second = await append("A");
  await seed("A", second, "new", new Date(base.getTime() + 10_000));
  await append("A");
  let time = base.getTime() + 60_000;
  const { server, authority } = await service("configured");
  const anchorer = createAnchorer({
    pool: worker(),
    authorities: [authority],
    minIntervalMs: 60_000,
    maxRecords: 2,
    now: () => new Date(time),
  });
  expect(await anchorer.runOnce()).toEqual({ anchored: 0, pending: 0 });
  expect(server.requests).toHaveLength(0);
  time += 10_000;
  expect(await anchorer.runOnce()).toEqual({ anchored: 1, pending: 0 });
  expect((await rows()).filter((r) => r.authority === "configured")).toHaveLength(1);
});

test("01 验收 15: 自定义 maxRecords 在时间不推进时独立触发", async () => {
  await seed("A", await append("A"));
  await append("A", 2);
  const { authority, server } = await service("custom-count");
  expect(
    await createAnchorer({
      pool: worker(),
      authorities: [authority],
      maxRecords: 2,
      now: () => base,
    }).runOnce(),
  ).toEqual({ anchored: 1, pending: 0 });
  expect(server.requests).toHaveLength(1);
});

test("01 验收 15: 不同服务的锁独立且在另一服务请求在途时能盖戳", async () => {
  await append("A");
  let enter!: () => void;
  let finish!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const a: TimestampAuthority = {
    name: "independent-A",
    async stamp(digest) {
      enter();
      await hold;
      return tsa.stamp(Buffer.from(digest).toString("hex"));
    },
  };
  const { authority: b, server } = await service("independent-B");
  const first = createAnchorer({ pool: worker(), authorities: [a] }).runOnce();
  try {
    await entered;
    expect(await createAnchorer({ pool: worker(), authorities: [b] }).runOnce()).toEqual({
      anchored: 1,
      pending: 0,
    });
    expect(server.requests).toHaveLength(1);
  } finally {
    finish();
    await first;
  }
});

test("01 验收 15: 请求失败同时真实断连时停止第二个租户请求并抛错", async () => {
  await append("A");
  await append("B");
  const pool = worker(1);
  const client = await pool.connect();
  const pid = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  client.release();
  let calls = 0;
  const authority: TimestampAuthority = {
    name: "failed-disconnected",
    async stamp() {
      calls++;
      if (calls === 1) {
        const disconnected = new Promise<void>((resolve) => client.once("error", () => resolve()));
        await installed.pools.mortise_worker.query("SELECT pg_terminate_backend($1)", [pid]);
        await disconnected;
      }
      throw new Error("synthetic TSA failure");
    },
  };
  await expect(createAnchorer({ pool, authorities: [authority] }).runOnce()).rejects.toThrow();
  expect(calls).toBe(1);
  expect(pool.totalCount).toBe(0);
  expect(await rows()).toHaveLength(0);
});

test("01 验收 15: 三条记录的链锚定最新 seq 和对应 hash", async () => {
  const head = await append("A", 3);
  const { authority } = await service("latest-head");
  expect(await createAnchorer({ pool: worker(), authorities: [authority] }).runOnce()).toEqual({
    anchored: 1,
    pending: 0,
  });
  expect(await rows()).toEqual([
    expect.objectContaining({ tenant_id: "A", seq: String(head.seq), head_hash: head.hash }),
  ]);
  expect(head.seq).toBe(3);
});
