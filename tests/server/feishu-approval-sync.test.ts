import { createHash, createHmac } from "node:crypto";
import { expect, test } from "vitest";
import {
  feishuTaskId,
  parseTaskContext,
  taskContext,
  taskSignature,
} from "../../packages/connectors/src/feishu-approval.js";
import type { ApprovalView } from "../../packages/core/src/approvals.js";
import { loadRbacConfig } from "../../packages/core/src/rbac.js";
import { actorUserId } from "../../packages/server/src/identity.js";
import { checkFeishuApproval } from "../../packages/server/src/feishu-approval-config.js";
import {
  argumentSummary,
  createApprovalSync,
  HIDDEN,
} from "../../packages/server/src/feishu-approval.js";

const rbac = loadRbacConfig({
  roles: {
    requester: { tools: ["s_write"], approval: ["s_write"], mask: ["phone"] },
    supervisor: { tools: [], approver: true, mask: ["idCard"] },
    viewer: { tools: [] },
  },
});
const binding = {
  connector: { system: "S", tools: () => [], execute: async () => ({ data: null }) },
  rbac,
};
function config(pageOnly: { system: string; tool: string }[] = []) {
  const person = (feishuUserId: string, sub: string, role: string, tenant = "acme") => ({
    tenant,
    feishuUserId,
    issuer: "https://idp.example",
    sub,
    roles: { S: role },
  });
  const checked = checkFeishuApproval(
    {
      appId: "cli_ab9825286fb89c1b",
      approvalCode: "CODE",
      approvers: [
        person("fu_init", "initiator", "supervisor"),
        person("fu_boss", "boss", "supervisor"),
        person("fu_view", "viewer", "viewer"),
        person("fu_other", "other", "supervisor", "other-tenant"),
      ],
      pageOnly,
    },
    new Map([["S", rbac]]),
    (path, reason) => `${path.join(".")}: ${reason}`,
  );
  if (!checked.config) throw new Error(checked.problems.join("; "));
  return checked.config;
}
const ID = "0193f6a0-0000-7000-8000-000000000001";
function view(over: Partial<ApprovalView> = {}): ApprovalView {
  return {
    id: ID,
    system: "S",
    tool: "s_write",
    args: { title: "换轴承" },
    initiatorId: actorUserId("https://idp.example", "initiator"),
    status: "pending",
    createdAt: "2026-12-06T02:00:00.000Z",
    expiresAt: "2026-12-07T02:00:30.000Z",
    ...over,
  };
}
const sync = (pageOnly?: { system: string; tool: string }[]) =>
  createApprovalSync({
    config: config(pageOnly),
    systems: [binding],
    approvalBaseUrl: "https://mortise.example/approvals/",
  });

test("feishu-approval 验收 1: 审批人是名单里同租户、有审批权、不是发起人的人", () => {
  const messages = sync().onPending("acme", view());
  const taskId = createHash("sha256").update(`${ID}\nfu_boss`).digest("hex").slice(0, 32);
  expect(feishuTaskId(ID, "fu_boss")).toBe(taskId);
  expect(messages.map((m) => [m.operation, m.key, m.onlyIfUndecided])).toEqual([
    ["approval_sync.open", "open", true],
    ["approval_sync.notify", "notify:fu_boss", true],
    ["approval_sync.expire", "expire", true],
  ]);
  expect(messages[2]!.notBefore).toEqual(new Date("2026-12-07T02:01:30.000Z"));
  expect(messages[0]!.payload).toEqual({
    approvalId: ID,
    system: "S",
    tool: "s_write",
    createdAt: Date.parse("2026-12-06T02:00:00.000Z"),
    expiresAt: Date.parse("2026-12-07T02:00:30.000Z"),
    detailUrl: `https://mortise.example/approvals/${ID}`,
    callbackUrl: "https://mortise.example/feishu/approval/callback",
    quick: true,
    summary: [{ key: "title", value: "换轴承" }],
    approvers: [{ feishuUserId: "fu_boss", taskId }],
  });
  expect(messages[1]!.payload).toMatchObject({ to: "fu_boss" });
  // Nothing for initiator ids, secrets or signatures in any payload.
  const text = JSON.stringify(messages);
  expect(text).not.toContain(view().initiatorId);
  expect(text).not.toContain("fu_init");
});

test("feishu-approval 验收 5: 租户不在名单里、没有别的审批人时不同步", () => {
  expect(sync().onPending("nobody", view())).toEqual([]);
  const bossAsInitiator = view({ initiatorId: actorUserId("https://idp.example", "boss") });
  expect(sync().onPending("acme", bossAsInitiator)).toHaveLength(3); // fu_init approves
  expect(sync().onPending("other-tenant", view())).toHaveLength(3);
  expect(
    sync().onPending(
      "other-tenant",
      view({ initiatorId: actorUserId("https://idp.example", "other") }),
    ),
  ).toEqual([]);
  expect(sync().onPending("acme", view({ system: "nosuch" }))).toEqual([]);
});

test("feishu-approval 验收 10: 决定后的结果带决定人和完整实例字段", () => {
  const boss = actorUserId("https://idp.example", "boss");
  const decided = view({
    status: "approved",
    approverId: boss,
    decidedAt: "2026-12-06T03:00:00.000Z",
  });
  const [result] = sync().onDecided("acme", decided);
  expect(result).toMatchObject({
    operation: "approval_sync.result",
    key: "result",
    payload: {
      decision: "approved",
      decidedAt: Date.parse("2026-12-06T03:00:00.000Z"),
      decidedBy: "fu_boss",
      approvers: [{ feishuUserId: "fu_boss" }],
      summary: [{ key: "title", value: "换轴承" }],
    },
  });
  expect(result!.onlyIfUndecided).toBeUndefined();
  const web = view({
    status: "denied",
    approverId: "someone-on-the-web",
    decidedAt: decided.decidedAt,
  });
  expect(sync().onDecided("acme", web)[0]!.payload).toMatchObject({
    decision: "denied",
    decidedBy: null,
  });
  expect(sync().onDecided("nobody", decided)).toEqual([]);
});

test("feishu-approval 验收 10: 同一身份在两个租户的名单里，决定人按这张单的租户找", () => {
  const person = (tenant: string, feishuUserId: string, sub: string) => ({
    tenant,
    feishuUserId,
    issuer: "https://idp.example",
    sub,
    roles: { S: "supervisor" },
  });
  const checked = checkFeishuApproval(
    {
      appId: "cli_ab9825286fb89c1b",
      approvalCode: "CODE",
      approvers: [person("acme", "fu_boss_acme", "boss"), person("beta", "fu_boss_beta", "boss")],
    },
    new Map([["S", rbac]]),
    (path, reason) => `${path.join(".")}: ${reason}`,
  );
  const s = createApprovalSync({
    config: checked.config!,
    systems: [binding],
    approvalBaseUrl: "https://mortise.example/approvals/",
  });
  const decided = view({
    status: "approved",
    approverId: actorUserId("https://idp.example", "boss"),
    decidedAt: "2026-12-06T03:00:00.000Z",
  });
  expect(s.onDecided("beta", decided)[0]!.payload).toMatchObject({ decidedBy: "fu_boss_beta" });
});

test("feishu-approval 验收 20: pageOnly 里的工具不能一键批", () => {
  const [open] = sync([{ system: "S", tool: "s_write" }]).onPending("acme", view());
  expect(open!.payload).toMatchObject({ quick: false });
});

test("feishu-approval 验收 2: 摘要按键名排序取前 5 项，超过 100 个码点截成 99 个加省略号", () => {
  const long = "𠮷".repeat(101);
  const summary = argumentSummary(
    { f: 1, e: { n: [1, 2] }, d: null, c: true, b: long, a: "x\r\ny\nz", z: "dropped" },
    new Set(),
  );
  expect(summary).toEqual([
    { key: "a", value: "x y z" },
    { key: "b", value: `${"𠮷".repeat(99)}…` },
    { key: "c", value: "true" },
    { key: "d", value: "null" },
    { key: "e", value: '{"n":[1,2]}' },
  ]);
  expect([...summary[1]!.value]).toHaveLength(100);
  expect(argumentSummary({ a: "𠮷".repeat(100) }, new Set())[0]!.value).toBe("𠮷".repeat(100));
});

test("feishu-approval 验收 3: 被抹的字段只显示「已隐藏」，嵌套的同名字段也算", () => {
  const secret = "13800138000";
  const [open] = sync().onPending(
    "acme",
    view({
      args: {
        phone: secret,
        customer: { name: "张三", phone: secret },
        contacts: [{ phone: secret, idCard: secret }],
      },
    }),
  );
  const data = open!.payload as { summary: { key: string; value: string }[] };
  expect(data.summary).toEqual([
    { key: "contacts", value: `[{"phone":"${HIDDEN}","idCard":"${HIDDEN}"}]` },
    { key: "customer", value: `{"name":"张三","phone":"${HIDDEN}"}` },
    { key: "phone", value: HIDDEN },
  ]);
  expect(JSON.stringify(open)).not.toContain(secret);
});

test("feishu-approval 验收 8: 任务上下文和签名的格式", () => {
  const key = "c".repeat(32);
  const parts = { tenantId: "租户-acme", approvalId: ID, taskId: feishuTaskId(ID, "fu_boss") };
  const signature = taskSignature(key, { ...parts, feishuUserId: "fu_boss" });
  expect(signature).toBe(
    createHmac("sha256", Buffer.from(key, "utf8"))
      .update(`租户-acme\n${ID}\n${parts.taskId}\nfu_boss`)
      .digest("base64url"),
  );
  const context = taskContext({ ...parts, signature });
  expect(context).toBe(
    `v1.${Buffer.from("租户-acme").toString("base64url")}.${ID}.${parts.taskId}.${signature}`,
  );
  expect(parseTaskContext(context)).toEqual({ ...parts, signature });
  // The longest tenant the configuration allows still fits in 200 characters.
  const widest = taskContext({ ...parts, tenantId: "x".repeat(48), signature });
  expect(widest.length).toBeLessThanOrEqual(200);
  expect(parseTaskContext(widest)?.tenantId).toBe("x".repeat(48));
  for (const bad of [
    context.replace("v1.", "v2."),
    `${context}.x`,
    context.replace(ID, "not-a-uuid"),
    context.replace(parts.taskId, "A".repeat(32)),
    context.slice(0, -1),
    `v1.${Buffer.from("t").toString("base64")}=.${ID}.${parts.taskId}.${signature}`,
    123,
    undefined,
  ])
    expect(parseTaskContext(bad)).toBeUndefined();
});
