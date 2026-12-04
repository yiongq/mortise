# fix-rbac-rows · plan

## 当前 / 需要你
当前：前四步做完。评审（审过 21de5b3）结论通过；走查的两个场景 agent 已自己走通，录制在 `.sdd/local/walkthrough/fix-rbac-rows/run-1.txt`。只剩 owner 验收。
需要你：两件。一、看走查的两个场景（写错键的配置报错；写对的配置照常），各回一句对或不对，然后回一句点名的话，比如「fix-rbac-rows 改 implemented」。二、评审报了一条碰安全的既有问题，不在这份 spec 范围内：角色上把 `rows` 这个键本身拼错、而错键是代码里刻意构造的不可枚举键或 Symbol 键时，配置能加载，这个角色没有行过滤；从配置文件读出来的对象不会是这种。已记进总参考「以后再说」，请知悉，要不要提前处理由你定。

## 步骤
- [x] 1. 在 `tests/core/guard.test.ts` 写验收 1–6 和那条规矩的测试，验收 5 里 `createRuntimeSystems` 的那一半放 `tests/server/demo.test.ts`；用例名带「fix-rbac-rows 验收 N」，验收 1 的带「复现」；跑一遍，确认验收 1、2、3、4、6 是红的
- [x] 2. `packages/core/src/rbac.ts` 的 `rowRuleSchema` 设成严格模式，测试全绿；`packages/core/src/guard.ts` 不动
- [x] 3. 跑项目的检查和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置。评审另核两件：`git diff main -- packages/core/src/guard.ts` 为空；已有的行过滤测试没被改弱
- [x] 4. 准备走查：带 owner 看两个场景（写错键的配置加载报错、报错里的角色和键名；写对的配置和演示系统照常），每个都有自动测试守着，agent 先自己走通一遍
- [ ] 5. owner 验收 → 改 Status

## 交接
2026-12-04：已完成：第 1–4 步。实现是 `packages/core/src/rbac.ts` 的 `rowRuleSchema` 加严格模式；评审一轮通过（记录在 log.md，M1–M11 已登记），一条 major 和三条建议都已修（ae3c241、a61327b）。半成品：无，工作区已提交，分支 `fix-rbac-rows` 没推送。下一步：等 owner 看走查并验收，然后改 Status、把验收记进 log.md、总参考那一行按规则处理。

## Open
（无）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | fix-rbac-rows 验收 1: 复现 rows 条目多写 op 键时加载必须报错 | test | M1 |
| 2 | 单元 | fix-rbac-rows 验收 2: 报错里有 roles、角色名、rows、条目下标和键名 | test | M2 |
| 3 | 单元 | fix-rbac-rows 验收 3: 多处写错一次全报 | test | M3 |
| 4 | 单元 | fix-rbac-rows 验收 4: 报错不带写错键的值 | test | M4 |
| 5 | 单元 | fix-rbac-rows 验收 5: 写对的配置加载结果和输入相同；fix-rbac-rows 验收 5: 演示系统的配置照常加载 | test | M5 |
| 6 | 单元 | fix-rbac-rows 验收 6: JSON 读进来的 __proto__ 键被拒绝 | test | M6 |
