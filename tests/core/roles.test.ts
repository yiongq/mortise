// 来源：mcp-foundry · packages/core/src/roles.test.ts · 5a53f06
import { assert, expect, it } from "vitest";
import { z } from "zod";
import * as guard from "../../packages/core/src/guard.js";
import {
  evalApprovalCondition,
  loadRbacConfig,
  roleForSystem,
  roleRequiresApproval,
  withSystemRole,
} from "../../packages/core/src/rbac.js";
import type { Principal } from "../../packages/core/src/types.js";

const { allowedTools, authorizeTool } = guard;
const multiHat: Principal = {
  tenantId: "tenant-test",
  userId: "e004",
  via: "test",
  role: "hr_admin",
  rolesBySystem: { crm: "sales_manager" },
};
function binding(system: string, role: string, tool: string): guard.SystemBinding {
  return {
    connector: {
      system,
      tools: () => [
        { name: tool, description: tool, input: z.object({}), output: z.unknown(), effect: "read" },
      ],
      execute: async () => ({ data: null }),
    },
    rbac: loadRbacConfig({ roles: { [role]: { tools: [tool], approver: system === "crm" } } }),
  };
}
const hr = binding("hr", "hr_admin", "read_hr");
const crm = binding("crm", "sales_manager", "read_crm");

it("01 验收 17: rolesBySystem 命中用系统角色，未命中回落缺省", () => {
  expect(roleForSystem(multiHat, "crm")).toBe("sales_manager");
  expect(roleForSystem(multiHat, "hr")).toBe("hr_admin");
});
it("01 验收 17: 单角色在所有系统沿用缺省角色", () => {
  const single = { ...multiHat, rolesBySystem: undefined };
  expect(roleForSystem(single, "crm")).toBe("hr_admin");
  expect(roleForSystem(single, "hr")).toBe("hr_admin");
});
it("01 验收 17: withSystemRole 保留身份和租户，覆盖时复制否则保留引用", () => {
  expect(withSystemRole(multiHat, "crm")).toEqual({ ...multiHat, role: "sales_manager" });
  expect(withSystemRole(multiHat, "crm")).not.toBe(multiHat);
  expect(withSystemRole(multiHat, "hr")).toBe(multiHat);
  expect(multiHat.role).toBe("hr_admin");
});
it("01 验收 17: 多帽子在 HR 按 hr_admin 放行", () => {
  expect(authorizeTool(hr, multiHat, "read_hr")).toMatchObject({
    kind: "allowed",
    principal: { role: "hr_admin" },
  });
});
it("01 验收 17: 多帽子在 CRM 按 sales_manager 放行并解析审批权", () => {
  expect(authorizeTool(crm, multiHat, "read_crm")).toMatchObject({
    kind: "allowed",
    role: { approver: true },
    principal: { role: "sales_manager" },
  });
  expect(authorizeTool(hr, multiHat, "read_hr")).toMatchObject({
    kind: "allowed",
    role: { approver: false },
  });
});
it("01 验收 17: 无系统角色的 HR 管理员进入 CRM 仍然 unknown_role", () => {
  expect(authorizeTool(crm, { ...multiHat, rolesBySystem: undefined }, "read_crm")).toEqual({
    kind: "refusal",
    reason: "unknown_role",
    rule: "role:hr_admin",
  });
});
it("01 验收 17: allowedTools 按目标系统角色收窄", () => {
  expect(allowedTools(crm, multiHat).map((t) => t.name)).toEqual(["read_crm"]);
  expect(allowedTools(crm, { ...multiHat, rolesBySystem: undefined })).toEqual([]);
});
it("mcp-consent 验收 4、12: 通配角色按目标系统逐项说明写入，信号条件不预判", () => {
  // 旧版没有此导出，重放时应由用例断言失败，避免在类型检查阶段中断。
  const writeApprovalMode = "writeApprovalMode" in guard && guard.writeApprovalMode;
  assert(typeof writeApprovalMode === "function", "应提供写入审批规则分类");
  const target = binding("crm", "sales_manager", "save");
  const base = target.connector.tools()[0];
  const specs = ["save", "send", "draft"].map((name) => ({
    ...base,
    name,
    effect: "write" as const,
  }));
  target.connector.tools = () => specs;
  target.rbac = loadRbacConfig({
    roles: {
      sales_manager: {
        tools: "*",
        approval: ["save", { tool: "send", when: { signal: "count", gte: 3 } }],
      },
      hr_admin: { tools: "*", approval: [] },
    },
  });
  expect(allowedTools(target, multiHat)).toEqual(specs);
  expect(specs.map(({ name }) => writeApprovalMode(target, multiHat, name))).toEqual([
    "required",
    "conditional",
    "none",
  ]);
  expect(writeApprovalMode(target, { ...multiHat, rolesBySystem: undefined }, "save")).toBe("none");
  expect(
    writeApprovalMode(target, { ...multiHat, rolesBySystem: { crm: "missing" } }, "save"),
  ).toBeUndefined();
  expect(specs.every((spec) => !("approvalMode" in spec))).toBe(true);
});
it("01 验收 17: 角色和系统名不从对象原型继承权限", () => {
  expect(roleForSystem(multiHat, "toString")).toBe("hr_admin");
  expect(authorizeTool(hr, { ...multiHat, role: "constructor" }, "read_hr")).toEqual({
    kind: "refusal",
    reason: "unknown_role",
    rule: "role:constructor",
  });
  expect(allowedTools(hr, { ...multiHat, role: "toString" })).toEqual([]);
});

it("01 验收 17: 多帽子白名单拒绝串使用解析后的系统角色", () => {
  expect(authorizeTool(crm, multiHat, "read_hr")).toEqual({
    kind: "refusal",
    reason: "tool_not_allowed",
    rule: "tools:sales_manager",
  });
});

it("01 验收 17: 多帽子未知角色拒绝串使用解析后的系统角色", () => {
  expect(authorizeTool(crm, { ...multiHat, rolesBySystem: { crm: "ghost" } }, "read_crm")).toEqual({
    kind: "refusal",
    reason: "unknown_role",
    rule: "role:ghost",
  });
});

it.each([
  ["gt", 3, false, 4, true],
  ["gte", 2, false, 3, true],
  ["lt", 2, true, 3, false],
  ["lte", 3, true, 4, false],
] as const)(
  "01 验收 17: signal 的 %s 比较经配置加载后保留数值边界",
  (operator, first, firstExpected, second, secondExpected) => {
    const loaded = loadRbacConfig({
      roles: {
        r: {
          tools: "*",
          approval: [{ tool: "refund", when: { signal: "count", [operator]: 3 } }],
        },
      },
    }).roles.r;
    expect(roleRequiresApproval(loaded, "refund", { args: {}, signals: { count: first } })).toBe(
      firstExpected,
    );
    expect(roleRequiresApproval(loaded, "refund", { args: {}, signals: { count: second } })).toBe(
      secondExpected,
    );
  },
);

it.each(["gt", "gte", "lt", "lte"] as const)(
  "01 验收 17: 加载 signal %s 条件要求来源唯一、非空且拒绝未知键",
  (operator) => {
    for (const when of [
      { field: "count", signal: "count", [operator]: 2 },
      { [operator]: 2 },
      { signal: "", [operator]: 2 },
      { signal: "count", [operator]: 2, unexpected: true },
      { signal: "count", [operator]: "2" },
      { signal: "count", [operator]: Infinity },
    ]) {
      expect(() =>
        loadRbacConfig({ roles: { r: { tools: "*", approval: [{ tool: "refund", when }] } } }),
      ).toThrow();
    }
  },
);

it.each([undefined, "oops", null, "", "0", true, false, [], {}, Number.NaN, Infinity, -Infinity])(
  "01 验收 17: signal 非有限数值不由同名参数补成免审 %j",
  (count) => {
    expect(
      evalApprovalCondition(
        { signal: "count", gte: 2 },
        { args: { count: 0 }, signals: { count } },
      ),
    ).toBe(true);
  },
);

it("01 验收 17: signal 不读取继承属性或同名调用参数", () => {
  expect(
    evalApprovalCondition(
      { signal: "count", gte: 2 },
      { args: { count: 0 }, signals: Object.create({ count: 0 }) },
    ),
  ).toBe(true);
});
