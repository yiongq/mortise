# systems-config · plan

## 当前 / 需要你
当前：草稿写完，Status 是 draft。owner 2026-12-04 回了四张卡都按推荐：D2、D4 已定；D1、D3 选错难退，还差各一行点名。挑刺评审已派（审的是提交 22fa7cf），结果没回来；可测性试译没做。
需要你：另回两行：「systems-config D1=A」「systems-config D3=A」（选错难退的卡按规矩要单独点名）。评审和试译的发现改完后，再请你读「给你看的一页」批 ready。

## 步骤
- [ ] 1. owner 回四张卡；按结果改 spec
- [ ] 2. 挑刺评审（对照 spec、安全、测试三个视角），带证据的发现修进 spec；再做可测性试译，清单逐条处置；都记进 log.md
- [ ] 3. owner 批 ready
- [ ] 4. 写验收 1–16 和六条规矩的测试，用例名带「systems-config 验收 N」；跑一遍，确认新行为的用例是红的
- [ ] 5. 实现 `packages/server/src/systems.ts` 的 `loadSystemsConfig`、`builtinConnectorTypes`，改 `createRuntimeSystems`
- [ ] 6. 接线：`packages/server/src/runtime-config.ts` 读 `SYSTEMS_CONFIG_FILE`；`packages/server/src/cli/serve.ts`、`worker.ts` 在建连接池之前读文件
- [ ] 7. 加 `packages/server/src/cli/systems-check.ts` 和 `package.json` 里的脚本
- [ ] 8. 同一个 PR 里更新文档：`docs/architecture/overview.md`（配置和信任边界）、README 的配置说明、`.env.example`（有的话）；00 页头加 `Changed by`
- [ ] 9. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里多视角评审，按细则处置
- [ ] 10. 准备走查：三个场景（文件里写的系统被接上并且改权限后重启生效；写错的文件服务起不来、检查命令报出位置；不设环境变量时和现在一样），每个都有自动测试守着，agent 先自己走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-04：草稿在分支 `phase1-specs` 上，没提交。已做：读了 `packages/server/src/systems.ts`、`runtime-config.ts`、`cli/serve.ts`、`cli/worker.ts`、`safe-log.ts` 和 `packages/core/src/guard.ts`、`outbox.ts`，写了 spec、decisions、evidence。半成品：四张卡没回，挑刺评审和可测性试译没做。下一步：等 owner 回卡，然后做第 2 步。同一分支上另有 `docs/features/factory-demo-data/` 的草稿，是另一份 spec。

## Open
- CI 的 `spec-check` job 没有数据库：这份 spec 如果登记了门禁是 `test:pg` 的突变，那个 job 会报环境错。第 4 步定测试分层时能定：验收都能在单元层测就不碰这个问题，否则先处理总参考「以后再说」里对应的那一条。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | systems-config 验收 1: 不给文件时和现在一样 | test | — |
| 2 | 单元 | systems-config 验收 2: 文件里的 demo 被接上，权限来自文件 | test | — |
| 3 | 单元 | systems-config 验收 3: 返回顺序和文件一致 | test | — |
| 4 | 单元 | systems-config 验收 4: 不认识的连接器名报错 | test | — |
| 5 | 单元 | systems-config 验收 5: 同一种连接器写两条报错 | test | — |
| 6 | 单元 | systems-config 验收 6: 顶层和条目上不认识的键、缺键报错 | test | — |
| 7 | 单元 | systems-config 验收 7: 权限里的错带完整位置 | test | — |
| 8 | 单元 | systems-config 验收 8: 权限里连接器没有的工具名报错 | test | — |
| 9 | 单元 | systems-config 验收 9: 选项不对报错，不带出连接器的报错文字 | test | — |
| 10 | 单元 | systems-config 验收 10: 同一步里多处写错一次全报 | test | — |
| 11 | 单元 | systems-config 验收 11: 报错不带文件里的值 | test | — |
| 12 | 单元 | systems-config 验收 12: 演示开关和文件同时开 demo 报错 | test | — |
| 13 | 单元 | systems-config 验收 13: 太大、太多、不是 JSON 都拒绝 | test | — |
| 14 | 单元 | systems-config 验收 14: 文件有错时服务不启动也不连数据库 | test | — |
| 15 | 单元 | systems-config 验收 15: 后台进程照文件接系统，文件有错不启动 | test | — |
| 16 | 单元 | systems-config 验收 16: 检查命令的退出码和输出 | test | — |
