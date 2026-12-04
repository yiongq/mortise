# fix-rbac-rows · log

## 挑刺评审 · 2026-12-04 · 审过 05e651e
评审：新上下文的子 agent（Opus），没参与起草。角度：正确性、权限安全、测试、范围、兼容。
结论：要先改；没有 blocker。P1–P4 都复现了；改成严格模式后 `RowRule` 的类型不变（tsc 比过）。
突变：无（审 spec）
- [major] 规矩 2、3 写不成会红会绿的测试，plan 却要求给三条规矩都写测试 · 证据：规矩 2 在有 bug 的代码上就成立（P1 的加载结果只有 field、equals），规矩 3 是看 diff 才知道的事 · 已修：删掉规矩 2；规矩 3 挪进「不做」，并写成 plan 第 3 步的评审核对项
- [major] 定级表把「别的层变成不拒绝不认识的键」定成 major，但角色层失守比 rows 条目失守放得更多 · 证据：角色层非严格时 `rwos` 被丢，rows 变成空数组，`applyRowRules` 返回整张表 · 已修：顶层和角色层挪进 blocker，major 只留审批条目和审批条件
- [建议] 「只会少给，不会多给」说得太宽；「故意写宽规则不防」没写进「给你看的一页」 · 证据：`matchesRow` 只做相等比较，`equals` 填错值或字段名写成另一个存在的字段会多给 · 已修：改写那一条，补一条
- [建议] 验收 3 的角色名 `a`、`b` 断言是空的；验收 5 的演示系统测试不该放 tests/core · 证据：只含角色 b 的报错文字 `includes("a")` 也是 true · 已修：角色名改成 `alpha`、`bravo`，验收 2 补 `roles`，演示系统那一半放 `tests/server/demo.test.ts`
- [建议] 「抛出的错误和其它层是同一种」没有验收守着，决策理由「调用方已经在接」在代码里找不到依据 · 证据：`packages/*/src` 里没有接这种错误的代码 · 已修：删掉那句，自定项改成「不另包一层，spec 只规定报错文字」
- [建议] 页头写「增补」，实际换掉了 00 的一句话，不该由 agent 自定 · 证据：流程文档「改动两条路」里增补的字面是「只加不减」 · 交 owner：出决策卡 D1
- [建议] plan「交接」说结论在 log.md，但那时还没有 log.md · 证据：05e651e 上没有这个文件 · 已修：补了本文件
- 既有问题（不属于这份 spec）：`checkPreimage` 收到 undefined 时写操作不做行归属预检 · 记进总参考「以后再说」

## 可测性试译 · 2026-12-04 · 审过 606e60f
试译：新上下文的子 agent（Sonnet），只读 spec.md。
- 验收 1、规矩 · 没有一份已知合法的完整配置，造不出「合法基线 + 一个多余键」 · 改了 spec：「接口」补上权限配置的完整形状和一份合法的最小配置，写明「多了某个键」指在合法配置上只加这一个键
- 验收 2 · 位置的格式没定，短词做子串容易碰巧命中 · 改了 spec：「接口」写明一律按子串判断、格式不规定；键名换成 `operator`，写明第 1 条合法
- 验收 3 · `op`、`mode`、`like` 做子串易被别的词命中；没说键要和角色成组出现 · 改了 spec：键名换成 `operator`、`matchMode`、`pattern`；不改：键和角色成组出现是报错格式，spec 有意不规定
- 验收 4 · 「报错」指 message 还是整个错误对象没说 · 改了 spec：「接口」写明只指 `message` 这段文本
- 验收 5 · 结果里 rows 的位置、怎么比、`equals` 覆盖哪几种没写 · 改了 spec：写明 `返回值.roles[角色名].rows` 深度相等，三种 `equals` 各一条
- 验收 5 · `createRuntimeSystems` 出自哪、同步还是异步、要不要别的环境没写 · 改了 spec：写明模块路径、同步、不需要数据库；「给你看的一页」第 5 条改成「演示系统自带的配置照常加载」
- 规矩 · 审批条目和审批条件的合法形状没有 · 改了 spec：见「接口」补的完整形状
- 规矩 · 「带 `when` 的审批条目」和 00 增补里的「审批条目」说法不一 · 改了 spec：两处统一成「写成 `{ tool, when }` 的审批条目」
- 规矩 · 五层是穷举还是举例没说，`mask` 算不算 · 改了 spec：写明一共五层，`mask` 的条目和字符串审批条目不是对象、不在其内

## 评审 · 2026-12-04 · 审过 21de5b3
结论：通过    评审：三个视角各派一个新上下文的子 agent，只读评审包：对照 spec（Opus）、安全（Opus）、突变（Sonnet）；汇总评审 Opus 5.5（claude-opus-5-5），读评审包、三个视角的回复原文和作者的处置，用 git show 核对了 ae3c241、a61327b，在 $TMPDIR 的 git archive 副本里重打了相关突变；主工作区 a61327b 上 guard.test.ts、demo.test.ts 78 条全过；没有 PR，未开自动合并
突变：突变视角出 11 个（M1–M11，块登记在下面），首跑存活 2 个（M8、M9；首跑只跑了 guard.test.ts 和 demo.test.ts 共 62 条），其余 9 个首跑即红。处理：作者在 ae3c241 补了审批条件十种写法的用例；汇总评审在 a61327b 的副本上重打 M8、M9，分别被「审批条件写成 signal lt」「审批条件写成 anyOf」两条新用例打红。另在 21de5b3 的副本上跑全量 unit，M8 被 roles.test.ts「01 验收 17: 加载 signal lt 条件要求来源唯一、非空且拒绝未知键」、M9 被 guard.approval.test.ts「01 验收 17: anyOf 审批条件拒绝多余字段」打红，按全量算本来就不存活（其余 4 条失败是副本环境造成的，打突变前后相同）。安全视角自己出了 15 个（它编号的 M7 是等价突变，M8 和删布尔键那个存活，a61327b 补了用例，汇总评审重打同类写法都红），对照 spec 视角自己出了 16 个（rbac.ts 15 个、演示配置 1 个，全红）；这两个视角没按登记格式给出块，不登记，它们的编号和下面登记的 M 号无关
发现：
- [major] 突变视角报：「审批条件」这一层的严格只被测了十个分支里的一个。规矩测试里 `when` 固定是 `{ field: "amount", gt: 1 }`，只碰到 `{field, gt}`；`{field, gte|lt|lte}`、`{signal, gt|gte|lt|lte}`、`anyOf`、`allOf` 这九支去掉 `.strict()` 都不会变红。加新分支时抄漏 `.strict()` 是正常维护会犯的错，按定级表算「审批条件变成不拒绝不认识的键」。行为上已核实：M8 下 `{signal:"s", lt:1, unknownKey:1}` 加载成功，输出里 `unknownKey` 被悄悄丢掉；M9 下 `{anyOf:[...], unknownKey:1}` 加载成功。未变异的代码对这两种输入都拒绝 · 证据：M8、M9 首跑存活（`guard.test.ts` 与 `demo.test.ts` 共 62 条全过） · 已修 ae3c241（tests/core/guard.test.ts 新增一组用例，把审批条件的十种写法各试一遍）；核对：重打 M8、M9 各被新用例打红，见「突变：」行
- [建议] 安全视角报：刻意构造的多余内容仍能通过 `loadRbacConfig`，并被悄悄丢掉：自有或原型上的不可枚举键、Symbol 键、Proxy 的 ownKeys 或属性描述 trap、类原型上的 getter 或方法、Map 条目。spec 的「代价和已知限制」只写了「不经过 loadRbacConfig 手拼」，没写这种经过它的情况，建议补一行 · 证据：探针 probe.ts 里 C-nonenum、D-symbol、G-proxy、F-class proto getter/method、B-proto non-enum、F-exotic Map 这几行在 HEAD 都是 `ACCEPT [["field","equals"]]` · 已修 a61327b（spec 的「代价和已知限制」和「不防什么」各补一句，记了修订记录）
- [建议] 安全视角报：验收 3 的测试每个角色只放一处错。把报错改成「每个角色只留第一条 issue」的突变 M8（安全视角自己的编号，不是下面登记的 M8）能存活，而它会吞掉同一角色里的第二条错规则，正是「多处写错只报一部分」 · 证据：M8 下 184 个用例全过；探针 probe4：同一角色两条错规则，message 里有 `opA`，没有 `opB` · 已修 a61327b（新增用例：同一个角色里两条写错的规则都报）；核对：同类突变被「fix-rbac-rows 验收 3: 同一个角色里两条写错的规则都报」打红
- [建议] 安全视角报：测试里多余键的值只用过字符串、数字和对象。一个突变先删掉值为布尔的键再做严格校验，能存活，会把 `{ field: "status", equals: "closed", negate: true }` 读成「status 等于 closed」，和本意正相反 · 证据：这个突变（rbac-mb.ts）下 184 个用例全过；探针 probe3 输出 `ACCEPT [{"field":"status","equals":"closed"}]`，HEAD 是拒的 · 已修 a61327b（新增一组用例：多余键的值是 true、false、null、0、{}、[] 时一样报错）；核对：同类突变被其中值为 true、false 的两条打红
既有问题：
- [既有] 安全视角报：从 JSON 读进来、角色名就叫 `__proto__` 的角色，zod 的 record 解析会悄悄跳过（`Reflect.ownKeys` 循环里遇到 `__proto__` 直接 continue），它的 rows 根本不校验，带 `op` 也能加载。效果是这个角色消失：`guard.ts` 里 `findRole` 用 `Object.hasOwn` 查角色，查不到就按 unknown_role 拒绝，只会少给，不会多给 · 证据：probe2 的「role NAME __proto__ (record key) w/ bad row」在 e24158e 和 21de5b3 上都是 `ACCEPT roles=[]`
- [既有] 安全视角报：角色层把 `rows` 拼错时，如果这个错键是不可枚举的或 Symbol 键，照样能加载，角色得到 `rows=[]`，等于没有行过滤。属于刻意构造 · 证据：probe2 的「non-enumerable rwos」和「Symbol rows key」在 e24158e 和 21de5b3 上都是 ACCEPT

docs-sync 的警告：overview.md 只在模块表里写了 `packages/core/src/rbac.ts` → `loadRbacConfig`，没写 rows 条目遇到不认识的键怎么处理，不用改（对照 spec、安全两个视角都核过）。
单点核对：ae3c241 · tests/core/guard.test.ts：五层规矩用例里「审批条件」那一行换成审批条件十种写法各一条（field、signal 各配 gt、gte、lt、lte，加 anyOf、allOf），删掉的那行和新的「field gt」同形，没有改弱；副本上重打 M8、M9 各被新用例打红 · 通过
单点核对：a61327b · spec.md 的「代价和已知限制」「不防什么」各补一句刻意构造的对象不在检查范围内、修订记录记一行，和定级表「建议」那一行一致，属澄清；tests/core/guard.test.ts 新增「同一个角色里两条写错的规则都报」和多余键的值为 true、false、null、0、{}、[] 的六条，只增不删，同类突变都打红；master-reference.md 只在「以后再说」加一行 · 通过

### 突变 M1 · fix-rbac-rows 验收 1 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
  })
  .strict();

/**
 * 分级审批条件：
```
改成：
```ts
  });

/**
 * 分级审批条件：
```
这是 `rowRuleSchema` 去掉 `.strict()`，同时盯着规矩里「rows 的条目」那一层。
首跑：红（6 条：验收 1、2、3、4、6，以及规矩「rows 的条目」）

### 突变 M2 · fix-rbac-rows 验收 2 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
export function loadRbacConfig(input: unknown): RbacConfig {
  return rbacConfigSchema.parse(input);
}
```
改成：
```ts
export function loadRbacConfig(input: unknown): RbacConfig {
  const result = rbacConfigSchema.safeParse(input);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => {
      const where = issue.path.filter((segment) => typeof segment === "string").join(".");
      return `${where}: ${issue.message}`;
    });
    throw new Error(lines.join("\n"));
  }
  return result.data;
}
```
报错里的位置只丢掉数组下标。
首跑：红（验收 2）

### 突变 M3 · fix-rbac-rows 验收 3 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
export function loadRbacConfig(input: unknown): RbacConfig {
  return rbacConfigSchema.parse(input);
}
```
改成：
```ts
export function loadRbacConfig(input: unknown): RbacConfig {
  const result = rbacConfigSchema.safeParse(input);
  if (!result.success) throw new Error(JSON.stringify(result.error.issues.slice(0, 1)));
  return result.data;
}
```
只报第一条问题。
首跑：红（验收 3）

### 突变 M4 · fix-rbac-rows 验收 4 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
export function loadRbacConfig(input: unknown): RbacConfig {
  return rbacConfigSchema.parse(input);
}
```
改成：
```ts
export function loadRbacConfig(input: unknown): RbacConfig {
  const result = rbacConfigSchema.safeParse(input);
  if (!result.success) {
    throw new Error(`${result.error.message}\n配置内容：${JSON.stringify(input)}`);
  }
  return result.data;
}
```
报错里附上整份输入。
首跑：红（验收 4）

### 突变 M5 · fix-rbac-rows 验收 5 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
  })
  .strict();

/**
 * 分级审批条件：
```
改成：
```ts
  })
  .strict()
  .transform((row) => ({ field: row.field, equals: String(row.equals) }));

/**
 * 分级审批条件：
```
合法配置加载后，`equals` 里的数字被改成字符串。
首跑：红（验收 5「写对的配置加载结果和输入相同」）

### 突变 M6 · fix-rbac-rows 验收 6 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
export function loadRbacConfig(input: unknown): RbacConfig {
  return rbacConfigSchema.parse(input);
}
```
改成：
```ts
function copyConfig(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyConfig);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      out[key] = copyConfig((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function loadRbacConfig(input: unknown): RbacConfig {
  return rbacConfigSchema.parse(copyConfig(input));
}
```
解析前先做一次防御性深拷贝，拷贝时 `out["__proto__"] = ...` 变成设原型，自有键被丢掉。
首跑：红（验收 6）

### 突变 M7 · fix-rbac-rows 规矩 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
    approver: z.boolean().default(false),
  })
  .strict();
```
改成：
```ts
    approver: z.boolean().default(false),
  });
```
这是 `roleRuleSchema` 去掉 `.strict()`。
首跑：红（规矩「角色」；旧用例「配置错字必须在加载时拒绝」的 `aproval`、`rwos` 也红）

### 突变 M8 · fix-rbac-rows 规矩 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
    z.object({ signal: z.string().min(1), lt: z.number() }).strict(),
```
改成：
```ts
    z.object({ signal: z.string().min(1), lt: z.number() }),
```
审批条件的 `{ signal, lt }` 这一支去掉 `.strict()`。
首跑：存活（62 条全过，退出码 0）

### 突变 M9 · fix-rbac-rows 规矩 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
    z.object({ anyOf: z.array(approvalConditionSchema).min(1) }).strict(),
```
改成：
```ts
    z.object({ anyOf: z.array(approvalConditionSchema).min(1) }),
```
审批条件的 `anyOf` 这一支去掉 `.strict()`。
首跑：存活（62 条全过）

### 突变 M10 · fix-rbac-rows 规矩 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
    roles: z.record(z.string().min(1), roleRuleSchema),
  })
  .strict();
```
改成：
```ts
    roles: z.record(z.string().min(1), roleRuleSchema),
  });
```
这是 `rbacConfigSchema` 去掉 `.strict()`。
首跑：红（规矩「顶层」；旧用例「顶层多余字段」也红）

### 突变 M11 · fix-rbac-rows 规矩 · 门禁 test
文件：packages/core/src/rbac.ts
原文：
```ts
  z.object({ tool: z.string().min(1), when: approvalConditionSchema }).strict(),
```
改成：
```ts
  z.object({ tool: z.string().min(1), when: approvalConditionSchema }),
```
这是写成 `{ tool, when }` 的审批条目去掉 `.strict()`。
首跑：红（规矩「写成 { tool, when } 的审批条目」）

## 验收 · 2026-12-04
走查：agent 在本机、提交 b036bd1 上当着 owner 跑命令，原始输出贴在对话里。没有界面，录制是命令和输出的原样留档：`.sdd/local/walkthrough/fix-rbac-rows/run-1.txt`（脚本是同目录的 `walk.ts`）。
- 场景一 · 写错键的配置加载报错，报错里有角色、第几条、键名，多处写错一次报全，不带出键的值，`__proto__` 键同样被拒（验收 1、2、3、4、6）· owner：「都对」
- 场景二 · 写对的配置原样加载，演示系统自带的配置照常加载（验收 5）· owner：「都对」
- 当场记下的不对之处：没有。
- owner 的批准：第一句「都对，改 implemented」没点名这份 spec，被 approval 检查拦下；owner 随后回「fix-rbac-rows 改 implemented」。

