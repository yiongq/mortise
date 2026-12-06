import { createHash } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import {
  createFeishuApprovalBridge,
  DEFINITION_CODE,
  feishuTaskId,
  markdownText,
  type NotifyData,
  type ResultData,
  type SyncInstance,
  taskContext,
  taskSignature,
} from "../../packages/connectors/src/feishu-approval.js";
import type { OutboxDelivery } from "../../packages/core/src/types.js";
import {
  approvalOk,
  createFakeFeishu,
  failure,
  hang,
  json,
  SECRET,
  sealedCallback,
  TOKEN,
} from "../support/fake-feishu.js";

const CALLBACK_TOKEN = "SENTINEL-callback-token-0123456789abcdef";
const CALLBACK_KEY = "SENTINEL-callback-key-0123456789abcdef00";
const CONTEXT_KEY = "SENTINEL-context-key-0123456789abcdef000";
const ENV = {
  FEISHU_APP_SECRET: SECRET,
  FEISHU_APPROVAL_CALLBACK_TOKEN: CALLBACK_TOKEN,
  FEISHU_APPROVAL_CALLBACK_KEY: CALLBACK_KEY,
  FEISHU_APPROVAL_CONTEXT_KEY: CONTEXT_KEY,
};
const APPROVAL_CODE = "90936C76-7D89-4913-9440-46E4E96EFAD0";
const ID = "0193f6a0-0000-7000-8000-000000000001";
const TENANT = "acme";
const CREATED = Date.parse("2026-12-06T02:00:00.000Z");
const EXPIRES = Date.parse("2026-12-07T02:00:30.000Z");
const task = (who: string) => feishuTaskId(ID, who);
const instance = (over: Partial<SyncInstance> = {}): SyncInstance => ({
  approvalId: ID,
  system: "feishu",
  tool: "feishu_maint_create",
  createdAt: CREATED,
  expiresAt: EXPIRES,
  detailUrl: `https://mortise.example/approvals/${ID}`,
  callbackUrl: "https://mortise.example/feishu/approval/callback",
  quick: true,
  summary: [
    { key: "note", value: "[点我](https://example.com) **加粗** 第一行 第二行" },
    { key: "phone", value: "已隐藏" },
  ],
  approvers: [
    { feishuUserId: "fu_a", taskId: task("fu_a") },
    { feishuUserId: "fu_b", taskId: task("fu_b") },
  ],
  ...over,
});
const message = (
  operation: string,
  payload: unknown,
  key = `approval_sync:${ID}:x`,
): OutboxDelivery => ({
  outboxId: "o1",
  tenantId: TENANT,
  system: "feishu",
  operation,
  payload,
  idempotencyKey: key,
  attempt: 1,
});
const limits = () => ({
  deadline: new Date(Date.now() + 30_000),
  signal: new AbortController().signal,
});
function bridge(env: NodeJS.ProcessEnv = ENV) {
  const fake = createFakeFeishu();
  fake.onApi(() => approvalOk({ message_id: "om_1" }));
  const b = createFeishuApprovalBridge({
    appId: "cli_ab9825286fb89c1b",
    approvalCode: APPROVAL_CODE,
    env,
    fetch: fake.fetch,
  });
  const body = (i = 0) => JSON.parse(fake.calls()[i]!.body);
  return { ...b, fake, body };
}
const contextFor = (who: string) =>
  taskContext({
    tenantId: TENANT,
    approvalId: ID,
    taskId: task(who),
    signature: taskSignature(CONTEXT_KEY, {
      tenantId: TENANT,
      approvalId: ID,
      taskId: task(who),
      feishuUserId: who,
    }),
  });

describe("同步实例", () => {
  test("feishu-approval 验收 1: open 是一次 PENDING 同步，每个审批人一条带快捷操作的任务", async () => {
    const b = bridge();
    const outcome = await b.operations["approval_sync.open"](
      message("approval_sync.open", instance()),
      limits(),
    );
    expect(outcome).toEqual({ kind: "delivered", response: {} });
    const [call] = b.fake.calls();
    expect(call!.url).toBe("https://open.feishu.cn/open-apis/approval/v4/external_instances");
    expect(call!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(call!.redirect).toBe("error");
    const body = b.body();
    const links = { pc_link: instance().detailUrl, mobile_link: instance().detailUrl };
    expect(body).toMatchObject({
      approval_code: APPROVAL_CODE,
      instance_id: ID,
      status: "PENDING",
      links,
      user_name: "@i18n@initiator",
      start_time: String(CREATED),
      end_time: "0",
      update_time: String(CREATED),
      display_method: "SIDEBAR",
      update_mode: "UPDATE",
    });
    expect(body).not.toHaveProperty("user_id");
    expect(body).not.toHaveProperty("open_id");
    expect(body.task_list).toEqual(
      ["fu_a", "fu_b"].map((who) => ({
        task_id: task(who),
        user_id: who,
        title: "@i18n@title",
        links,
        status: "PENDING",
        create_time: String(CREATED),
        end_time: "0",
        update_time: String(CREATED),
        display_method: "SIDEBAR",
        action_configs: [
          { action_type: "APPROVE", is_need_reason: false },
          { action_type: "REJECT", is_need_reason: false },
        ],
        action_context: contextFor(who),
      })),
    );
  });

  test("feishu-approval 验收 2: 标题是系统和工具，表单写北京时间到分钟和参数", async () => {
    const b = bridge();
    await b.operations["approval_sync.open"](message("approval_sync.open", instance()), limits());
    const texts = Object.fromEntries(
      b.body().i18n_resources[0].texts.map((t: { key: string; value: string }) => [t.key, t.value]),
    );
    expect(texts["@i18n@title"]).toBe("feishu · feishu_maint_create");
    expect(texts["@i18n@initiator"]).toBe("AI 技能（经 Mortise）");
    expect(texts["@i18n@f_expires"]).toBe("过期时间");
    expect(texts["@i18n@v_expires"]).toBe("2026-12-07 10:00");
    expect(texts["@i18n@f_args"]).toBe("参数");
    // Plain text: the summary goes in as is, no backslashes (P4).
    expect(texts["@i18n@v_args"]).toBe(
      "note：[点我](https://example.com) **加粗** 第一行 第二行；phone：已隐藏",
    );
    expect(b.body().form).toEqual([
      { name: "@i18n@f_expires", value: "@i18n@v_expires" },
      { name: "@i18n@f_args", value: "@i18n@v_args" },
    ]);
  });

  test("feishu-approval 验收 10: result 记决定人的结果、其余 DONE，update_time 用决定时间", async () => {
    const b = bridge();
    const decided: ResultData = {
      ...instance(),
      decision: "approved",
      decidedAt: CREATED + 5000,
      decidedBy: "fu_b",
    };
    expect(
      await b.operations["approval_sync.result"](
        message("approval_sync.result", decided),
        limits(),
      ),
    ).toEqual({
      kind: "delivered",
      response: {},
    });
    const body = b.body();
    expect(body).toMatchObject({
      status: "APPROVED",
      update_time: String(CREATED + 5000),
      end_time: String(CREATED + 5000),
    });
    expect(body.task_list.map((t: { status: string }) => t.status)).toEqual(["DONE", "APPROVED"]);
    expect(body.task_list[0]).not.toHaveProperty("action_context");
    // Decided in the same millisecond as created still sorts after the creation.
    await b.operations["approval_sync.result"](
      message("approval_sync.result", {
        ...decided,
        decision: "denied",
        decidedAt: CREATED,
        decidedBy: null,
      }),
      limits(),
    );
    expect(b.body(1)).toMatchObject({ status: "REJECTED", update_time: String(CREATED + 1) });
    expect(b.body(1).task_list.map((t: { status: string }) => t.status)).toEqual(["DONE", "DONE"]);
  });

  test("feishu-approval 验收 11: expire 同步成已终止、所有任务 DONE、带完整字段", async () => {
    const b = bridge();
    await b.operations["approval_sync.expire"](
      message("approval_sync.expire", instance()),
      limits(),
    );
    const body = b.body();
    expect(body).toMatchObject({
      status: "TERMINATED",
      update_time: String(EXPIRES),
      title: "@i18n@title",
    });
    expect(body.form).toHaveLength(2);
    expect(body.task_list.map((t: { status: string }) => t.status)).toEqual(["DONE", "DONE"]);
  });

  test("载荷不对时不发请求、标失败", async () => {
    const b = bridge();
    for (const payload of [
      null,
      {},
      { ...instance(), approvers: [] },
      { ...instance(), detailUrl: "javascript:x" },
    ])
      expect(
        await b.operations["approval_sync.open"](message("approval_sync.open", payload), limits()),
      ).toMatchObject({
        kind: "rejected",
        response: { reason: "feishu_invalid_input" },
      });
    expect(
      await b.operations["approval_sync.result"](
        message("approval_sync.result", { ...instance(), decision: "maybe" }),
        limits(),
      ),
    ).toMatchObject({ kind: "rejected" });
    expect(b.fake.requests).toEqual([]);
  });
});

describe("机器人消息", () => {
  const notify = (over: Partial<NotifyData> = {}): NotifyData => ({
    ...instance(),
    to: "fu_b",
    ...over,
  });

  test("feishu-approval 验收 1: 发给这位审批人的模板 1028，带回调地址、口令和这条任务的上下文", async () => {
    const b = bridge();
    const key = `approval_sync:${ID}:notify:fu_b`;
    expect(
      await b.operations["approval_sync.notify"](
        message("approval_sync.notify", notify(), key),
        limits(),
      ),
    ).toEqual({
      kind: "delivered",
      response: { message_id: "om_1" },
    });
    expect(b.fake.calls()[0]!.url).toBe(
      "https://open.feishu.cn/open-apis/approval/v1/message/send",
    );
    const body = b.body();
    const detail = instance().detailUrl;
    expect(body).toMatchObject({
      template_id: "1028",
      user_id: "fu_b",
      uuid: createHash("sha256").update(key).digest("hex").slice(0, 32),
      actions: [
        {
          action_name: "DETAIL",
          url: detail,
          android_url: detail,
          ios_url: detail,
          pc_url: detail,
        },
      ],
      action_configs: [
        { action_type: "APPROVE", is_need_reason: false, next_status: "APPROVED" },
        { action_type: "REJECT", is_need_reason: false, next_status: "REJECTED" },
      ],
      action_callback: {
        action_callback_url: instance().callbackUrl,
        action_callback_token: CALLBACK_TOKEN,
        action_callback_key: CALLBACK_KEY,
        action_context: contextFor("fu_b"),
      },
    });
  });

  test("feishu-approval 验收 3: 摘要转义 Markdown 符号、拆开网址；表单不加反斜杠", async () => {
    const b = bridge();
    await b.operations["approval_sync.notify"](message("approval_sync.notify", notify()), limits());
    const texts = b.body().i18n_resources[0].texts;
    expect(b.body().content).toEqual({
      summaries: [{ summary: "@i18n@s0" }, { summary: "@i18n@s1" }],
    });
    expect(texts["@i18n@s0"]).toBe(
      "note：\\[点我\\]\\(https：//example.com\\) \\*\\*加粗\\*\\* 第一行 第二行",
    );
    expect(texts["@i18n@s1"]).toBe("phone：已隐藏");
    expect(texts["@i18n@name"]).toBe("feishu · feishu_maint_create");
    expect(texts["@i18n@note"]).toBe("过期时间 2026-12-07 10:00");
    expect(markdownText("# > ~ | ` _ \\")).toBe("\\# \\> \\~ \\| \\` \\_ \\\\");
  });

  test("feishu-approval 验收 12: 同一条消息每次重试 uuid 相同", async () => {
    const b = bridge();
    const m = message("approval_sync.notify", notify(), `approval_sync:${ID}:notify:fu_b`);
    await b.operations["approval_sync.notify"](m, limits());
    await b.operations["approval_sync.notify"]({ ...m, attempt: 2 }, limits());
    expect(b.body(1).uuid).toBe(b.body(0).uuid);
    const other = message(
      "approval_sync.notify",
      notify({ to: "fu_a" }),
      `approval_sync:${ID}:notify:fu_a`,
    );
    await b.operations["approval_sync.notify"](other, limits());
    expect(b.body(2).uuid).not.toBe(b.body(0).uuid);
  });

  test("feishu-approval 验收 17: 机器人消息的应答只留 message_id", async () => {
    const b = bridge();
    b.fake.onApi(() => approvalOk({ message_id: "om_1", chat_id: "MARK-chat", extra: "MARK" }));
    expect(
      await b.operations["approval_sync.notify"](
        message("approval_sync.notify", notify()),
        limits(),
      ),
    ).toEqual({ kind: "delivered", response: { message_id: "om_1" } });
  });

  test("收件人不在审批人里时不发", async () => {
    const b = bridge();
    expect(
      await b.operations["approval_sync.notify"](
        message("approval_sync.notify", notify({ to: "nobody" })),
        limits(),
      ),
    ).toMatchObject({
      kind: "rejected",
    });
    expect(b.fake.requests).toEqual([]);
  });
});

test("feishu-approval 验收 20: 只能在审批页批的单没有快捷操作和回调", async () => {
  const b = bridge();
  const d = instance({ quick: false });
  await b.operations["approval_sync.open"](message("approval_sync.open", d), limits());
  for (const t of b.body().task_list) {
    expect(t).not.toHaveProperty("action_configs");
    expect(t).not.toHaveProperty("action_context");
  }
  await b.operations["approval_sync.notify"](
    message("approval_sync.notify", { ...d, to: "fu_a" }),
    limits(),
  );
  expect(b.body(1)).not.toHaveProperty("action_callback");
  expect(b.body(1)).not.toHaveProperty("action_configs");
  expect(b.body(1).actions).toHaveLength(1);
});

test("feishu-approval 验收 12: 单次请求最多等 10 秒，后台截止时间更远也一样", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const b = bridge();
    b.fake.onApi(hang);
    let outcome: unknown;
    void b.operations["approval_sync.open"](message("approval_sync.open", instance()), {
      deadline: new Date(Date.now() + 60_000),
      signal: new AbortController().signal,
    }).then((o) => (outcome = o));
    await vi.advanceTimersByTimeAsync(9_900);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(outcome).toMatchObject({ kind: "retryable" });
  } finally {
    vi.useRealTimers();
  }
});

test("feishu-approval 验收 12: 限流、500、超时可重试，明确拒绝标失败，不带飞书原文", async () => {
  const b = bridge();
  const answers = [
    () => failure(99991400, { status: 429 }),
    () => json({}, { status: 500 }),
    hang,
    () => failure(1390001, { status: 400, logId: "log-1" }),
  ];
  b.fake.onApi((request, index) => answers[index]!(request));
  const open = () =>
    b.operations["approval_sync.open"](message("approval_sync.open", instance()), {
      deadline: new Date(Date.now() + 200),
      signal: new AbortController().signal,
    });
  expect(await open()).toMatchObject({
    kind: "retryable",
    response: { reason: "feishu_busy", code: 99991400 },
  });
  expect(await open()).toMatchObject({ kind: "retryable", response: { reason: "feishu_busy" } });
  expect(await open()).toEqual({
    kind: "retryable",
    message: "feishu_unreachable",
    response: { reason: "feishu_unreachable" },
  });
  const rejected = await open();
  expect(rejected).toEqual({
    kind: "rejected",
    message: "feishu_rejected",
    response: { reason: "feishu_rejected", code: 1390001, log_id: "log-1" },
  });
  expect(JSON.stringify(rejected)).not.toMatch(/SENTINEL/);
});

describe("建审批定义", () => {
  test("feishu-approval 验收 16: 按固定的自定义编号建或更新，可见人 NONE，不带 user_id_type", async () => {
    const b = bridge();
    b.fake.onApi(() => approvalOk({ approval_code: APPROVAL_CODE }));
    expect(await b.setup("https://mortise.example/feishu/approval/callback")).toEqual({
      approvalCode: APPROVAL_CODE,
    });
    expect(b.fake.calls()).toHaveLength(1);
    expect(b.fake.calls()[0]!.url).toBe(
      "https://open.feishu.cn/open-apis/approval/v4/external_approvals",
    );
    const body = b.body();
    expect(body).toMatchObject({
      approval_code: DEFINITION_CODE,
      viewers: [{ viewer_type: "NONE" }],
      external: {
        action_callback_url: "https://mortise.example/feishu/approval/callback",
        action_callback_token: CALLBACK_TOKEN,
        action_callback_key: CALLBACK_KEY,
        enable_quick_operate: true,
      },
    });
    expect(DEFINITION_CODE).toBe("mortise_write_approval");
    expect(JSON.stringify(body)).not.toContain(CONTEXT_KEY);
    const texts = body.i18n_resources[0].texts;
    expect(texts).toContainEqual({ key: "@i18n@name", value: "Mortise 写操作审批" });
  });

  test("飞书拒绝时抛出只带原因词的错误", async () => {
    const b = bridge();
    b.fake.onApi(() => failure(1390001, { status: 400 }));
    const error = await b
      .setup("https://mortise.example/feishu/approval/callback")
      .catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("feishu_rejected 1390001");
    await expect(
      bridge({ FEISHU_APP_SECRET: SECRET }).setup("https://x.example/feishu/approval/callback"),
    ).rejects.toThrow("feishu_auth_failed");
  });
});

describe("读回调", () => {
  const card = (over: Record<string, unknown> = {}) => ({
    action_type: "APPROVE",
    user_id: "fu_b",
    action_context: contextFor("fu_b"),
    token: CALLBACK_TOKEN,
    ...over,
  });
  const todo = (over: Record<string, unknown> = {}) =>
    card({ approval_code: APPROVAL_CODE, instance_id: ID, task_id: task("fu_b"), ...over });
  const expected = {
    kind: "action",
    action: "approved",
    feishuUserId: "fu_b",
    tenantId: TENANT,
    approvalId: ID,
    taskId: task("fu_b"),
    signature: contextFor("fu_b").split(".")[4],
  };

  test("feishu-approval 验收 6: 卡片形状（大数字 message_id）和待办形状都认", () => {
    const b = bridge();
    const raw = JSON.stringify(card()).replace(/}$/, ',"message_id":7449813216187891732}');
    expect(b.readCallback(sealedCallback(CALLBACK_KEY, raw))).toEqual(expected);
    expect(b.readCallback(sealedCallback(CALLBACK_KEY, todo()))).toEqual(expected);
    expect(b.readCallback(sealedCallback(CALLBACK_KEY, card({ action_type: "REJECT" })))).toEqual({
      ...expected,
      action: "denied",
    });
  });

  test("feishu-approval 验收 8: 口令、密钥、大小、形状、上下文不对都 invalid", () => {
    const b = bridge();
    const cases: [string, Uint8Array][] = [
      ["bad_token", sealedCallback(CALLBACK_KEY, card({ token: "wrong" }))],
      ["bad_token", sealedCallback(CALLBACK_KEY, card({ token: undefined }))],
      ["decrypt_failed", sealedCallback("another-key-0123456789abcdef0123", card())],
      ["not_encrypted", new TextEncoder().encode(JSON.stringify(card()))],
      ["invalid_json", new TextEncoder().encode("{")],
      ["too_large", new Uint8Array(64 * 1024 + 1)],
      ["bad_approval_code", sealedCallback(CALLBACK_KEY, todo({ approval_code: "OTHER" }))],
      ["bad_approval_code", sealedCallback(CALLBACK_KEY, card({ approval_code: "OTHER" }))],
      [
        "bad_task",
        sealedCallback(CALLBACK_KEY, todo({ instance_id: "0193f6a0-0000-7000-8000-000000000002" })),
      ],
      ["bad_task", sealedCallback(CALLBACK_KEY, todo({ task_id: task("fu_a") }))],
      ["bad_task", sealedCallback(CALLBACK_KEY, todo({ task_id: undefined }))],
      ["bad_context", sealedCallback(CALLBACK_KEY, card({ action_context: undefined }))],
      ["bad_context", sealedCallback(CALLBACK_KEY, card({ action_context: "v1.bad" }))],
      ["bad_action", sealedCallback(CALLBACK_KEY, card({ action_type: "TRANSFER" }))],
      ["bad_user", sealedCallback(CALLBACK_KEY, card({ user_id: "" }))],
    ];
    for (const [reason, body] of cases)
      expect(b.readCallback(body), reason).toEqual({ kind: "invalid", reason });
  });
});

test("feishu-approval 验收 17: 签名密钥不出现在任何请求里，口令和加密密钥只在建定义和机器人消息里", async () => {
  const b = bridge();
  await b.operations["approval_sync.open"](message("approval_sync.open", instance()), limits());
  await b.operations["approval_sync.notify"](
    message("approval_sync.notify", { ...instance(), to: "fu_a" }),
    limits(),
  );
  await b.operations["approval_sync.result"](
    message("approval_sync.result", {
      ...instance(),
      decision: "approved",
      decidedAt: CREATED + 1,
      decidedBy: "fu_a",
    }),
    limits(),
  );
  await b.operations["approval_sync.expire"](message("approval_sync.expire", instance()), limits());
  b.fake.onApi(() => approvalOk({ approval_code: APPROVAL_CODE }));
  await b.setup("https://mortise.example/feishu/approval/callback");
  const requests = b.fake.requests.map((r) => `${r.url} ${JSON.stringify(r.headers)} ${r.body}`);
  for (const r of requests) expect(r).not.toContain(CONTEXT_KEY);
  const calls = b.fake.calls();
  const withCallbackSecrets = calls.filter(
    (r) => r.body.includes(CALLBACK_TOKEN) || r.body.includes(CALLBACK_KEY),
  );
  expect(withCallbackSecrets.map((r) => r.url)).toEqual([
    "https://open.feishu.cn/open-apis/approval/v1/message/send",
    "https://open.feishu.cn/open-apis/approval/v4/external_approvals",
  ]);
  for (const r of calls) expect(r.body).not.toContain(SECRET);
  expect(b.fake.tokens().every((r) => r.body.includes(SECRET))).toBe(true);
});
