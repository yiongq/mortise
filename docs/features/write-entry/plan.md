# write-entry · plan

## 当前 / 需要你
当前：步骤 3 到 8 的代码、测试、文档都写完了，在本地分支 `write-entry` 的工作区里，还没提交。下一步是步骤 9 的独立评审，评审要绑提交号，所以先要提交。
需要你：
1. 说一声能不能提交并派评审（三个视角加一个汇总，都用 Opus）。
2. 定 Open 第 1 条：验收 8 有一处写错了，要你点名批准才能改 spec。
3. 找个时间在场跑探针 P2（用你的 Claude Code 连本机服务，看模型会不会自己填防重值）。
4. `pnpm test:pg` 要本机起数据库（`bash scripts/pg-test-up.sh`，沙箱里起不了），这次没跑；这份没碰数据库代码，CI 会跑。要我在沙箱外跑就说一声。

## 步骤
- [x] 1. owner 回决策卡；跑探针 P1（evidence.md），结果填进 evidence.md，照「结果是 X 就改什么」改 spec（P2 挪到步骤 3 之后）
- [x] 2. 挑刺评审和可测性试译，带证据的发现修进 spec，记录进 log.md；之后请 owner 批 ready
- [x] 3. 写工具的防重值：`tools/list` 的输入格式和说明、`tools/call` 拿掉防重值再校验、传给核心。先写验收 1 到 5、7 的测试（`tests/server/write-entry.test.ts`，用例名带「write-entry 验收 N」），看它红再写实现。做完后问 owner 的时间跑探针 P2
- [x] 4. 防重冲突的结果：另导出 `MCP_TOOL_RESULT_SCHEMA`，出错结果多一个可选的 `code`（`TOOL_RESULT_SCHEMA` 不动），MCP 入口接住 `IdempotencyConflictError`。先写验收 6 的测试，再实现
- [x] 5. 保留的名字：建服务时检查。先写验收 9 的测试，再实现
- [x] 6. 查审批状态的内置工具。先写验收 10、11、12 的测试，再实现
- [x] 7. HTTP 不变的守卫测试（验收 8）；和真的核心一起走完整流程（验收 13、14，`tests/server/write-entry.core.test.ts`）
- [x] 8. 同一个 PR 里更新文档：`docs/architecture/overview.md`（去掉「还没有的」里的统一写入入口，MCP 入口一行补上内置工具）；总参考阶段表加这一份，「以后再说」里「MCP 上分不出幂等冲突」那条换成指向这份 spec，加一条「给工具加 MCP 的只读、幂等标注」；重新生成 `docs/README.md`
- [ ] 9. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置，突变编号补进验收矩阵
- [ ] 10. 准备走查：带 owner 看两个场景，确认每个都有自动测试守着。一是用 MCP 客户端连本机服务，提一条要审批的写入、查状态、批准、再调执行、再调返回上次结果（验收 13）；二是同一个防重值换了内容被认出是冲突，换一个防重值能再提一条相同的（验收 6、14）。agent 先自己开着录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-05：步骤 3 到 8 做完，未提交。改了 `packages/server/src/http.ts`（`createHttpApp`、`HttpServiceOptions`）和 `packages/server/src/tool-results.ts`（`MCP_TOOL_RESULT_SCHEMA`、`toMcpToolResult`），`packages/core` 没动。测试在 `tests/server/write-entry.test.ts`（验收 1 到 12）和 `tests/server/write-entry.core.test.ts`（验收 13、14），都先看过红。`pnpm check` 在沙箱里只剩 AGENTS.md 写的那条 `cli.test.ts` 已知失败；`spec-check` 现在拦 5 条，都是「审过之后工作区又改了」，等步骤 9 的评审记录绑上新提交才会消。步骤 3 里说的探针 P2 还没跑，等 owner。下一步：owner 同意后提交，按 heavy 派三个视角的评审（对照 spec、安全、突变）加汇总评审，突变编号补进验收矩阵。

## Open
1. 验收 8 写「两份 OpenAPI 文档的文本里都没有 `idempotency_conflict`」，这句不成立：文档里 HTTP 的 409 响应一直带这个词（`packages/server/src/openapi.ts` → `buildOpenApi`）。测试现在查的是 `components.schemas` 里没有这个词，加上 `ToolResultError` 的属性正好三个。建议把 spec 这句改成「两份文档的 `components.schemas` 里没有 `idempotency_conflict`」。这是改已经 ready 的验收，要 owner 点名批准。
2. `tests/server/write-entry.test.ts` 跑的时候会往标准输出打请求日志，和 `tests/server/http.test.ts` 一样，不影响结果。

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
