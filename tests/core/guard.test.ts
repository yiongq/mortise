// 来源：mcp-foundry · packages/core/src/guard.test.ts · 5a53f06
import { expect, it } from "vitest";
import { z } from "zod";
import {
  allowedTools,
  applyRowRules,
  authorizeTool,
  checkPreimage,
  filterResult,
  indexTools,
  maskFields,
  type SystemBinding,
} from "../../packages/core/src/guard.js";
import { loadRbacConfig, resolveSelfRef } from "../../packages/core/src/rbac.js";
import type { Principal } from "../../packages/core/src/types.js";

const principal: Principal = {
  tenantId: "tenant-test",
  userId: "e002",
  role: "employee",
  via: "test",
};
const employees = [
  { employee_id: "e001", name: "测试甲", salary: 18500, leave_days: 4 },
  { employee_id: "e002", name: "测试乙", salary: 9800, leave_days: 7 },
];
const rbac = loadRbacConfig({
  roles: {
    employee: {
      tools: ["list_employees"],
      rows: [{ field: "employee_id", equals: "$self.userId" }],
      mask: ["salary"],
    },
    hr_admin: { tools: "*" },
  },
});
const role = rbac.roles.employee;
const binding: SystemBinding = {
  rbac,
  connector: {
    system: "hr",
    tools: () =>
      ["list_employees", "get_salary"].map((name) => ({
        name,
        description: name,
        input: z.object({}),
        output: z.unknown(),
        effect: "read",
      })),
    execute: async () => ({ data: employees }),
  },
};
it("01 验收 17: 越权工具返回 tool_not_allowed 且拒绝不含 data", () => {
  const result = authorizeTool(binding, principal, "get_salary");
  expect(result).toEqual({ kind: "refusal", reason: "tool_not_allowed", rule: "tools:employee" });
  expect(result).not.toHaveProperty("data");
});
it("01 验收 17: 行级过滤只保留本人且空匹配仍返回空数组", () => {
  expect(applyRowRules(employees, role.rows, principal)).toEqual({
    kind: "allowed",
    data: [employees[1]],
  });
  expect(applyRowRules(employees, role.rows, { ...principal, userId: "missing" })).toEqual({
    kind: "allowed",
    data: [],
  });
});
it("01 验收 17: 字段脱敏移除 salary 并保留普通字段", () => {
  expect(filterResult(employees, role, principal)).toEqual({
    kind: "ok",
    data: [{ employee_id: "e002", name: "测试乙", leave_days: 7 }],
    maskedFields: ["salary"],
  });
  expect(employees[1].salary).toBe(9800);
});
it("01 验收 17: HR 管理员通配工具放行且薪资可见", () => {
  const admin = { ...principal, role: "hr_admin" };
  expect(authorizeTool(binding, admin, "get_salary").kind).toBe("allowed");
  expect(filterResult(employees[0], rbac.roles.hr_admin, admin)).toEqual({
    kind: "ok",
    data: employees[0],
    maskedFields: [],
  });
  expect(allowedTools(binding, admin)).toEqual(binding.connector.tools());
});
it("01 验收 17: 未知角色被拒且 allowedTools 返回空", () => {
  const ghost = { ...principal, role: "ghost" };
  expect(authorizeTool(binding, ghost, "list_employees")).toEqual({
    kind: "refusal",
    reason: "unknown_role",
    rule: "role:ghost",
  });
  expect(allowedTools(binding, ghost)).toEqual([]);
});
it("01 验收 17: 工具列表隐藏白名单之外的工具", () => {
  expect(allowedTools(binding, principal).map((t) => t.name)).toEqual(["list_employees"]);
});
it.each(["$self.attrs", "$self.attrs.dept", "$self.unknown", "$self"])(
  "01 验收 17: 加载配置拒绝不支持的引用 %s",
  (equals) => {
    expect(() =>
      loadRbacConfig({ roles: { lead: { tools: "*", rows: [{ field: "dept", equals }] } } }),
    ).toThrow();
  },
);
it("01 验收 17: 配置接受 userId、tenantId 和字面量并填充默认值", () => {
  expect(rbac.roles.hr_admin).toEqual({
    tools: "*",
    rows: [],
    mask: [],
    approval: [],
    approver: false,
  });
  const scoped = loadRbacConfig({
    roles: {
      r: {
        tools: [],
        rows: [
          { field: "owner", equals: "$self.userId" },
          { field: "tenant", equals: "$self.tenantId" },
          { field: "n", equals: 42 },
          { field: "state", equals: "open" },
        ],
      },
    },
  });
  expect(
    applyRowRules(
      { owner: "e002", tenant: "tenant-test", n: "42", state: "open" },
      scoped.roles.r.rows,
      principal,
    ).kind,
  ).toBe("allowed");
  expect(
    applyRowRules(
      { owner: "e002", tenant: "other", n: "42", state: "open" },
      scoped.roles.r.rows,
      principal,
    ).kind,
  ).toBe("refusal");
  expect(resolveSelfRef("$self.attrs.dept", principal)).toBeUndefined();
  expect(() => loadRbacConfig("roles: {}")).toThrow();
});
it.each([null, undefined, 42, {}, { employee_id: "other" }, { employee_id: null }])(
  "01 验收 17: 单对象不匹配或缺字段拒绝且不带数据 %j",
  (data) => {
    const result = filterResult(data, role, principal);
    expect(result).toEqual({
      kind: "refusal",
      reason: "row_denied",
      rule: "employee_id==$self.userId",
    });
    expect(result).not.toHaveProperty("data");
  },
);
it("01 验收 17: 行字段不能从原型继承或用对象伪造", () => {
  expect(applyRowRules(Object.create({ employee_id: "e002" }), role.rows, principal).kind).toBe(
    "refusal",
  );
  expect(
    applyRowRules({ employee_id: { toString: () => "e002" } }, role.rows, principal).kind,
  ).toBe("refusal");
});
it("01 验收 17: 嵌套对象数组递归移除所有敏感字段且保留原值", () => {
  const data = {
    salary: 1,
    phone: "synthetic",
    nested: [{ salary: 2, phone: "synthetic", keep: [null, 3, { salary: 4, ok: true }] }],
  };
  expect(maskFields(data, ["salary", "phone"])).toEqual({
    nested: [{ keep: [null, 3, { ok: true }] }],
  });
  expect(data.nested[0].salary).toBe(2);
  expect(maskFields(data, [])).toBe(data);
});
it("01 验收 17: 前像已核对的写结果跳过行过滤但仍脱敏", () => {
  const checked = checkPreimage(employees[1], role, principal);
  expect(checked).toEqual({ kind: "allowed", ownershipPreVerified: true });
  if (checked.kind !== "allowed") throw new Error("expected allowed");
  expect(
    filterResult({ done: true, salary: 100 }, role, principal, checked.ownershipPreVerified),
  ).toEqual({ kind: "ok", data: { done: true }, maskedFields: ["salary"] });
});
it("01 验收 17: 未提供前像仍需结果过滤，无行规则无需归属校验", () => {
  expect(checkPreimage(undefined, role, principal)).toEqual({
    kind: "allowed",
    ownershipPreVerified: false,
  });
  expect(checkPreimage({ done: true }, rbac.roles.hr_admin, principal)).toEqual({
    kind: "allowed",
    ownershipPreVerified: false,
  });
  expect(checkPreimage(null, rbac.roles.hr_admin, principal)).toEqual({
    kind: "refusal",
    reason: "row_denied",
    rule: "",
  });
});
it("01 验收 17: 批量写前像含未授权行或为空必须整体拒绝", () => {
  expect(checkPreimage(employees, role, principal).kind).toBe("refusal");
  expect(checkPreimage([], role, principal).kind).toBe("refusal");
  expect(checkPreimage([employees[1]], role, principal)).toEqual({
    kind: "allowed",
    ownershipPreVerified: true,
  });
});
it("01 验收 17: 两个系统有同名工具时建索引抛错", () => {
  expect(() =>
    indexTools([binding, { ...binding, connector: { ...binding.connector, system: "crm" } }]),
  ).toThrow("Duplicate tool name: list_employees");
  expect(() => indexTools([binding, binding])).toThrow();
  const other = {
    ...binding,
    connector: {
      ...binding.connector,
      system: "crm",
      tools: () => [{ ...binding.connector.tools()[0], name: "read_crm" }],
    },
  };
  const index = indexTools([binding, other]);
  expect([...index.keys()]).toEqual(["list_employees", "get_salary", "read_crm"]);
  expect(index.get("read_crm")).toBe(other);
  expect(index.get("list_employees")).toBe(binding);
  expect(indexTools([]).size).toBe(0);
});

it("01 验收 17: 稀疏数组前像不能跳过归属核验", () => {
  const emptySlots: unknown[] = [];
  emptySlots.length = 1;
  expect(checkPreimage(emptySlots, role, principal)).toEqual({
    kind: "refusal",
    reason: "row_denied",
    rule: "employee_id==$self.userId",
  });
  const mixedSlots: unknown[] = [employees[1]];
  mixedSlots.length = 2;
  expect(checkPreimage(mixedSlots, role, principal).kind).toBe("refusal");
});

it.each([false, true])(
  "01 验收 17: filterResult 移除多个嵌套敏感字段（前像已核验=%s）",
  (verified) => {
    const maskedRole = loadRbacConfig({ roles: { r: { tools: "*", mask: ["salary", "phone"] } } })
      .roles.r;
    const data = {
      salary: 100,
      phone: "synthetic",
      nested: { salary: 200, phone: "synthetic-nested", keep: 1 },
      items: [{ salary: 300, phone: "synthetic-item", keep: 2 }],
    };
    expect(filterResult(data, maskedRole, principal, verified)).toEqual({
      kind: "ok",
      data: { nested: { keep: 1 }, items: [{ keep: 2 }] },
      maskedFields: ["salary", "phone"],
    });
    expect(data.nested.phone).toBe("synthetic-nested");
  },
);

it("01 验收 17: 字符串身份可核验数字归属字段", () => {
  const numericPrincipal = { ...principal, userId: "42" };
  const numericRole = loadRbacConfig({
    roles: { r: { tools: "*", rows: [{ field: "owner", equals: "$self.userId" }] } },
  }).roles.r;
  expect(checkPreimage({ owner: 42 }, numericRole, numericPrincipal)).toEqual({
    kind: "allowed",
    ownershipPreVerified: true,
  });
  expect(filterResult({ owner: 42 }, numericRole, numericPrincipal)).toEqual({
    kind: "ok",
    data: { owner: 42 },
    maskedFields: [],
  });
  expect(checkPreimage({ owner: 43 }, numericRole, numericPrincipal).kind).toBe("refusal");
});

it.each([null, 42, "ok", true, [1, 2, "ok", null, false]].map((data) => ({ data })))(
  "01 验收 17: 无行规则时结果原样放行 $data",
  ({ data }) => {
    const result = filterResult(data, rbac.roles.hr_admin, principal);
    expect(result).toEqual({ kind: "ok", data, maskedFields: [] });
    if (result.kind !== "ok") throw new Error("expected ok");
    expect(result.data).toBe(data);
  },
);

it("01 验收 17: 多行规则拒绝串按配置顺序连接且不存在与越权一致", () => {
  const scoped = loadRbacConfig({
    roles: {
      r: {
        tools: "*",
        rows: [
          { field: "owner", equals: "$self.userId" },
          { field: "tenant", equals: "$self.tenantId" },
        ],
      },
    },
  }).roles.r;
  const denied = {
    kind: "refusal",
    reason: "row_denied",
    rule: "owner==$self.userId && tenant==$self.tenantId",
  };
  expect(checkPreimage(null, scoped, principal)).toEqual(denied);
  expect(checkPreimage({ owner: principal.userId, tenant: "other" }, scoped, principal)).toEqual(
    denied,
  );
  expect(filterResult({ owner: "other", tenant: principal.tenantId }, scoped, principal)).toEqual(
    denied,
  );
});

it("01 验收 17: 同一连接器工具列表内部重名也抛错", () => {
  const tool = binding.connector.tools()[0];
  const duplicate = {
    ...binding,
    connector: { ...binding.connector, tools: () => [tool, { ...tool }] },
  };
  expect(() => indexTools([duplicate])).toThrow("Duplicate tool name: list_employees");
});

it("01 验收 17: 修改 maskedFields 返回值不污染角色配置或后续结果", () => {
  const localRole = loadRbacConfig({ roles: { r: { tools: "*", mask: ["salary", "phone"] } } })
    .roles.r;
  const result = filterResult({ salary: 1, phone: "synthetic" }, localRole, principal);
  if (result.kind !== "ok") throw new Error("expected ok");
  expect(result.maskedFields).not.toBe(localRole.mask);
  result.maskedFields.splice(0, 2, "keep");
  expect(localRole.mask).toEqual(["salary", "phone"]);
  expect(filterResult({ salary: 2, phone: "synthetic", keep: 3 }, localRole, principal)).toEqual({
    kind: "ok",
    data: { keep: 3 },
    maskedFields: ["salary", "phone"],
  });
});

it.each(["$self", "$self.attrs.dept"])("01 验收 17: 手造行规则的未解析引用仍拒绝 %s", (equals) => {
  // 绕过配置加载，保护运行时防御；字符串 undefined 不能匹配未解析引用。
  const handBuilt = { ...role, rows: [{ field: "owner", equals }] };
  expect(resolveSelfRef(equals, principal)).toBeUndefined();
  expect(checkPreimage({ owner: equals }, handBuilt, principal).kind).toBe("refusal");
  expect(checkPreimage({ owner: "undefined" }, handBuilt, principal).kind).toBe("refusal");
  expect(filterResult({ owner: "undefined" }, handBuilt, principal).kind).toBe("refusal");
});

it.each(["", " ", "00"])("01 验收 17: 行规则字符串比较不把 %j 宽松等同数字零", (owner) => {
  const zeroRole = loadRbacConfig({
    roles: { r: { tools: "*", rows: [{ field: "owner", equals: 0 }] } },
  }).roles.r;
  expect(checkPreimage({ owner }, zeroRole, principal).kind).toBe("refusal");
  expect(checkPreimage({ owner: "0" }, zeroRole, principal).kind).toBe("allowed");
});

it.each([
  ["行字段", { roles: { r: { tools: "*", rows: [{ field: "", equals: 0 }] } } }],
  ["工具条目", { roles: { r: { tools: [""] } } }],
  ["角色名", { roles: { "": { tools: "*" } } }],
  ["脱敏条目", { roles: { r: { tools: "*", mask: [""] } } }],
  ["审批工具名", { roles: { r: { tools: "*", approval: [""] } } }],
])("01 验收 17: 配置拒绝空%s", (_label, input) => {
  expect(() => loadRbacConfig(input)).toThrow();
});

it.each([
  ["rwos", { roles: { r: { tools: "*", rwos: [{ field: "owner", equals: "$self.userId" }] } } }],
  ["aproval", { roles: { r: { tools: "*", aproval: ["delete"] } } }],
  ["顶层多余字段", { roles: { r: { tools: "*" } }, aproval: ["delete"] }],
])("01 验收 17: 配置错字必须在加载时拒绝 %s", (_label, input) => {
  expect(() => loadRbacConfig(input)).toThrow();
});

const legalRow = { field: "owner", equals: "$self.userId" };
const loadErrorMessage = (input: unknown): string => {
  try {
    loadRbacConfig(input);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("loadRbacConfig 没有抛错");
};

it("fix-rbac-rows 验收 1: 复现 rows 条目多写 op 键时加载必须报错", () => {
  const input = {
    roles: { r: { tools: "*", rows: [{ field: "amount", op: "lt", equals: 1000 }] } },
  };
  expect(() => loadRbacConfig(input)).toThrow();
});

it("fix-rbac-rows 验收 2: 报错里有 roles、角色名、rows、条目下标和键名", () => {
  const message = loadErrorMessage({
    roles: { clerk: { tools: "*", rows: [legalRow, { ...legalRow, operator: "lt" }] } },
  });
  for (const word of ["roles", "clerk", "rows", "1", "operator"]) expect(message).toContain(word);
});

it("fix-rbac-rows 验收 3: 多处写错一次全报", () => {
  const message = loadErrorMessage({
    roles: {
      alpha: { tools: "*", rows: [{ ...legalRow, operator: "lt", matchMode: "any" }] },
      bravo: { tools: "*", rows: [{ ...legalRow, pattern: "x%" }] },
    },
  });
  for (const word of ["alpha", "bravo", "operator", "matchMode", "pattern"])
    expect(message).toContain(word);
});

it("fix-rbac-rows 验收 4: 报错不带写错键的值", () => {
  const message = loadErrorMessage({
    roles: { r: { tools: "*", rows: [{ ...legalRow, op: "SENTINEL-7f3a" }] } },
  });
  expect(message).not.toContain("SENTINEL-7f3a");
});

it("fix-rbac-rows 验收 5: 写对的配置加载结果和输入相同", () => {
  const rows = [
    { field: "owner", equals: "$self.userId" },
    { field: "state", equals: "open" },
    { field: "n", equals: 42 },
  ];
  expect(loadRbacConfig({ roles: { r: { tools: "*", rows } } }).roles.r.rows).toEqual(rows);
});

it("fix-rbac-rows 验收 6: JSON 读进来的 __proto__ 键被拒绝", () => {
  const input: unknown = JSON.parse(
    '{"roles":{"r":{"tools":"*","rows":[{"field":"a","equals":1,"__proto__":{"x":1}}]}}}',
  );
  expect(loadErrorMessage(input)).toContain("__proto__");
});

const when = { field: "amount", gt: 1 };
it.each([
  ["顶层", (extra: object) => ({ roles: { r: { tools: "*" } }, ...extra })],
  ["角色", (extra: object) => ({ roles: { r: { tools: "*", ...extra } } })],
  [
    "rows 的条目",
    (extra: object) => ({ roles: { r: { tools: "*", rows: [{ ...legalRow, ...extra }] } } }),
  ],
  [
    "写成 { tool, when } 的审批条目",
    (extra: object) => ({
      roles: { r: { tools: "*", approval: [{ tool: "refund", when, ...extra }] } },
    }),
  ],
])("fix-rbac-rows 规矩: 权限配置的%s多一个不认识的键就拒绝", (_layer, build) => {
  expect(() => loadRbacConfig(build({}))).not.toThrow();
  expect(() => loadRbacConfig(build({ unknownKey: 1 }))).toThrow();
});

const inner = { field: "amount", gt: 1 };
it.each([
  ["field gt", { field: "amount", gt: 1 }],
  ["field gte", { field: "amount", gte: 1 }],
  ["field lt", { field: "amount", lt: 1 }],
  ["field lte", { field: "amount", lte: 1 }],
  ["signal gt", { signal: "count", gt: 1 }],
  ["signal gte", { signal: "count", gte: 1 }],
  ["signal lt", { signal: "count", lt: 1 }],
  ["signal lte", { signal: "count", lte: 1 }],
  ["anyOf", { anyOf: [inner] }],
  ["allOf", { allOf: [inner] }],
])("fix-rbac-rows 规矩: 审批条件写成 %s 时多一个不认识的键就拒绝", (_shape, condition) => {
  const build = (cond: object) => ({
    roles: { r: { tools: "*", approval: [{ tool: "refund", when: cond }] } },
  });
  expect(() => loadRbacConfig(build(condition))).not.toThrow();
  expect(() => loadRbacConfig(build({ ...condition, unknownKey: 1 }))).toThrow();
});

it("fix-rbac-rows 验收 3: 同一个角色里两条写错的规则都报", () => {
  const message = loadErrorMessage({
    roles: {
      alpha: {
        tools: "*",
        rows: [
          { ...legalRow, firstExtra: "x" },
          { ...legalRow, secondExtra: "y" },
        ],
      },
    },
  });
  for (const word of ["firstExtra", "secondExtra"]) expect(message).toContain(word);
});

it.each([[true], [false], [null], [0], [{}], [[]]])(
  "fix-rbac-rows 验收 1: 多余键的值是 %j 时一样报错",
  (value) => {
    const input = {
      roles: { r: { tools: "*", rows: [{ field: "status", equals: "closed", negate: value }] } },
    };
    expect(() => loadRbacConfig(input)).toThrow();
  },
);
