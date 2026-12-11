# write-row-check · plan

## 当前 / 需要你
当前：spec 是 draft，D1 已定（选 A）；挑刺评审和可测性试译都做完、逐条处置了（log.md），等 owner 批 ready。
需要你：读 spec 的「给你看的一页」，回一句「write-row-check 改 ready」。另外知会一声，不用定：挑刺评审报了一条碰权限的既有问题——以后有前像的更新工具，前像核过后不再查改后的结果，能把自己的行改到范围之外。现在没有更新工具，碰不到；已写进 spec 的「代价和已知限制」，收尾时记进「以后再说」，做第一个更新工具时处理。

## 步骤
- [x] 1. 核实前提，跑探针 P1 到 P5（evidence.md）
- [ ] 2. owner 定 D1；挑刺评审和可测性试译，处置记进 log.md；请 owner 批 ready
  - [x] 2.1 D1 已定（选 A）
  - [x] 2.2 挑刺评审、可测性试译，逐条处置
  - [ ] 2.3 owner 批 ready
- [ ] 3. 核心：写验收 1 到 5 和 9 的测试（`tests/core/`，用例名带「write-row-check 验收 N」，验收 1 带「复现」），确认 1、2 是红的；改 `packages/core/src/guard.ts` → `filterResult` 和 `packages/core/src/governance.ts` → `executeWriteTransaction`，全绿
- [ ] 4. 飞书：在 `tests/connectors/feishu.core.test.ts` 写验收 6 到 8 的测试、`tests/connectors/feishu.test.ts` 写验收 10 的测试，确认 6 是红的；`packages/connectors/src/feishu.ts` → `createFeishuConnector` 实现 `preimage`，全绿；同一个 PR 改 `docs/architecture/overview.md` 里写连接器约定的地方（如有）
- [ ] 5. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 6. 准备走查：带 owner 看两个场景（越权的飞书新建第一次就被拒、审批人那边没有单；本人范围的新建照常审批写入），都有自动测试守着，agent 先自己走通一遍
- [ ] 7. owner 验收 → 改 Status

## 交接
2026-12-11：已完成：探针 P1 到 P5；spec、决策卡（D1 已定 A）、evidence；挑刺评审（1 条 major、7 条建议，全修）和可测性试译（11 条，全改进 spec），记录在 log.md。00 和 feishu-connector 页头加了 `Changed by`，总参考「当前阶段的 spec」加了一行。半成品：无代码改动；都只在本地分支，没推。下一步：owner 批 ready 后，先把只含文档的 spec PR 合进 main，再从 main 起分支做第 3 步。收尾的 PR 里要把总参考「以后再说」里「连接器没给前像时…」那一行换成指向这份的链接、改准措辞，并加一条「有前像的更新工具核过前像后不查改后结果」；实现过程中不动它。

## Open
（无）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | write-row-check 验收 1: 复现 没前像的写返回列表时必须整笔拒绝 | test | — |
| 2 | 集成 | write-row-check 验收 2: 没前像的写返回全匹配列表或空列表也拒绝 | test | — |
| 3 | 集成 | write-row-check 验收 3: 没前像的写返回不匹配的对象或 null 整笔回滚 | test | — |
| 4 | 集成 | write-row-check 验收 4: 没前像的写返回匹配的对象照常提交 | test | — |
| 5 | 集成 | write-row-check 验收 5: 无行规则或前像已核过时列表结果照常 | test | — |
| 6 | 集成 | write-row-check 验收 6: 飞书越权新建第一次就拒且不建审批单 | test | — |
| 7 | 集成 | write-row-check 验收 7: 飞书本人范围新建照常审批写入 | test | — |
| 8 | 集成 | write-row-check 验收 8: 飞书输入不合法时报输入错不报越权 | test | — |
| 9 | 集成 | write-row-check 验收 9: 读工具的行过滤不变 | test | — |
| 10 | 单元 | write-row-check 验收 10: 飞书新建的前像和写结果、发件箱内容一致 | test | — |
