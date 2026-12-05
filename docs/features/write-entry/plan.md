# write-entry · plan

## 当前 / 需要你
当前：实现在 `9f1f2f2`，评审修复在 `0214f87`。独立评审两轮：第一轮不通过（3 条 major，都是测试守得不够），第二轮复审通过（记录在 `0896372`，审过 `7259fdb`，`caf9f79` 单点核对通过）。`spec-check` 拦 0 条。步骤 9 只差 `pnpm test:pg` 没在本机跑。分支 `write-entry` 只在本地，没推。下一步是步骤 10 的走查。
需要你：
1. 看一眼状态工具说明的新写法（spec「接口」第 3 节）：「由提交这条请求的人本人（不是审批人）用原来的参数……再调一次」。不同意就说，我换回去。
2. 找个时间在场跑探针 P2（用你的 Claude Code 连本机服务，看模型会不会自己填防重值）。
3. `pnpm test:pg` 要本机起数据库（`bash scripts/pg-test-up.sh`，沙箱里起不了），这次没跑；这份没碰数据库代码，CI 会跑。要我在沙箱外跑就说一声。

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
2026-12-05：步骤 3 到 8 做完（`9f1f2f2`），`packages/core` 没动。步骤 9 的评审走完两轮，结论通过，记录和处置都在 log.md；修复（`0214f87`、`caf9f79`）只改了测试、`packages/server/src/http.ts` 里状态工具的说明文字和 spec（验收 8、验收 10 的例子日期、「接口」第 3 节，各有一行修订记录）。`pnpm check` 在沙箱里只剩 AGENTS.md 写的那条 `cli.test.ts` 已知失败；`pnpm test:pg` 没跑。`python3 .sdd/spec-check.py --mutants` 要在沙箱外跑（要建临时 worktree），56 个全红。下一步：owner 说推就推分支开 PR（CI 会跑 `pg`）；然后做步骤 10 的走查。探针 P2 还没跑，等 owner。

## Open
1. `tests/server/write-entry.test.ts` 跑的时候会往标准输出打请求日志，和 `tests/server/http.test.ts` 一样，不影响结果。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | write-entry 验收 1: 工具列表里的防重值和内置工具 | test | M18、M40、M41、M42 |
| 2 | 单元 | write-entry 验收 2: 防重值传给核心，不进参数 | test | M3、M25、M26、M43 |
| 3 | 单元 | write-entry 验收 3: 不带防重值时照旧 | test | M4、M44 |
| 4 | 单元 | write-entry 验收 4: 防重值格式不对按参数错误拒绝 | test | M5、M24、M45、M46、M47、M63、M64 |
| 5 | 单元 | write-entry 验收 5: 其余参数照旧校验 | test | M6、M39、M48 |
| 6 | 单元 | write-entry 验收 6: 防重冲突能认出来 | test | M15、M16、M35、M49、M50 |
| 7 | 单元 | write-entry 验收 7: 读工具不收防重值 | test | M22、M51、M62 |
| 8 | 单元 | write-entry 验收 8: HTTP 接口和文档不变 | test | M20、M36、M52 |
| 9 | 单元 | write-entry 验收 9: 保留的名字被占时起不来 | test | M9、M27、M28、M53、M54 |
| 10 | 单元 | write-entry 验收 10: 查到审批单的状态 | test | M23、M29、M30、M31、M55、M56 |
| 11 | 单元 | write-entry 验收 11: 查不到和参数错 | test | M11、M32、M33、M57、M58 |
| 12 | 单元 | write-entry 验收 12: 查状态只调查询 | test | M21、M34、M59 |
| 13 | 集成 | write-entry 验收 13: 提交到执行的完整流程 | test | M13、M37、M60 |
| 14 | 集成 | write-entry 验收 14: 同内容的请求共用审批单 | test | M14、M38、M61 |
