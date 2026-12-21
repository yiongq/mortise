// 来源：mcp-foundry · packages/core/src/guard.ts · 5a53f06
import {
  type RbacConfig,
  type RoleRule,
  type RowRule,
  resolveSelfRef,
  roleHasGradedRule,
  roleRequiresApproval,
  withSystemRole,
} from "./rbac.js";
import type { Connector, Principal, ToolCall, ToolResult, ToolSpec } from "./types.js";

/** 仅用于说明权限。条件是否命中由实际调用时的参数和信号决定。 */
type ApprovalMode = "required" | "conditional" | "none";
export interface ApprovalPolicy {
  approvalMode(c: Connector, p: Principal, tool: string): ApprovalMode | undefined;
}

export interface SystemBinding {
  connector: Connector;
  rbac: RbacConfig;
}

type Refusal = Extract<ToolResult, { kind: "refusal" }>;
type Authorization = { kind: "allowed"; principal: Principal; role: RoleRule } | Refusal;

function findRole(rbac: RbacConfig, name: string): RoleRule | undefined {
  return Object.hasOwn(rbac.roles, name) ? rbac.roles[name] : undefined;
}

/** 解析目标系统角色，再校验工具白名单；返回供后续各层使用的角色和身份。 */
export function authorizeTool(binding: SystemBinding, raw: Principal, tool: string): Authorization {
  const principal = withSystemRole(raw, binding.connector.system);
  const role = findRole(binding.rbac, principal.role);
  if (!role) {
    return { kind: "refusal", reason: "unknown_role", rule: `role:${principal.role}` };
  }
  if (role.tools !== "*" && !role.tools.includes(tool)) {
    return { kind: "refusal", reason: "tool_not_allowed", rule: `tools:${principal.role}` };
  }
  return { kind: "allowed", principal, role };
}

/** tools/list 只呈现这个系统的角色可以调用的工具。 */
export function allowedTools(binding: SystemBinding, raw: Principal): ToolSpec[] {
  const principal = withSystemRole(raw, binding.connector.system);
  const role = findRole(binding.rbac, principal.role);
  if (!role) return [];
  const tools = binding.connector.tools();
  if (role.tools === "*") return tools;
  const allowed = new Set(role.tools);
  return tools.filter((tool) => allowed.has(tool.name));
}

/** 仅说明已授权写工具的规则，无条件条目优先，不在展示时计算信号。 */
export function writeApprovalMode(
  binding: SystemBinding,
  raw: Principal,
  tool: string,
): ApprovalMode | undefined {
  const auth = authorizeTool(binding, raw, tool);
  if (auth.kind !== "allowed") return undefined;
  if (auth.role.approval.includes(tool)) return "required";
  return roleHasGradedRule(auth.role, tool) ? "conditional" : "none";
}

/** 工具名是治理入口的路由键，同一或不同系统内重复都拒绝。 */
export function indexTools(systems: readonly SystemBinding[]): Map<string, SystemBinding> {
  const index = new Map<string, SystemBinding>();
  for (const binding of systems) {
    for (const tool of binding.connector.tools()) {
      if (index.has(tool.name)) throw new Error(`Duplicate tool name: ${tool.name}`);
      index.set(tool.name, binding);
    }
  }
  return index;
}

function rowDenial(rules: readonly RowRule[]): Refusal {
  return {
    kind: "refusal",
    reason: "row_denied",
    rule: rules.map((rule) => `${rule.field}==${rule.equals}`).join(" && "),
  };
}

function matchesRow(row: unknown, rules: readonly RowRule[], principal: Principal): boolean {
  if (typeof row !== "object" || row === null) return false;
  return rules.every((rule) => {
    const expected = resolveSelfRef(rule.equals, principal);
    if (expected === undefined || !Object.hasOwn(row, rule.field)) return false;
    const actual = (row as Record<string, unknown>)[rule.field];
    // 源系统的 id 常混用 number/string，但对象和空值不能充当身份字段。
    return (
      (typeof actual === "string" || typeof actual === "number") &&
      String(actual) === String(expected)
    );
  });
}

/** undefined 表示不适用预检；null 表示目标不存在。调用方负责取得前像和安排事务。 */
export function checkPreimage(
  preimage: unknown,
  role: RoleRule,
  principal: Principal,
): { kind: "allowed"; ownershipPreVerified: boolean } | Refusal {
  if (preimage === null) return rowDenial(role.rows);
  if (preimage === undefined || role.rows.length === 0) {
    return { kind: "allowed", ownershipPreVerified: false };
  }
  // 写入不能只过滤掉未授权行后继续：批量前像必须每一行都属于调用者。
  const matches = Array.isArray(preimage)
    ? preimage.length > 0 &&
      Array.from(preimage).every((row) => matchesRow(row, role.rows, principal))
    : matchesRow(preimage, role.rows, principal);
  if (!matches) return rowDenial(role.rows);
  return { kind: "allowed", ownershipPreVerified: true };
}

/** signals 是连接器 approvalSignals 的结果，与调用参数分开供条件按来源取值。 */
export function needsApproval(
  role: RoleRule,
  call: ToolCall,
  signals: Record<string, number> = {},
): boolean {
  return roleRequiresApproval(role, call.tool, { args: call.args, signals });
}

/** 读结果数组逐行筛，单对象不匹配则返回没有数据的拒绝。 */
export function applyRowRules(
  data: unknown,
  rules: readonly RowRule[],
  principal: Principal,
): { kind: "allowed"; data: unknown } | Refusal {
  if (rules.length === 0) return { kind: "allowed", data };
  if (Array.isArray(data)) {
    return { kind: "allowed", data: data.filter((row) => matchesRow(row, rules, principal)) };
  }
  return matchesRow(data, rules, principal) ? { kind: "allowed", data } : rowDenial(rules);
}

/** 已核前像的写结果跳过行过滤，仍必须脱敏。 */
export function filterResult(
  data: unknown,
  role: RoleRule,
  principal: Principal,
  ownershipPreVerified = false,
): Extract<ToolResult, { kind: "ok" | "refusal" }> {
  if (!ownershipPreVerified) {
    const filtered = applyRowRules(data, role.rows, principal);
    if (filtered.kind === "refusal") return filtered;
    data = filtered.data;
  }
  return { kind: "ok", data: maskFields(data, role.mask), maskedFields: [...role.mask] };
}

/**
 * 写的结果。没核过前像时，写结果就代表写进去的那一行：角色有行规则时只收一个比得上的对象，
 * 列表不滤、整个拒（滤掉不匹配的行不会撤回已经写下的它们）。读仍走 filterResult。
 */
export function filterWriteResult(
  data: unknown,
  role: RoleRule,
  principal: Principal,
  ownershipPreVerified: boolean,
): Extract<ToolResult, { kind: "ok" | "refusal" }> {
  if (!ownershipPreVerified && role.rows.length > 0 && Array.isArray(data)) {
    return rowDenial(role.rows);
  }
  return filterResult(data, role, principal, ownershipPreVerified);
}

/** 按字段名递归抹除，覆盖嵌套对象和数组；不修改连接器提供的数据。 */
export function maskFields(data: unknown, fields: readonly string[]): unknown {
  if (fields.length === 0) return data;
  const blocked = new Set(fields);
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => !blocked.has(key))
          .map(([key, nested]) => [key, walk(nested)]),
      );
    }
    return value;
  };
  return walk(data);
}
