# fix-rbac-rows · evidence

这里放这份 spec 依赖的第三方事实（库、厂商能力、版本、价格），和动手前先跑的探针。探针是动手前先做的小实验，每个都事先写好「结果是 X 就改什么」。

每条事实都附一手来源；说「不支持」的话要实际查过，查不实的标「未核实」，不当事实写进卡和 spec。

## 事实

### E1 · zod 严格对象怎么对待不认识的键
结论：zod 4.6.7 里 `z.object({...}).strict()` 遇到不认识的键会让解析失败；issue 的 `code` 是 `unrecognized_keys`，`path` 指到那个对象，`keys` 列出全部不认识的键名，`message` 只含键名、不含值。同一次解析里多个对象各自的 issue 都会报出来。`JSON.parse` 产生的 `__proto__` 自有键也算不认识的键。
一手来源：本仓库安装的 `zod@4.6.7` 实测，见 P2、P3。
核查：核实 · 起草的 agent 实跑 · 2026-12-04
什么时候重核：zod 升大版本时；或者 `package.json` 里 zod 的版本范围改动时。

## 探针

### P1 · 现在的代码是不是真的把键丢了
做什么：在 e24158e 上，用 `loadRbacConfig` 加载一条 `{ field: "amount", op: "lt", equals: 1000 }`，再用 `applyRowRules` 过滤 `[{ amount: 5 }, { amount: 1000 }]`。
结果是加载报错就改什么：这个 bug 不存在，撤掉这份 spec。
结果是加载成功且 `op` 没了就改什么：不改，按现在的 spec 做。
实际结果：2026-12-04，`pnpm exec tsx` 跑一段临时脚本。加载成功，得到 `[{"field":"amount","equals":1000}]`；过滤结果是 `[{"amount":1000}]`，金额 5 的那行被滤掉、金额 1000 的那行留下，和「小于 1000」的本意正好相反。bug 成立。

### P2 · 设成严格模式后报错里有什么
做什么：用和 `rowRuleSchema` 同形状的严格对象，放在 `roles → 角色 → rows` 的嵌套里，解析一份第 2 条带 `op` 和另一个多余键的配置。
结果是报错里没有位置或键名就改什么：spec 的「接口」和验收 2、3 改成由代码自己拼报错文字。
结果是报错里带出了键的值就改什么：验收 4 保留，实现时要自己过滤报错文字。
实际结果：2026-12-04，同上方式跑。issue 是 `{"code":"unrecognized_keys","keys":["op","secretish"],"path":["roles","r","rows",1],"message":"Unrecognized keys: \"op\", \"secretish\""}`，`message` 是这些 issue 的 JSON 文本。位置、键名都在，值不在。spec 不用改。

### P3 · `__proto__` 键会不会被漏掉
做什么：`JSON.parse('{"field":"a","equals":1,"__proto__":{"x":1}}')` 的结果交给严格对象解析。
结果是解析成功就改什么：验收 6 删掉，在「代价和已知限制」里记一条。
结果是解析失败就改什么：不改，保留验收 6。
实际结果：2026-12-04，同上方式跑。`Object.hasOwn(obj, "__proto__")` 是 true；解析失败，`Unrecognized key: "__proto__"`。保留验收 6。

### P4 · 仓库里现有的配置有没有写错键的
做什么：找出所有调用 `loadRbacConfig` 的地方（`grep -rn loadRbacConfig packages tests`）和所有写了 `rows:` 的配置，逐条看键。
结果是有写错键的就改什么：把它们列进 plan 的步骤，和代码同一个提交改掉；在「代价和已知限制」里写明。
实际结果：2026-12-04。生产代码里只有一处配置，`packages/server/src/systems.ts` → `createRuntimeSystems`，两条规则都是 `{ field: "owner", equals: "$self.userId" }`。测试里的配置（`tests/core/guard.test.ts`、`guard.approval.test.ts`、`approvals-fixture.ts`、`governance-fixture.ts`、`outbox-fixture.ts`）每条也只有 `field`、`equals`。仓库里没有 JSON 或 YAML 的权限配置文件。没有要改的。顺带查了 `packages/` 下所有 `z.object(`：除 `rowRuleSchema` 外都是严格的（`.strict()` 或 `z.strictObject`）。
