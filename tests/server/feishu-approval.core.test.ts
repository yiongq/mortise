import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  createFeishuApprovalBridge,
  feishuTaskId,
  type SyncInstance,
  taskContext,
  taskSignature,
} from "../../packages/connectors/src/feishu-approval.js";
import { createFailedDeliveryReader } from "../../packages/core/src/failed-delivery.js";
import { createGovernance, loadRbacConfig } from "../../packages/core/src/governance.js";
import { createOutboxWorker } from "../../packages/core/src/outbox.js";
import { withTenantTx } from "../../packages/core/src/tenant-tx.js";
import type {
  Connector,
  OutboxDelivery,
  Principal,
  ToolResult,
} from "../../packages/core/src/types.js";
import { createTestDatabase } from "../../packages/core/test/pglite.js";
import { checkFeishuApproval } from "../../packages/server/src/feishu-approval-config.js";
import {
  CALLBACK_UNUSABLE,
  createApprovalSync,
  createFeishuCallback,
} from "../../packages/server/src/feishu-approval.js";
import { createHttpApp } from "../../packages/server/src/http.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { signer } from "../core/approvals-fixture.js";
import {
  approvalOk,
  createFakeFeishu,
  failure,
  type FakeRequest,
  gate,
  hang,
  json,
  sealedCallback,
} from "../support/fake-feishu.js";

vi.setConfig({ testTimeout: 30_000 });

const SECRET = "MARK-app-secret-5b1c";
const CALLBACK_TOKEN = "MARK-callback-token-0123456789abcdef0123";
const CALLBACK_KEY = "MARK-callback-key-0123456789abcdef012345";
const CONTEXT_KEY = "MARK-context-key-0123456789abcdef0123456";
const FEISHU_TOKEN = "MARK-feishu-token-77aa";
const MASKED = "MARK-masked-phone-13800138000";
const ENV = {
  FEISHU_APP_SECRET: SECRET,
  FEISHU_APPROVAL_CALLBACK_TOKEN: CALLBACK_TOKEN,
  FEISHU_APPROVAL_CALLBACK_KEY: CALLBACK_KEY,
  FEISHU_APPROVAL_CONTEXT_KEY: CONTEXT_KEY,
};
const ISSUER = "https://idp.example";
const INITIATOR = actorUserId(ISSUER, "MARK-initiator");
const BOSS = actorUserId(ISSUER, "boss");
const APPROVAL_CODE = "90936C76-7D89-4913-9440-46E4E96EFAD0";
const BASE = "https://example.test/approvals";
const T = "t1";

const rbac = loadRbacConfig({
  roles: {
    requester: { tools: ["s_write"], approval: ["s_write"], mask: ["phone"] },
    supervisor: { tools: [], approver: true },
    viewer: { tools: [] },
  },
});

let closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers) await close();
  closers = [];
});

// 只复用迁移后的空库快照，每个场景独立加载和关闭，不共享连接或业务数据。
let emptyDatabase: Blob | undefined;
async function setup(o: { pageOnly?: boolean } = {}) {
  const db = await createTestDatabase(emptyDatabase);
  closers.push(() => db.close());
  emptyDatabase ??= await db.snapshot();
  const execute = vi.fn<Connector["execute"]>(async () => ({ data: { done: true } }));
  const connector: Connector = {
    system: "S",
    tools: () => [
      {
        name: "s_write",
        description: "写",
        input: z.strictObject({
          title: z.string().optional(),
          phone: z.string().optional(),
          n: z.string().optional(),
        }),
        output: z.unknown(),
        effect: "write",
      },
    ],
    execute,
  };
  const systems = [{ connector, rbac }];
  const person = (feishuUserId: string, sub: string, role: string) => ({
    tenant: T,
    feishuUserId,
    issuer: ISSUER,
    sub,
    roles: { S: role },
  });
  const checked = checkFeishuApproval(
    {
      appId: "cli_ab9825286fb89c1b",
      approvalCode: APPROVAL_CODE,
      approvers: [
        person("fu_init", "MARK-initiator", "supervisor"),
        person("fu_boss", "boss", "supervisor"),
        person("fu_view", "viewer", "viewer"),
      ],
      ...(o.pageOnly ? { pageOnly: [{ system: "S", tool: "s_write" }] } : {}),
    },
    new Map([["S", rbac]]),
    (path, reason) => `${path.join(".")}: ${reason}`,
  );
  const config = checked.config!;
  const governance = createGovernance({
    pool: db.pool,
    systems,
    signer,
    approvalBaseUrl: BASE,
    approvalTtlMs: 3_600_000,
    approvalSync: createApprovalSync({ config, systems, approvalBaseUrl: BASE }),
  });
  const fake = createFakeFeishu();
  fake.onToken(() => json({ code: 0, access_token: FEISHU_TOKEN, expires_in: 7200 }));
  // Like Feishu (E3): a sync with a smaller update_time than the last one is dropped.
  const instances = new Map<string, { status: string; update: number }>();
  const feishuApi = (request: FakeRequest): Response => {
    if (request.url.endsWith("/external_instances")) {
      const body = JSON.parse(request.body);
      const last = instances.get(body.instance_id);
      if (!last || Number(body.update_time) >= last.update)
        instances.set(body.instance_id, { status: body.status, update: Number(body.update_time) });
    }
    return approvalOk({ message_id: "om_x" });
  };
  fake.onApi(feishuApi);
  const bridge = createFeishuApprovalBridge({
    appId: config.appId,
    approvalCode: APPROVAL_CODE,
    env: ENV,
    fetch: fake.fetch,
  });
  const app = createHttpApp({
    config: {
      integrations: [],
      issuers: [],
      allowedHosts: ["example.test"],
      allowedOrigins: [],
      approvalBaseUrl: BASE,
    },
    connectors: [connector],
    governance,
    approvals: governance,
    feishuCallback: createFeishuCallback({
      readCallback: bridge.readCallback,
      config,
      contextKey: CONTEXT_KEY,
      approvals: governance,
    }),
  });
  const initiator: Principal = { tenantId: T, userId: INITIATOR, role: "requester", via: "test" };
  const invoke = (args: Record<string, unknown> = { title: "换轴承" }): Promise<ToolResult> =>
    governance.invoke(connector, initiator, { tool: "s_write", args, traceId: "trace" });
  const pending = async (args?: Record<string, unknown>) => {
    const r = await invoke(args);
    if (r.kind !== "pending") throw new Error(`expected pending, got ${r.kind}`);
    return r.approvalId;
  };
  async function runWorker(
    o: {
      at?: Date;
      retry?: { firstDelayMs: number; maxDelayMs: number; maxAttempts: number };
      leaseMs?: number;
    } = {},
  ) {
    await db.pool.query("SET ROLE mortise_worker");
    try {
      const worker = createOutboxWorker({
        pool: db.pool,
        systems,
        signer,
        operations: bridge.operations,
        now: () => o.at ?? new Date(),
        ...(o.retry ? { retry: o.retry } : {}),
        ...(o.leaseMs ? { leaseMs: o.leaseMs } : {}),
      });
      return await worker.runOnce();
    } finally {
      await db.pool.query("SET ROLE mortise_app");
    }
  }
  const callback = async (fields: Record<string, unknown> | Uint8Array | string) => {
    const body = fields instanceof Uint8Array ? fields : sealedCallback(CALLBACK_KEY, fields);
    const response = await app.request(`https://example.test/feishu/approval/callback`, {
      method: "POST",
      headers: { host: "example.test", "content-type": "application/json" },
      body: Buffer.from(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const ctx = (
    approvalId: string,
    who: string,
    o: { key?: string; task?: string; signer?: string } = {},
  ) => {
    const taskId = o.task ?? feishuTaskId(approvalId, who);
    return taskContext({
      tenantId: T,
      approvalId,
      taskId,
      signature: taskSignature(o.key ?? CONTEXT_KEY, {
        tenantId: T,
        approvalId,
        taskId,
        feishuUserId: o.signer ?? who,
      }),
    });
  };
  const card = (
    approvalId: string,
    who: string,
    action = "APPROVE",
    over: Record<string, unknown> = {},
  ) => ({
    action_type: action,
    user_id: who,
    action_context: ctx(approvalId, who),
    token: CALLBACK_TOKEN,
    ...over,
  });
  const status = async (id: string) =>
    (
      await withTenantTx(db.pool, T, (c) =>
        c.query("SELECT status FROM mortise.approvals WHERE id = $1", [id]),
      )
    ).rows[0]?.status;
  const audit = async () =>
    (
      await withTenantTx(db.pool, T, (c) =>
        c.query("SELECT event FROM mortise.audit_records ORDER BY seq"),
      )
    ).rows.map((r) => r.event as Record<string, unknown>);
  const instanceCalls = () =>
    fake
      .calls()
      .filter((r) => r.url.endsWith("/external_instances"))
      .map((r) => JSON.parse(r.body));
  const messageCalls = () =>
    fake
      .calls()
      .filter((r) => r.url.endsWith("/message/send"))
      .map((r) => JSON.parse(r.body));
  return {
    db,
    fake,
    bridge,
    governance,
    execute,
    invoke,
    pending,
    runWorker,
    callback,
    ctx,
    card,
    status,
    audit,
    instanceCalls,
    messageCalls,
    instances,
    feishuApi,
  };
}

test("feishu-approval 验收 1: 新待批单同步成待办并发卡片", async () => {
  const s = await setup();
  const started = performance.now();
  const id = await s.pending({ title: "换轴承", phone: MASKED });
  expect(performance.now() - started).toBeLessThan(1000);
  expect(s.fake.requests).toEqual([]);
  await s.runWorker();
  const [sync, ...more] = s.instanceCalls();
  expect(more).toEqual([]);
  expect(sync).toMatchObject({
    instance_id: id,
    status: "PENDING",
    display_method: "SIDEBAR",
    user_name: "@i18n@initiator",
    links: { pc_link: `${BASE}/${id}`, mobile_link: `${BASE}/${id}` },
  });
  expect(sync).not.toHaveProperty("user_id");
  expect(sync.task_list).toHaveLength(1);
  expect(sync.task_list[0]).toMatchObject({
    user_id: "fu_boss",
    action_configs: [
      { action_type: "APPROVE", is_need_reason: false },
      { action_type: "REJECT", is_need_reason: false },
    ],
    action_context: s.ctx(id, "fu_boss"),
  });
  const messages = s.messageCalls();
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({
    template_id: "1028",
    user_id: "fu_boss",
    action_callback: {
      action_callback_url: "https://example.test/feishu/approval/callback",
      action_callback_token: CALLBACK_TOKEN,
      action_context: s.ctx(id, "fu_boss"),
    },
  });
  expect(JSON.stringify(s.fake.calls())).not.toContain(MASKED);
});

test("feishu-approval 验收 6: 回调同意后执行（卡片形状和待办形状）", async () => {
  const s = await setup();
  for (const shape of ["card", "todo"] as const) {
    const args = { title: shape };
    const id = await s.pending(args);
    const fields =
      shape === "card"
        ? JSON.stringify(s.card(id, "fu_boss")).replace(/}$/, ',"message_id":7449813216187891732}')
        : s.card(id, "fu_boss", "APPROVE", {
            approval_code: APPROVAL_CODE,
            instance_id: id,
            task_id: feishuTaskId(id, "fu_boss"),
          });
    expect(await s.callback(fields)).toEqual({ status: 200, body: { code: 0 } });
    expect(await s.status(id)).toBe("approved");
    const decision = (await s.audit()).find(
      (e) => e.kind === "approval_decision" && e.approval_id === id,
    );
    expect(decision).toMatchObject({ approver_id: BOSS, decision: "approved" });
    expect((await s.invoke(args)).kind).toBe("ok");
  }
  expect(s.execute).toHaveBeenCalledTimes(2);
});

// approval-decision-channel: with the REST decision route gone and token sessions read-only, the
// Feishu callback is still one of the two ways to decide.
test("approval-decision-channel 验收 9: 飞书回调照旧能批", async () => {
  const s = await setup();
  const args = { title: "approval-decision-channel" };
  const id = await s.pending(args);
  expect(await s.callback(s.card(id, "fu_boss"))).toEqual({ status: 200, body: { code: 0 } });
  expect(await s.status(id)).toBe("approved");
  const decisions = (await s.audit()).filter(
    (e) => e.kind === "approval_decision" && e.approval_id === id,
  );
  expect(decisions).toHaveLength(1);
  expect(decisions[0]).toMatchObject({ approver_id: BOSS, decision: "approved" });
  expect((await s.invoke(args)).kind).toBe("ok");
  expect(s.execute).toHaveBeenCalledTimes(1);
});

test("feishu-approval 验收 7: 回调拒绝", async () => {
  const s = await setup();
  const id = await s.pending();
  expect(await s.callback(s.card(id, "fu_boss", "REJECT"))).toEqual({
    status: 200,
    body: { code: 0 },
  });
  expect(await s.status(id)).toBe("denied");
  expect(await s.invoke()).toMatchObject({ kind: "refusal", reason: "approval_denied" });
  expect(s.execute).not.toHaveBeenCalled();
});

test("feishu-approval 验收 8、27: 不合格的回调不改状态，签名验过前报错一致", async () => {
  const s = await setup();
  const id = await s.pending({ n: "1" });
  const other = await s.pending({ n: "2" });
  const bossTask = feishuTaskId(id, "fu_boss");
  const sealed = (fields: Record<string, unknown>) => sealedCallback(CALLBACK_KEY, fields);
  const before: [string, Uint8Array | Record<string, unknown>][] = [
    ["口令错", s.card(id, "fu_boss", "APPROVE", { token: "wrong" })],
    ["密钥错", sealedCallback("another-key-0123456789abcdef012345", s.card(id, "fu_boss"))],
    ["没加密", new TextEncoder().encode(JSON.stringify(s.card(id, "fu_boss")))],
    ["超过 64 KiB", sealed(s.card(id, "fu_boss", "APPROVE", { pad: "x".repeat(70_000) }))],
    [
      "approval_code 不对",
      s.card(id, "fu_boss", "APPROVE", {
        approval_code: "OTHER",
        instance_id: id,
        task_id: bossTask,
      }),
    ],
    [
      "instance_id 不一致",
      s.card(id, "fu_boss", "APPROVE", {
        approval_code: APPROVAL_CODE,
        instance_id: other,
        task_id: bossTask,
      }),
    ],
    [
      "task_id 不一致",
      s.card(id, "fu_boss", "APPROVE", {
        approval_code: APPROVAL_CODE,
        instance_id: id,
        task_id: feishuTaskId(id, "fu_view"),
      }),
    ],
    ["action_context 格式不对", s.card(id, "fu_boss", "APPROVE", { action_context: "v1.x" })],
    ["action_context 缺失", s.card(id, "fu_boss", "APPROVE", { action_context: undefined })],
    ["名单外的 user_id", s.card(id, "fu_stranger")],
    [
      "任务编号是别人的",
      s.card(id, "fu_boss", "APPROVE", {
        action_context: s.ctx(id, "fu_boss", { task: feishuTaskId(id, "fu_init") }),
      }),
    ],
    [
      "单号换成另一张存在的待批单",
      s.card(id, "fu_boss", "APPROVE", { action_context: s.ctx(id, "fu_boss").replace(id, other) }),
    ],
    [
      "别人的签名",
      s.card(id, "fu_boss", "APPROVE", {
        action_context: s.ctx(id, "fu_boss", { signer: "fu_init" }),
      }),
    ],
    [
      "别的签名密钥",
      s.card(id, "fu_boss", "APPROVE", {
        action_context: s.ctx(id, "fu_boss", { key: "x".repeat(32) }),
      }),
    ],
  ];
  const messages = new Set<unknown>();
  for (const [name, fields] of before) {
    const answer = await s.callback(fields);
    expect(answer.status, name).toBe(400);
    expect(answer.body, name).toEqual({ message: CALLBACK_UNUSABLE, without_prefix: true });
    messages.add(answer.body.message);
  }
  expect(messages.size).toBe(1);
  const missing = "0193f6a0-0000-7000-8000-00000000dead";
  const after: [string, Record<string, unknown>, string][] = [
    ["单号不存在", s.card(missing, "fu_boss"), "你不能批这张单"],
    ["在 S 没审批权", s.card(id, "fu_view"), "你不能批这张单"],
    ["操作人是发起人", s.card(id, "fu_init"), "你不能批这张单"],
  ];
  for (const [name, fields, message] of after)
    expect(await s.callback(fields), name).toEqual({
      status: 400,
      body: { message, without_prefix: true },
    });
  expect(await s.status(id)).toBe("pending");
  expect(await s.status(other)).toBe("pending");
  // Expired.
  await withTenantTx(s.db.pool, T, (c) =>
    c.query("UPDATE mortise.approvals SET expires_at = now() - interval '1 second' WHERE id = $1", [
      id,
    ]),
  );
  expect(await s.callback(s.card(id, "fu_boss"))).toEqual({
    status: 400,
    body: { message: "这张单已经过期了", without_prefix: true },
  });
  expect((await s.audit()).filter((e) => e.kind === "approval_decision")).toEqual([]);
});

test("feishu-approval 验收 9: 重放的回调不改状态", async () => {
  const s = await setup();
  const id = await s.pending();
  const body = sealedCallback(CALLBACK_KEY, s.card(id, "fu_boss"));
  expect((await s.callback(body)).status).toBe(200);
  const audit = await s.audit();
  expect(await s.callback(body)).toEqual({
    status: 400,
    body: { message: "这张单已经处理过了", without_prefix: true },
  });
  expect(await s.audit()).toEqual(audit);
  expect(await s.status(id)).toBe("approved");
});

test("feishu-approval 验收 10: 决定后同步结果、过期不再同步", async () => {
  const s = await setup();
  const web = await s.pending({ n: "web" });
  const viaFeishu = await s.pending({ n: "feishu" });
  const rejected = await s.pending({ n: "reject" });
  await s.runWorker();
  const sent = s.fake.calls().length;
  expect(
    (
      await s.governance.decide(
        { tenantId: T, userId: BOSS, role: "", rolesBySystem: { S: "supervisor" }, via: "web" },
        web,
        "approved",
      )
    ).kind,
  ).toBe("decided");
  expect((await s.callback(s.card(viaFeishu, "fu_boss"))).status).toBe(200);
  expect((await s.callback(s.card(rejected, "fu_boss", "REJECT"))).status).toBe(200);
  await s.runWorker();
  const results = s.instanceCalls().slice(-3);
  expect(s.fake.calls()).toHaveLength(sent + 3);
  for (const [id, status] of [
    [web, "APPROVED"],
    [viaFeishu, "APPROVED"],
    [rejected, "REJECTED"],
  ] as const) {
    const result = results.find((r) => r.instance_id === id);
    expect(result, id).toMatchObject({ status });
    expect(
      result.task_list.map((t: { user_id: string; status: string }) => [t.user_id, t.status]),
    ).toEqual([["fu_boss", status]]);
  }
  // Past expiry plus the grace period nothing more is sent, approved or denied.
  await withTenantTx(s.db.pool, T, (c) =>
    c.query("UPDATE mortise.approvals SET expires_at = now() - interval '2 minutes'"),
  );
  await s.runWorker({ at: new Date(Date.now() + 2 * 3_600_000) });
  expect(s.fake.calls()).toHaveLength(sent + 3);
});

test("feishu-approval 验收 11: 过期同步成已终止", async () => {
  const s = await setup();
  const id = await s.pending();
  await s.runWorker();
  await withTenantTx(s.db.pool, T, (c) =>
    c.query(
      "UPDATE mortise.approvals SET expires_at = now() - interval '30 seconds' WHERE id = $1",
      [id],
    ),
  );
  await s.runWorker({ at: new Date(Date.now() + 2 * 3_600_000) });
  expect(s.instanceCalls().map((b) => b.status)).toEqual(["PENDING"]);
  await withTenantTx(s.db.pool, T, (c) =>
    c.query(
      "UPDATE mortise.approvals SET expires_at = now() - interval '61 seconds' WHERE id = $1",
      [id],
    ),
  );
  await s.runWorker({ at: new Date(Date.now() + 2 * 3_600_000) });
  const last = s.instanceCalls().at(-1);
  expect(last).toMatchObject({ status: "TERMINATED" });
  expect(last.task_list.every((t: { status: string }) => t.status === "DONE")).toBe(true);
});

test("feishu-approval 验收 12: 一时失败重试、明确失败进失败页", async () => {
  const s = await setup();
  const answers = [() => failure(99991400, { status: 429 }), () => json({}, { status: 500 }), hang];
  let opens = 0;
  s.fake.onApi((request) => {
    if (request.url.endsWith("/external_instances") && opens < answers.length)
      return answers[opens++]!(request);
    if (request.url.endsWith("/message/send") && opens < answers.length)
      return failure(99991400, { status: 429 });
    return s.feishuApi(request);
  });
  const id = await s.pending();
  const retry = { firstDelayMs: 1, maxDelayMs: 1, maxAttempts: 10 };
  let at = Date.now();
  for (let round = 0; round < 6; round++) {
    at += 10_000;
    await s.runWorker({ at: new Date(at), retry, leaseMs: 400 });
  }
  expect(s.instances.get(id)?.status).toBe("PENDING");
  const uuids = new Set(s.messageCalls().map((m) => m.uuid));
  expect(s.messageCalls().length).toBeGreaterThan(1);
  expect(uuids.size).toBe(1);
  // A clear refusal is not retried and shows on the failed-delivery page.
  s.fake.onApi(() => failure(1390001, { status: 400 }));
  const second = await s.pending({ title: "second" });
  await s.runWorker({ retry });
  const rows = (
    await withTenantTx(s.db.pool, T, (c) =>
      c.query(
        "SELECT operation, status, attempts FROM mortise.outbox WHERE payload->>'approval_id' = $1 ORDER BY operation",
        [second],
      ),
    )
  ).rows;
  expect(rows.filter((r) => r.status === "failed").map((r) => [r.operation, r.attempts])).toEqual([
    ["approval_sync.notify", 1],
    ["approval_sync.open", 1],
  ]);
  const page = await createFailedDeliveryReader({
    pool: s.db.pool,
    systems: [
      { connector: { system: "S", tools: () => [], execute: async () => ({ data: null }) }, rbac },
    ],
  }).listFailed({
    tenantId: T,
    userId: "idp-boss",
    role: "supervisor",
    via: "web",
  });
  expect(page.map((r) => r.operation).sort()).toEqual([
    "approval_sync.notify",
    "approval_sync.open",
  ]);
});

test("feishu-approval 验收 13: 飞书挂了不挡网页审批和写", async () => {
  const s = await setup();
  s.fake.onApi(hang);
  s.fake.onToken(hang);
  let started = performance.now();
  const id = await s.pending();
  expect(performance.now() - started).toBeLessThan(1000);
  started = performance.now();
  expect(
    (
      await s.governance.decide(
        { tenantId: T, userId: BOSS, role: "", rolesBySystem: { S: "supervisor" }, via: "web" },
        id,
        "approved",
      )
    ).kind,
  ).toBe("decided");
  expect(performance.now() - started).toBeLessThan(1000);
  expect((await s.invoke()).kind).toBe("ok");
  expect(s.fake.requests).toHaveLength(0);
});

test("feishu-approval 验收 20: 只能在审批页批的工具在飞书里批不了", async () => {
  const s = await setup({ pageOnly: true });
  const id = await s.pending();
  await s.runWorker();
  expect(s.instanceCalls()[0].task_list[0]).not.toHaveProperty("action_context");
  expect(s.instanceCalls()[0].task_list[0]).not.toHaveProperty("action_configs");
  expect(s.messageCalls()[0]).not.toHaveProperty("action_callback");
  expect(s.messageCalls()[0]).not.toHaveProperty("action_configs");
  expect(await s.callback(s.card(id, "fu_boss"))).toEqual({
    status: 400,
    body: { message: "这张单要在审批页批", without_prefix: true },
  });
  expect(await s.status(id)).toBe("pending");
  expect(
    (
      await s.governance.decide(
        { tenantId: T, userId: BOSS, role: "", rolesBySystem: { S: "supervisor" }, via: "web" },
        id,
        "approved",
      )
    ).kind,
  ).toBe("decided");
});

test("feishu-approval 验收 26: 先决定后同步的顺序", async () => {
  const s = await setup();
  const id = await s.pending();
  expect((await s.callback(s.card(id, "fu_boss"))).status).toBe(200);
  await s.runWorker();
  expect(s.messageCalls()).toEqual([]);
  const syncs = s.instanceCalls();
  expect(syncs).toHaveLength(1);
  expect(syncs[0]).toMatchObject({
    status: "APPROVED",
    title: "@i18n@title",
    links: { pc_link: `${BASE}/${id}` },
  });
  expect(syncs[0].form).toHaveLength(2);
  const skipped = (
    await withTenantTx(s.db.pool, T, (c) =>
      c.query(
        `SELECT o.operation, a.response FROM mortise.outbox o JOIN mortise.outbox_attempts a ON a.tenant_id = o.tenant_id AND a.outbox_id = o.id
         WHERE a.phase = 'result' AND o.operation IN ('approval_sync.open', 'approval_sync.notify') ORDER BY o.operation`,
      ),
    )
  ).rows;
  expect(skipped).toEqual([
    { operation: "approval_sync.notify", response: { skipped: true } },
    { operation: "approval_sync.open", response: { skipped: true } },
  ]);

  // A held-up open that lands after the result does not win (E3 drops the smaller update_time).
  const held: { open(r: Response): void }[] = [];
  const fake = createFakeFeishu();
  const state = new Map<string, { status: string; update: number }>();
  fake.onApi((request) => {
    const body = JSON.parse(request.body);
    if (body.status === "PENDING") {
      const g = gate(request);
      held.push(g);
      return g.promise.then((r) => {
        const last = state.get(body.instance_id);
        if (!last || Number(body.update_time) >= last.update)
          state.set(body.instance_id, { status: body.status, update: Number(body.update_time) });
        return r;
      });
    }
    state.set(body.instance_id, { status: body.status, update: Number(body.update_time) });
    return approvalOk();
  });
  const bridge = createFeishuApprovalBridge({
    appId: "cli_ab9825286fb89c1b",
    approvalCode: APPROVAL_CODE,
    env: ENV,
    fetch: fake.fetch,
  });
  const data: SyncInstance = {
    approvalId: id,
    system: "S",
    tool: "s_write",
    createdAt: 1_000,
    expiresAt: 3_601_000,
    detailUrl: `${BASE}/${id}`,
    callbackUrl: "https://example.test/feishu/approval/callback",
    quick: true,
    summary: [],
    approvers: [{ feishuUserId: "fu_boss", taskId: feishuTaskId(id, "fu_boss") }],
  };
  const m = (operation: string, payload: unknown): OutboxDelivery => ({
    outboxId: "o",
    tenantId: T,
    system: "S",
    operation,
    payload,
    idempotencyKey: `k:${operation}`,
    attempt: 1,
  });
  const limits = { deadline: new Date(Date.now() + 30_000), signal: new AbortController().signal };
  const open = bridge.operations["approval_sync.open"](m("approval_sync.open", data), limits);
  await vi.waitFor(() => expect(held).toHaveLength(1));
  await bridge.operations["approval_sync.result"](
    m("approval_sync.result", {
      ...data,
      decision: "approved",
      decidedAt: 2_000,
      decidedBy: "fu_boss",
    }),
    limits,
  );
  held[0]!.open(approvalOk());
  await open;
  const bodies = fake.calls().map((r) => JSON.parse(r.body));
  expect(bodies.map((b) => [b.status, b.update_time])).toEqual([
    ["PENDING", "1000"],
    ["APPROVED", "2000"],
  ]);
  expect(state.get(id)?.status).toBe("APPROVED");
});

test("feishu-approval 验收 17: 密钥、口令、令牌不进任何记录", async () => {
  const lines: string[] = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  try {
    const s = await setup();
    const id = await s.pending({ title: "x", phone: MASKED });
    await s.runWorker();
    const answers = [
      await s.callback(s.card(id, "fu_boss", "APPROVE", { token: "wrong" })),
      await s.callback(s.card(id, "fu_boss")),
    ];
    await s.runWorker();
    s.fake.onApi(() => failure(1390001, { status: 400 }));
    await s.pending({ title: "y", phone: MASKED });
    await s.runWorker();
    const stored = await withTenantTx(s.db.pool, T, async (c) => ({
      outbox: (
        await c.query("SELECT payload FROM mortise.outbox WHERE operation LIKE 'approval_sync.%'")
      ).rows,
      attempts: (
        await c.query(
          `SELECT a.request, a.response FROM mortise.outbox_attempts a JOIN mortise.outbox o ON o.tenant_id = a.tenant_id AND o.id = a.outbox_id WHERE o.operation LIKE 'approval_sync.%'`,
        )
      ).rows,
      deliveries: (
        await c.query("SELECT event FROM mortise.audit_records WHERE event->>'kind' = 'delivery'")
      ).rows,
    }));
    const records = JSON.stringify({ stored, answers, lines });
    const signature = s.ctx(id, "fu_boss").split(".")[4]!;
    for (const mark of [
      SECRET,
      CALLBACK_TOKEN,
      CALLBACK_KEY,
      CONTEXT_KEY,
      FEISHU_TOKEN,
      MASKED,
      INITIATOR,
      signature,
      "SENTINEL",
    ])
      expect(records, mark).not.toContain(mark);
    expect(stored.deliveries.length).toBeGreaterThan(0);
    // What went to Feishu: the context key never; the signature only inside action_context.
    for (const r of s.fake.requests) expect(r.body).not.toContain(CONTEXT_KEY);
    for (const r of s.fake.calls()) {
      expect(r.body).not.toContain(SECRET);
      expect(r.body).not.toContain(MASKED);
      expect(r.body.replaceAll(s.ctx(id, "fu_boss"), "")).not.toContain(signature);
    }
  } finally {
    write.mockRestore();
  }
});
