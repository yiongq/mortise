// 来源：mcp-foundry · packages/core/src/guard.approval.test.ts · 5a53f06
import { expect, it } from "vitest";
import { checkPreimage, needsApproval } from "../../packages/core/src/guard.js";
import {
  type ApprovalCondition,
  evalApprovalCondition,
  loadRbacConfig,
  roleHasApprovalRule,
  roleRequiresApproval,
} from "../../packages/core/src/rbac.js";
import type { Principal, ToolCall } from "../../packages/core/src/types.js";

const rbac = loadRbacConfig({
  roles: {
    sales_rep: {
      tools: ["issue_refund", "delete_contact", "list_contacts"],
      rows: [{ field: "owner_id", equals: "$self.userId" }],
      approval: [
        "delete_contact",
        {
          tool: "issue_refund",
          when: {
            anyOf: [
              { field: "amount", gt: 500 },
              { signal: "refundCountThisMonth", gte: 2 },
            ],
          },
        },
      ],
    },
    sales_manager: { tools: "*", approver: true },
  },
});
const role = rbac.roles.sales_rep;
const principal: Principal = {
  tenantId: "tenant-test",
  userId: "e007",
  role: "sales_rep",
  via: "test",
};
const call = (args: Record<string, unknown>): ToolCall => ({
  tool: "issue_refund",
  args,
  traceId: "trace-test",
});

it.each([
  [{ field: "amount", gt: 500 }, { amount: 600 }, true],
  [{ field: "amount", gt: 500 }, { amount: 500 }, false],
  [{ field: "n", gte: 2 }, { n: 2 }, true],
  [{ field: "n", gte: 2 }, { n: 1 }, false],
  [{ field: "n", lt: 2 }, { n: 1 }, true],
  [{ field: "n", lt: 2 }, { n: 2 }, false],
  [{ field: "n", lte: 2 }, { n: 2 }, true],
  [{ field: "n", lte: 2 }, { n: 3 }, false],
] satisfies [ApprovalCondition, Record<string, unknown>, boolean][])(
  "01 验收 17: 数值比较边界 %j %j → %s",
  (condition, ctx, expected) => {
    expect(evalApprovalCondition(condition, { args: ctx, signals: {} })).toBe(expected);
  },
);
it("01 验收 17: anyOf 和 allOf 支持递归组合", () => {
  const anyOf: ApprovalCondition = {
    anyOf: [
      { field: "amount", gt: 500 },
      { field: "c", gte: 2 },
    ],
  };
  expect(evalApprovalCondition(anyOf, { args: { amount: 100, c: 2 }, signals: {} })).toBe(true);
  expect(evalApprovalCondition(anyOf, { args: { amount: 800, c: 0 }, signals: {} })).toBe(true);
  expect(evalApprovalCondition(anyOf, { args: { amount: 100, c: 0 }, signals: {} })).toBe(false);
  const allOf: ApprovalCondition = {
    allOf: [
      { field: "a", gt: 1 },
      { field: "b", gt: 1 },
    ],
  };
  expect(evalApprovalCondition(allOf, { args: { a: 2, b: 2 }, signals: {} })).toBe(true);
  expect(evalApprovalCondition(allOf, { args: { a: 2, b: 0 }, signals: {} })).toBe(false);
  expect(
    evalApprovalCondition(
      { allOf: [anyOf, allOf] },
      { args: { amount: 800, c: 0, a: 2, b: 2 }, signals: {} },
    ),
  ).toBe(true);
  expect(
    evalApprovalCondition(
      { allOf: [anyOf, allOf] },
      { args: { amount: 800, c: 0, a: 2, b: 0 }, signals: {} },
    ),
  ).toBe(false);
});
it.each([undefined, "oops", null, "", "200", true, false, [], {}, Number.NaN, Infinity, -Infinity])(
  "01 验收 17: 缺失或非有限数值条件按需审批处理 %j",
  (amount) => {
    expect(
      evalApprovalCondition({ field: "amount", gt: 500 }, { args: { amount }, signals: {} }),
    ).toBe(true);
  },
);
it("01 验收 17: 缺字段和继承字段不静默免审", () => {
  expect(evalApprovalCondition({ field: "amount", gt: 500 }, { args: {}, signals: {} })).toBe(true);
  expect(
    evalApprovalCondition(
      { field: "amount", gt: 500 },
      { args: Object.create({ amount: 0 }), signals: {} },
    ),
  ).toBe(true);
});
it.each([
  { anyOf: [] },
  { allOf: [] },
  { field: "amount", gt: 5, lt: 10 },
  { field: "", gt: 5 },
  { field: "amount", gt: "5" },
  { field: "amount", gt: Infinity },
  { field: "amount", eq: 5 },
])("01 验收 17: 加载配置拒绝非法审批条件 %j", (when) => {
  expect(() =>
    loadRbacConfig({ roles: { r: { tools: "*", approval: [{ tool: "refund", when }] } } }),
  ).toThrow();
});
it("01 验收 17: 纯工具名一律涉审，无条目工具不涉审", () => {
  expect(roleRequiresApproval(role, "delete_contact", { args: {}, signals: {} })).toBe(true);
  expect(roleRequiresApproval(role, "list_contacts", { args: {}, signals: {} })).toBe(false);
  expect(roleHasApprovalRule(role, "delete_contact")).toBe(true);
  expect(roleHasApprovalRule(role, "list_contacts")).toBe(false);
});
it("01 验收 17: 条件条目按参数和信号求值", () => {
  expect(roleHasApprovalRule(role, "issue_refund")).toBe(true);
  expect(
    roleRequiresApproval(role, "issue_refund", {
      args: { amount: 200 },
      signals: { refundCountThisMonth: 0 },
    }),
  ).toBe(false);
  expect(
    roleRequiresApproval(role, "issue_refund", {
      args: { amount: 8000 },
      signals: { refundCountThisMonth: 0 },
    }),
  ).toBe(true);
  expect(
    roleRequiresApproval(role, "issue_refund", {
      args: { amount: 100 },
      signals: { refundCountThisMonth: 2 },
    }),
  ).toBe(true);
});
it("01 验收 17: 小额退款且频次未触发则免审", () => {
  expect(needsApproval(role, call({ amount: 200 }), { refundCountThisMonth: 0 })).toBe(false);
});
it("01 验收 17: 大额退款要审批", () => {
  expect(needsApproval(role, call({ amount: 8000 }), { refundCountThisMonth: 0 })).toBe(true);
});
it("01 验收 17: signal 只认连接器频次，同名参数在触发和免审两个方向均无效", () => {
  expect(
    needsApproval(role, call({ amount: 100, refundCountThisMonth: 0 }), {
      refundCountThisMonth: 2,
    }),
  ).toBe(true);
  expect(
    needsApproval(role, call({ amount: 100, refundCountThisMonth: 999 }), {
      refundCountThisMonth: 0,
    }),
  ).toBe(false);
});
it("01 验收 17: 缺 amount 字段必须审批", () => {
  expect(needsApproval(role, call({}), { refundCountThisMonth: 0 })).toBe(true);
});
it("01 验收 17: signal 缺失时同名调用参数不能补成免审", () => {
  expect(needsApproval(role, call({ amount: 100, refundCountThisMonth: 0 }))).toBe(true);
});
it.each([
  ["参数不触发而信号触发", { amount: 100 }, 800, false],
  ["参数触发而信号不触发", { amount: 800 }, 100, true],
  ["参数缺失而信号有值", {}, 100, true],
] satisfies [string, Record<string, unknown>, number, boolean][])(
  "01 验收 17: field 只看调用参数，%s",
  (_label, args, amountSignal, expected) => {
    expect(needsApproval(role, call(args), { amount: amountSignal, refundCountThisMonth: 0 })).toBe(
      expected,
    );
  },
);
it("01 验收 17: 信号缺失或不是有限数值必须审批", () => {
  expect(needsApproval(role, call({ amount: 100 }))).toBe(true);
  expect(needsApproval(role, call({ amount: 100 }), { refundCountThisMonth: Number.NaN })).toBe(
    true,
  );
  expect(
    needsApproval(role, call({ amount: 100 }), { refundCountThisMonth: "0" } as unknown as Record<
      string,
      number
    >),
  ).toBe(true);
  expect(needsApproval(role, call({ amount: 100 }), { refundCountThisMonth: Infinity })).toBe(true);
});
it("01 验收 17: 免审角色的大额退款和免审工具均直通判定", () => {
  expect(needsApproval(rbac.roles.sales_manager, call({ amount: 8000 }))).toBe(false);
  expect(needsApproval(role, { tool: "list_contacts", args: {}, traceId: "trace-test" })).toBe(
    false,
  );
});
it("01 验收 17: 目标不存在返回不带 data 的 row_denied", () => {
  const result = checkPreimage(null, role, principal);
  expect(result).toEqual({ kind: "refusal", reason: "row_denied", rule: "owner_id==$self.userId" });
  expect(result).not.toHaveProperty("data");
});
it("01 验收 17: 目标存在但非本人返回不带 data 的 row_denied", () => {
  const result = checkPreimage({ owner_id: "e999", confidential: "synthetic" }, role, principal);
  expect(result).toEqual({ kind: "refusal", reason: "row_denied", rule: "owner_id==$self.userId" });
  expect(result).not.toHaveProperty("data");
});
it("01 验收 17: mcp-foundry 守卫场景逐条通过，不存在与无权动结果相同", () => {
  const missing = checkPreimage(null, role, principal);
  const notMine = checkPreimage({ owner_id: "e999" }, role, principal);
  expect(missing.kind).toBe("refusal");
  expect(JSON.stringify(missing)).toBe(JSON.stringify(notMine));
});
it("01 验收 17: 本人目标通过预检后仍需审批", () => {
  expect(checkPreimage({ owner_id: "e007" }, role, principal)).toEqual({
    kind: "allowed",
    ownershipPreVerified: true,
  });
  expect(
    needsApproval(role, { tool: "delete_contact", args: { id: "own" }, traceId: "trace-test" }),
  ).toBe(true);
});

it("01 验收 17: allOf 经配置加载后按全部条件判定审批", () => {
  const loaded = loadRbacConfig({
    roles: {
      r: {
        tools: ["issue_refund"],
        approval: [
          {
            tool: "issue_refund",
            when: {
              allOf: [
                { field: "amount", gt: 500 },
                { signal: "count", gte: 2 },
              ],
            },
          },
        ],
      },
    },
  }).roles.r;
  expect(needsApproval(loaded, call({ amount: 600 }), { count: 2 })).toBe(true);
  expect(needsApproval(loaded, call({ amount: 100 }), { count: 2 })).toBe(false);
  expect(needsApproval(loaded, call({ amount: 600 }), { count: 1 })).toBe(false);
  // 缺值叶子仍判 true；allOf 里的另一项为 false 时，整个条件仍为 false。
  expect(needsApproval(loaded, call({ amount: 600, count: 0 }))).toBe(true);
  expect(needsApproval(loaded, call({ amount: 100, count: 0 }))).toBe(false);
  expect(needsApproval(loaded, call({}), { amount: 100, count: 1 })).toBe(false);
  expect(needsApproval(loaded, call({}))).toBe(true);
});

it("01 验收 17: anyOf 经配置加载后混用 field 和 signal 并保留缺值语义", () => {
  expect(needsApproval(role, call({ amount: 600 }), { refundCountThisMonth: 0 })).toBe(true);
  expect(needsApproval(role, call({ amount: 100 }), { refundCountThisMonth: 2 })).toBe(true);
  expect(needsApproval(role, call({ amount: 100 }), { refundCountThisMonth: 0 })).toBe(false);
  expect(needsApproval(role, call({ amount: 100, refundCountThisMonth: 0 }))).toBe(true);
  expect(needsApproval(role, call({}), { amount: 100, refundCountThisMonth: 0 })).toBe(true);
});

it("01 验收 17: 同一工具多条审批规则任一命中都需审批", () => {
  const loaded = loadRbacConfig({
    roles: {
      r: {
        tools: ["issue_refund"],
        approval: [
          { tool: "issue_refund", when: { field: "amount", gt: 500 } },
          { tool: "issue_refund", when: { signal: "count", gte: 2 } },
        ],
      },
    },
  }).roles.r;
  expect(needsApproval(loaded, call({ amount: 100 }), { count: 2 })).toBe(true);
  expect(needsApproval(loaded, call({ amount: 600 }), { count: 0 })).toBe(true);
  expect(needsApproval(loaded, call({ amount: 100 }), { count: 0 })).toBe(false);
  expect(
    needsApproval(
      { ...loaded, approval: [...loaded.approval, "issue_refund"] },
      call({ amount: 100 }),
      { count: 0 },
    ),
  ).toBe(true);
});

it.each([
  ["gte", { field: "amount", gte: 5, lt: 9 }],
  ["lte", { field: "amount", lte: 5, gt: 1 }],
  ["anyOf", { anyOf: [{ field: "amount", gt: 5 }], allOf: [{ signal: "count", gte: 2 }] }],
  ["allOf", { allOf: [{ field: "amount", gt: 5 }], unexpected: true }],
])("01 验收 17: %s 审批条件拒绝多余字段", (_label, when) => {
  expect(() =>
    loadRbacConfig({ roles: { r: { tools: "*", approval: [{ tool: "issue_refund", when }] } } }),
  ).toThrow();
});

it("01 验收 17: 审批条目拒绝 tool 和 when 之外的字段", () => {
  expect(() =>
    loadRbacConfig({
      roles: {
        r: {
          tools: "*",
          approval: [
            { tool: "issue_refund", when: { field: "amount", gt: 500 }, unexpected: true },
          ],
        },
      },
    }),
  ).toThrow();
});
