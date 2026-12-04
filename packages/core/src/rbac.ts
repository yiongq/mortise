// 来源：mcp-foundry · packages/core/src/rbac.ts · 5a53f06
import { z } from "zod";
import type { Principal } from "./types.js";

/**
 * 按目标系统解析角色：一个人可在不同系统里有不同角色（HR 的 hr_admin + CRM 的
 * sales_manager）。`rolesBySystem[system]` 优先，缺省回落到 `role`——只填 role
 * （单角色全局）与旧行为完全一致。
 */
export function roleForSystem(principal: Principal, system: string): string {
  return principal.rolesBySystem && Object.hasOwn(principal.rolesBySystem, system)
    ? (principal.rolesBySystem[system] ?? principal.role)
    : principal.role;
}

/** 返回一个「role 已按目标系统解析好」的 principal，供守卫下游统一使用（无覆盖则原样返回）。 */
export function withSystemRole(principal: Principal, system: string): Principal {
  const role = roleForSystem(principal, system);
  return role === principal.role ? principal : { ...principal, role };
}

/**
 * 行级规则：结果集中每一行的 field 必须等于 equals 解出的值。
 * equals 支持 "$self.userId" / "$self.tenantId" 引用提问人，或字面量。
 * 刻意不做表达式 DSL——可求值字符串是注入面，结构化对象不是。
 * 严格模式：条目里多写的键（如 op）要在加载时拒绝，不能悄悄丢掉后按「等于」生效。
 */
const rowRuleSchema = z
  .object({
    field: z.string().min(1),
    equals: z.union([
      z
        .string()
        .refine(
          (value) =>
            !value.startsWith("$self") || value === "$self.userId" || value === "$self.tenantId",
          "只支持 $self.userId 和 $self.tenantId",
        ),
      z.number(),
    ]),
  })
  .strict();

/**
 * 分级审批条件：field 只读调用参数，signal 只读连接器信号，求值为 true 即需审批。
 * 结构化比较，刻意不做可求值 DSL（同 rowRule：可求值字符串是注入面）。
 * 数值比较遇缺失/非数值一律判 true——fail-safe，宁可多要一次审批，不可静默放行。
 */
export type ApprovalCondition =
  | { field: string; gt: number }
  | { field: string; gte: number }
  | { field: string; lt: number }
  | { field: string; lte: number }
  | { signal: string; gt: number }
  | { signal: string; gte: number }
  | { signal: string; lt: number }
  | { signal: string; lte: number }
  | { anyOf: ApprovalCondition[] }
  | { allOf: ApprovalCondition[] };

const approvalConditionSchema: z.ZodType<ApprovalCondition> = z.lazy(() =>
  z.union([
    z.object({ field: z.string().min(1), gt: z.number() }).strict(),
    z.object({ field: z.string().min(1), gte: z.number() }).strict(),
    z.object({ field: z.string().min(1), lt: z.number() }).strict(),
    z.object({ field: z.string().min(1), lte: z.number() }).strict(),
    z.object({ signal: z.string().min(1), gt: z.number() }).strict(),
    z.object({ signal: z.string().min(1), gte: z.number() }).strict(),
    z.object({ signal: z.string().min(1), lt: z.number() }).strict(),
    z.object({ signal: z.string().min(1), lte: z.number() }).strict(),
    z.object({ anyOf: z.array(approvalConditionSchema).min(1) }).strict(),
    z.object({ allOf: z.array(approvalConditionSchema).min(1) }).strict(),
  ]),
);

/** 审批条目：字符串=该工具一律涉审；{tool, when}=分级，when 成立才涉审。 */
const approvalEntrySchema = z.union([
  z.string().min(1),
  z.object({ tool: z.string().min(1), when: approvalConditionSchema }).strict(),
]);

const roleRuleSchema = z
  .object({
    tools: z.union([z.literal("*"), z.array(z.string().min(1))]),
    rows: z.array(rowRuleSchema).default([]),
    mask: z.array(z.string().min(1)).default([]),
    /**
     * 该角色调用这些工具须先经人工审批（与 tools 白名单独立：先过白名单，再过闸门）。
     * 条目可为纯工具名（一律涉审）或 {tool, when}（分级——when 按声明的来源取值），
     * 后者即 policy-as-code 的「allow / needs-approval」分级放行（如退款按金额/频次分档）。
     */
    approval: z.array(approvalEntrySchema).default([]),
    /** 该角色是否有权批复本域的审批单（在卡片/接口回调时校验点按人身份用） */
    approver: z.boolean().default(false),
  })
  .strict();

const rbacConfigSchema = z
  .object({
    roles: z.record(z.string().min(1), roleRuleSchema),
  })
  .strict();

export type RowRule = z.infer<typeof rowRuleSchema>;
export type ApprovalEntry = z.infer<typeof approvalEntrySchema>;
export type RoleRule = z.infer<typeof roleRuleSchema>;
export type RbacConfig = z.infer<typeof rbacConfigSchema>;

export function loadRbacConfig(input: unknown): RbacConfig {
  return rbacConfigSchema.parse(input);
}

type ApprovalContext = {
  args: Record<string, unknown>;
  signals: Record<string, unknown>;
};

/** 按条件声明的来源求值，参数与信号互不顶替。缺失/非有限数值 → true（fail-safe）。 */
export function evalApprovalCondition(cond: ApprovalCondition, ctx: ApprovalContext): boolean {
  if ("anyOf" in cond) return cond.anyOf.some((c) => evalApprovalCondition(c, ctx));
  if ("allOf" in cond) return cond.allOf.every((c) => evalApprovalCondition(c, ctx));
  const source = "field" in cond ? ctx.args : ctx.signals;
  const key = "field" in cond ? cond.field : cond.signal;
  const actual = Object.hasOwn(source, key) ? source[key] : undefined;
  // 缺失/非数值：宁可判「需审批」也不静默放行（金额字段被漏传/塞成非数不应免审）
  if (typeof actual !== "number" || !Number.isFinite(actual)) return true;
  if ("gt" in cond) return actual > cond.gt;
  if ("gte" in cond) return actual >= cond.gte;
  if ("lt" in cond) return actual < cond.lt;
  return actual <= cond.lte;
}

/**
 * 该角色调用该工具（在给定上下文下）是否需要人工审批。
 * 纯工具名条目 = 一律涉审；{tool, when} 条目 = when 对 ctx 成立才涉审。
 * ctx.args 是调用参数，ctx.signals 是连接器算出的信号（如 refundCountThisMonth）。
 */
export function roleRequiresApproval(role: RoleRule, tool: string, ctx: ApprovalContext): boolean {
  for (const entry of role.approval) {
    if (typeof entry === "string") {
      if (entry === tool) return true;
    } else if (entry.tool === tool && evalApprovalCondition(entry.when, ctx)) {
      return true;
    }
  }
  return false;
}

/** 该角色是否对该工具配置了任一审批条目（决定守卫要不要去取分级信号）。 */
export function roleHasApprovalRule(role: RoleRule, tool: string): boolean {
  return role.approval.some((e) => (typeof e === "string" ? e === tool : e.tool === tool));
}

/** 纯工具名审批不参与分级锁；条件条目需要在执行事务内加锁重判。 */
export function roleHasGradedRule(role: RoleRule, tool: string): boolean {
  return role.approval.some((entry) => typeof entry !== "string" && entry.tool === tool);
}

/** 解析 equals 里的 $self 引用；解析失败返回 undefined（守卫侧按拒绝处理，不静默放行）。 */
export function resolveSelfRef(
  value: string | number,
  principal: Principal,
): string | number | undefined {
  if (typeof value === "number") return value;
  if (!value.startsWith("$self")) return value;
  if (value === "$self.userId") return principal.userId;
  if (value === "$self.tenantId") return principal.tenantId;
  return undefined;
}
