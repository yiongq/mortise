import { afterAll, beforeAll, expect, test } from "vitest";
import { createGovernance } from "../../packages/core/src/governance.js";
import { createOutboxWorker } from "../../packages/core/src/outbox.js";
import { createAdminPool, installForTest, Pool } from "../../packages/core/test/postgres.js";
import type { Connector, DeliveryOutcome } from "../../packages/core/src/types.js";
import { now, principal, signer } from "./approvals-fixture.js";
import { call } from "./governance-fixture.js";
import { enqueueFixture, outboxBusinessDdl } from "./outbox-fixture.js";

let installed: Awaited<ReturnType<typeof installForTest>>;
let admin: Pool;
let appPool: Pool;
let workerPool: Pool;
beforeAll(async () => {
  installed = await installForTest();
  admin = createAdminPool();
  appPool = new Pool({ ...installed.configs.mortise_app, max: 4 });
  workerPool = new Pool({ ...installed.configs.mortise_worker, max: 4 });
  await admin.query(outboxBusinessDdl);
});
afterAll(async () => {
  await appPool?.end();
  await workerPool?.end();
  if (admin) {
    await admin.query("DROP TABLE IF EXISTS public.gov_test_outbox_business");
    await admin.end();
  }
  await installed?.cleanup();
});

type Deliver = NonNullable<Connector["deliver"]>;
type Later = (payload: unknown) => DeliveryOutcome;
const SYSTEM = "outbox-test";
const message = (marker: string) => ({ system: SYSTEM, operation: "write", payload: { marker } });
const delivered = (response: unknown): DeliveryOutcome => ({ kind: "delivered", response });
const rejected = (): DeliveryOutcome => ({ kind: "rejected", message: "no", response: null });

/** A real core on Postgres. `inline` answers the delivery made right after the write commits. */
function setup(tenant: string, inline: Deliver, markers = ["only"], pool: Pool = appPool) {
  let behavior = inline;
  const f = enqueueFixture({
    messages: markers.map(message),
    deliver: (m, options) => behavior(m, options),
  });
  const app = createGovernance({
    pool,
    systems: [f.binding],
    signer,
    approvalBaseUrl: "/approvals",
    now: () => now,
    inlineDeliveryTimeoutMs: 50,
  });
  const p = principal(tenant);
  return {
    ...f,
    invoke: () => app.invoke(f.connector, p, call()),
    /** One round of the background worker, after the first retry delay (60 s) has passed. */
    async background(later: Later) {
      behavior = async (m) => later(m.payload);
      await createOutboxWorker({
        pool: workerPool,
        systems: [f.binding],
        signer,
        now: () => new Date(now.getTime() + 61_000),
      }).runOnce();
    },
  };
}
const inlineFails: Deliver = async () => {
  throw new Error("synthetic delivery failure");
};
const table = async (tenant: string, name: string) =>
  (
    await admin.query(`SELECT to_jsonb(t)::text AS row FROM mortise.${name} t WHERE tenant_id=$1`, [
      tenant,
    ])
  ).rows
    .map((item) => item.row as string)
    .sort();
const tables = async (tenant: string) => ({
  idempotency: await table(tenant, "idempotency_records"),
  outbox: await table(tenant, "outbox"),
  attempts: await table(tenant, "outbox_attempts"),
});
type Writes = Array<{ outboxId: string; system: string; status: string; response?: unknown }>;
async function first(s: ReturnType<typeof setup>) {
  const result = await s.invoke();
  if (result.kind !== "ok") throw new Error(`expected ok, got ${result.kind}`);
  return { ...result, writes: result.writes as Writes };
}
async function again(s: ReturnType<typeof setup>) {
  const result = await s.invoke();
  if (result.kind !== "replayed") throw new Error(`expected replayed, got ${result.kind}`);
  return { ...result, writes: result.writes as Writes };
}

test("fix-replay-delivery-status 验收 1、7: 复现：后台投成后同值再调看到已投递和回执，重放不写库", async () => {
  const tenant = "pg-replay-status-delivered";
  const s = setup(tenant, inlineFails);
  const ok = await first(s);
  const [{ outboxId }] = ok.writes as [Writes[number]];
  expect(ok.writes).toEqual([{ outboxId, system: SYSTEM, status: "queued" }]);
  await s.background(() => delivered({ id: "r1" }));

  const before = await tables(tenant);
  const replay = await again(s);
  expect(replay.data).toEqual(ok.data);
  expect(replay.firstSeenAt).toBe(now.toISOString());
  expect(replay.writes).toStrictEqual([
    { outboxId, system: SYSTEM, status: "delivered", response: { id: "r1" } },
  ]);
  expect(s.connector.execute).toHaveBeenCalledTimes(1);
  expect(s.deliver).toHaveBeenCalledTimes(2);

  expect(await tables(tenant)).toEqual(before);
  expect(before.idempotency).toHaveLength(1);
  expect(JSON.parse(before.idempotency[0]!).writes).toEqual([
    { outboxId, system: SYSTEM, status: "queued" },
  ]);
});

test("fix-replay-delivery-status 验收 2: 后台最终失败的看到失败，不带回执", async () => {
  const s = setup("pg-replay-status-failed", inlineFails);
  const [{ outboxId }] = (await first(s)).writes as [Writes[number]];
  await s.background(rejected);
  const [write] = (await again(s)).writes;
  expect(write).toStrictEqual({ outboxId, system: SYSTEM, status: "failed" });
  expect(write).not.toHaveProperty("response");
});

test("fix-replay-delivery-status 接口 3: 后台投成但回执为空的，不带 response 这个键", async () => {
  const s = setup("pg-replay-status-null-receipt", inlineFails);
  const [{ outboxId }] = (await first(s)).writes as [Writes[number]];
  await s.background(() => delivered(null));
  const [write] = (await again(s)).writes;
  expect(write).toStrictEqual({ outboxId, system: SYSTEM, status: "delivered" });
  expect(write).not.toHaveProperty("response");
});

test("fix-replay-delivery-status 验收 3: 后台还没投的仍是排队中", async () => {
  const s = setup("pg-replay-status-queued", inlineFails);
  const [{ outboxId }] = (await first(s)).writes as [Writes[number]];
  expect((await again(s)).writes).toStrictEqual([{ outboxId, system: SYSTEM, status: "queued" }]);
  expect(s.deliver).toHaveBeenCalledTimes(1);
});

test("fix-replay-delivery-status 验收 4: 当场投成的再调和第一次一样", async () => {
  const s = setup("pg-replay-status-inline", async () => delivered({ id: "r1" }));
  const ok = await first(s);
  expect(ok.writes).toMatchObject([{ status: "delivered", response: { id: "r1" } }]);
  expect((await again(s)).writes).toEqual(ok.writes);
});

test("fix-replay-delivery-status 验收 5: 后台投成的回执和当场投成的一样抹字段", async () => {
  const receipt = { id: "r1", secret: "s" };
  const inline = setup("pg-replay-status-mask-inline", async () => delivered(receipt));
  await first(inline);
  const late = setup("pg-replay-status-mask-late", inlineFails);
  await first(late);
  await late.background(() => delivered(receipt));

  const strip = (writes: Writes) =>
    writes.map((write) => ({
      system: write.system,
      status: write.status,
      response: write.response,
    }));
  const fromInline = strip((await again(inline)).writes);
  const fromLate = strip((await again(late)).writes);
  expect(fromLate).toEqual(fromInline);
  expect(fromLate).toEqual([{ system: SYSTEM, status: "delivered", response: { id: "r1" } }]);
  expect(JSON.stringify([fromInline, fromLate])).not.toContain('"s"');
});

test("fix-replay-delivery-status 验收 6: 多条投递各看各的状态，顺序不变", async () => {
  const s = setup("pg-replay-status-two", inlineFails, ["a", "b"]);
  const ok = await first(s);
  expect(ok.writes.map((write) => write.status)).toEqual(["queued", "queued"]);
  await s.background((payload) =>
    (payload as { marker: string }).marker === "a" ? delivered({ id: "ra" }) : rejected(),
  );
  const replay = await again(s);
  expect(replay.writes).toStrictEqual([
    {
      outboxId: ok.writes[0]!.outboxId,
      system: SYSTEM,
      status: "delivered",
      response: { id: "ra" },
    },
    { outboxId: ok.writes[1]!.outboxId, system: SYSTEM, status: "failed" },
  ]);
});

test("fix-replay-delivery-status 验收 6: 一条当场投成、一条后台投成，各对各的 outboxId", async () => {
  const s = setup(
    "pg-replay-status-mixed",
    async (m) => {
      if ((m.payload as { marker: string }).marker === "b") throw new Error("synthetic failure");
      return delivered({ id: "ra" });
    },
    ["a", "b"],
  );
  const ok = await first(s);
  expect(ok.writes.map((write) => write.status)).toEqual(["delivered", "queued"]);
  await s.background(() => delivered({ id: "rb" }));
  expect((await again(s)).writes).toStrictEqual([
    {
      outboxId: ok.writes[0]!.outboxId,
      system: SYSTEM,
      status: "delivered",
      response: { id: "ra" },
    },
    {
      outboxId: ok.writes[1]!.outboxId,
      system: SYSTEM,
      status: "delivered",
      response: { id: "rb" },
    },
  ]);
});

test("fix-replay-delivery-status 规矩 4: 重放查发件箱时只按自己记着的 outboxId 查", async () => {
  const pool = new Pool({ ...installed.configs.mortise_app, max: 1 });
  const seen: Array<{ text: string; values: unknown[] }> = [];
  type Client = { query: (text: string, values?: unknown[]) => unknown };
  const wrapped = new WeakSet<Client>();
  const connect = pool.connect.bind(pool) as unknown as () => Promise<Client>;
  pool.connect = (async () => {
    const client = await connect();
    if (wrapped.has(client)) return client;
    wrapped.add(client);
    const query = client.query.bind(client);
    client.query = (text, values) => {
      seen.push({ text: String(text), values: values ?? [] });
      return query(text, values);
    };
    return client;
  }) as never;
  try {
    const s = setup("pg-replay-status-scope", inlineFails, ["only"], pool);
    const [{ outboxId }] = (await first(s)).writes as [Writes[number]];
    await s.background(() => delivered({ id: "r1" }));
    seen.length = 0;
    await again(s);
    const onOutbox = seen.filter((query) => /mortise\.outbox\b/.test(query.text));
    expect(onOutbox).toHaveLength(1);
    expect(onOutbox[0]!.values).toContainEqual([outboxId]);
  } finally {
    await pool.end();
  }
});
