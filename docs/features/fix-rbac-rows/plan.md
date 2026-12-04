# fix-rbac-rows · plan

## 当前 / 需要你
当前：五步全部完成，owner 2026-12-04 走查并验收，spec 已是 implemented，正文冻结。
需要你：这份没有要你做的了。评审报的那条碰安全的既有问题（刻意构造的隐藏键能让角色失去行过滤）记在总参考「以后再说」，要不要提前处理由你定。

## 步骤
- [x] 1. 在 `tests/core/guard.test.ts` 写验收 1–6 和那条规矩的测试，验收 5 里 `createRuntimeSystems` 的那一半放 `tests/server/demo.test.ts`；用例名带「fix-rbac-rows 验收 N」，验收 1 的带「复现」；跑一遍，确认验收 1、2、3、4、6 是红的
- [x] 2. `packages/core/src/rbac.ts` 的 `rowRuleSchema` 设成严格模式，测试全绿；`packages/core/src/guard.ts` 不动
- [x] 3. 跑项目的检查和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置。评审另核两件：`git diff main -- packages/core/src/guard.ts` 为空；已有的行过滤测试没被改弱
- [x] 4. 准备走查：带 owner 看两个场景（写错键的配置加载报错、报错里的角色和键名；写对的配置和演示系统照常），每个都有自动测试守着，agent 先自己走通一遍
- [x] 5. owner 验收 → 改 Status

## 交接
2026-12-04：这份做完了。已做：owner 看了走查的两个场景，回「都对」，再回「fix-rbac-rows 改 implemented」；Status 和 Approved 已改，验收记进 log.md，总参考「以后再说」里这一行已拿掉。半成品：无。分支 `fix-rbac-rows` 在本地，没推送、没合并，等 owner 说怎么合。下一步：按 owner 定的顺序，补提交钩子和 CI（先写 spec）。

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
