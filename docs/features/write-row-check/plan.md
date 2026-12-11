# write-row-check · plan

## 当前 / 需要你
当前：实现和评审都做完了：第 1 轮不通过（1 条 major），补测试后第 2 轮复审通过（log.md）。分支 `claude/impl-write-row-check` 只在本地，没推。
需要你：一是推送和开 PR 要你点头；二是走查验收：看两个场景（越权的飞书新建第一次就被拒、审批人那边没有单；本人范围的新建照常审批、写一条），每个场景说对或不对；都对的话回一句「write-row-check 改 implemented」。

## 步骤
- [x] 1. 核实前提，跑探针 P1 到 P5（evidence.md）
- [x] 2. owner 定 D1；挑刺评审和可测性试译，处置记进 log.md；请 owner 批 ready
  - [x] 2.1 D1 已定（选 A）
  - [x] 2.2 挑刺评审、可测性试译，逐条处置
  - [x] 2.3 owner 批 ready
- [x] 3. 核心：写验收 1 到 5 和 9 的测试（`tests/core/`，用例名带「write-row-check 验收 N」，验收 1 带「复现」），确认 1、2 是红的；在 `packages/core/src/guard.ts` 加 `filterWriteResult`（写专用，读仍走 `filterResult`），`packages/core/src/governance.ts` → `executeWriteTransaction` 改调它，全绿
- [x] 4. 飞书：在 `tests/connectors/feishu.core.test.ts` 写验收 6 到 8 的测试、`tests/connectors/feishu.test.ts` 写验收 10 的测试，确认 6 是红的；`packages/connectors/src/feishu.ts` → `createFeishuConnector` 实现 `preimage`，全绿；同一个 PR 改 `docs/architecture/overview.md` 里写连接器约定的地方（如有）
- [x] 5. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 6. 准备走查：带 owner 看两个场景（越权的飞书新建第一次就被拒、审批人那边没有单；本人范围的新建照常审批写入），都有自动测试守着，agent 先自己走通一遍
  - [x] 6.1 两个场景由验收 6、7 的测试守着；agent 2026-12-11 跑过一遍：`pnpm exec vitest run --project unit tests/connectors/feishu.core.test.ts -t "write-row-check 验收 (6|7)" --reporter=verbose`，两条都过
  - [ ] 6.2 当着 owner 跑同一条命令，逐条说要看到什么；真飞书走一遍要先问 owner（会调真接口）
- [ ] 7. owner 验收 → 改 Status

## 交接
2026-12-11：已完成：测试先行（0cafdaac）、实现（f001d033）、overview（b51881ee）、补测试（aa4baa28）、收尾文档（2942ba4e，总参考「以后再说」换成链接并加两条，`docs/README.md` 重新生成）；评审两轮，第 2 轮通过（894f14b3）。`pnpm check`、`pnpm test:pg`、spec-check 都过。半成品：无。下一步：owner 点头后推送、开 PR（门禁文件没动，评审已过）；走查按第 6.2 步，当着 owner 跑那条命令；验收后改 Status 为 implemented、加 Approved 行，和走查记录一起提交。

## Open
（无）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | write-row-check 验收 1: 复现 没前像的写返回列表时必须整笔拒绝；write-row-check 验收 1: 前像返回 undefined 也算没核过，列表和比不上的对象都整笔拒绝 | test | M1、M8 |
| 2 | 集成 | write-row-check 验收 2: 没前像的写返回全匹配列表或空列表也拒绝 | test | M2、M3 |
| 3 | 集成 | write-row-check 验收 3: 没前像的写返回不匹配的对象或 null 整笔回滚 | test | M4 |
| 4 | 集成 | write-row-check 验收 4: 没前像的写返回匹配的对象照常提交 | test | M5 |
| 5 | 集成 | write-row-check 验收 5: 无行规则或前像已核过时列表结果照常 | test | M6、M7 |
| 6 | 集成 | write-row-check 验收 6: 飞书越权新建第一次就拒且不建审批单 | test | M9、M10 |
| 7 | 集成 | write-row-check 验收 7: 飞书本人范围新建照常审批写入 | test | M11 |
| 8 | 集成 | write-row-check 验收 8: 飞书输入不合法时报输入错不报越权 | test | M12、M13 |
| 9 | 集成 | write-row-check 验收 9: 读工具的行过滤不变 | test | M14 |
| 10 | 单元 | write-row-check 验收 10: 飞书新建的前像和写结果、发件箱内容一致 | test | M15、M16 |
