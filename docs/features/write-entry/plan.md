# write-entry · plan

## 当前 / 需要你
当前：spec 是 draft，可以批了。三张决策卡都按推荐定了；探针 P1 跑过；挑刺评审（4 条 major 已修）和可测性试译（21 条已处置）都做完，记录在 log.md。探针 P2 还没跑，它只影响工具说明那句话怎么写。
需要你：读 spec 开头「给你看的一页」和 decisions.md 的「agent 自定」（9 项），同意的话回一句「write-entry 改 ready」。P2 要你在场、用你的 Claude Code 连本机服务，定个时间。

## 步骤
- [x] 1. owner 回决策卡；跑探针 P1（evidence.md），结果填进 evidence.md，照「结果是 X 就改什么」改 spec（P2 挪到步骤 3 之后）
- [ ] 2. 挑刺评审和可测性试译，带证据的发现修进 spec，记录进 log.md；之后请 owner 批 ready
- [ ] 3. 写工具的防重值：`tools/list` 的输入格式和说明、`tools/call` 拿掉防重值再校验、传给核心。先写验收 1 到 5、7 的测试（`tests/server/write-entry.test.ts`，用例名带「write-entry 验收 N」），看它红再写实现。做完后问 owner 的时间跑探针 P2
- [ ] 4. 防重冲突的结果：`TOOL_RESULT_SCHEMA` 加可选的 `code`，MCP 入口接住 `IdempotencyConflictError`。先写验收 6 的测试，再实现
- [ ] 5. 保留的名字：建服务时检查。先写验收 9 的测试，再实现
- [ ] 6. 查审批状态的内置工具。先写验收 10、11、12 的测试，再实现
- [ ] 7. HTTP 不变的守卫测试（验收 8）；和真的核心一起走完整流程（验收 13、14，`tests/server/write-entry.core.test.ts`）
- [ ] 8. 同一个 PR 里更新文档：`docs/architecture/overview.md`（去掉「还没有的」里的统一写入入口，MCP 入口一行补上内置工具）；总参考阶段表加这一份，「以后再说」里「MCP 上分不出幂等冲突」那条换成指向这份 spec，加一条「给工具加 MCP 的只读、幂等标注」；重新生成 `docs/README.md`
- [ ] 9. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置，突变编号补进验收矩阵
- [ ] 10. 准备走查：带 owner 看两个场景，确认每个都有自动测试守着。一是用 MCP 客户端连本机服务，提一条要审批的写入、查状态、批准、再调执行、再调返回上次结果（验收 13）；二是同一个防重值换了内容被认出是冲突，换一个防重值能再提一条相同的（验收 6、14）。agent 先自己开着录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-05：spec 起草、决策卡、探针 P1、挑刺评审、可测性试译都做完并提交在分支 `write-entry`（本地，没推送）。步骤 2 只差 owner 批 ready。P2 没跑：实现完步骤 3 之后本机才有带防重值的写工具可连，到时问 owner 的时间。开工前要重核 evidence.md 的 E2（模型只能填参数），它只读过文档。`research/` 下两个小程序是评审证据，跑法写在 log.md。

## Open
（无）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | write-entry 验收 1: 工具列表里的防重值和内置工具 | test | — |
| 2 | 单元 | write-entry 验收 2: 防重值传给核心，不进参数 | test | — |
| 3 | 单元 | write-entry 验收 3: 不带防重值时照旧 | test | — |
| 4 | 单元 | write-entry 验收 4: 防重值格式不对按参数错误拒绝 | test | — |
| 5 | 单元 | write-entry 验收 5: 其余参数照旧校验 | test | — |
| 6 | 单元 | write-entry 验收 6: 防重冲突能认出来 | test | — |
| 7 | 单元 | write-entry 验收 7: 读工具不收防重值 | test | — |
| 8 | 单元 | write-entry 验收 8: HTTP 接口和文档不变 | test | — |
| 9 | 单元 | write-entry 验收 9: 保留的名字被占时起不来 | test | — |
| 10 | 单元 | write-entry 验收 10: 查到审批单的状态 | test | — |
| 11 | 单元 | write-entry 验收 11: 查不到和参数错 | test | — |
| 12 | 单元 | write-entry 验收 12: 查状态只调查询 | test | — |
| 13 | 集成 | write-entry 验收 13: 提交到执行的完整流程 | test | — |
| 14 | 集成 | write-entry 验收 14: 同内容的请求共用审批单 | test | — |
