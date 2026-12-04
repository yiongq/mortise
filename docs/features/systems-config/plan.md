# systems-config · plan

## 当前 / 需要你
当前：Status 是 draft。D1–D4 owner 2026-12-04 都定了 A。挑刺评审做完（2 条 blocker、11 条 major，都已处置，记录在 log.md），spec 按它改过；可测性试译已派，结果没回来。
需要你：回一张新卡 D5（和已冻结的 00 怎么连，推荐 A 按「增补」连，和 fix-rbac-rows 那次一样）。评审还改了两处你定过的卡的写法，结论没变：D1-B 的代价原来写重了；D3 里「和 00 怎么连」拆成了 D5。另外原稿里的「连接器选项」被删掉了，留给飞书连接器的 spec。试译处置完后，请你读「给你看的一页」，回一句「systems-config 改 ready」。

## 步骤
- [x] 1. owner 回四张卡；按结果改 spec
- [ ] 2. 挑刺评审，带证据的发现修进 spec；再做可测性试译，清单逐条处置；都记进 log.md
  - [x] 2.1 挑刺评审和处置
  - [ ] 2.2 owner 回 D5
  - [ ] 2.3 可测性试译和处置
- [ ] 3. owner 批 ready
- [ ] 4. 写验收 1–16 和六条规矩的测试，用例名带「systems-config 验收 N」；跑一遍，确认新行为的用例是红的
- [ ] 5. 实现 `packages/server/src/systems.ts` 的 `loadSystemsConfig`、`builtinConnectorTypes`，改 `createRuntimeSystems`
- [ ] 6. 接线：`packages/server/src/runtime-config.ts` 加 `readSystemsConfigFile`；`packages/server/src/cli/serve.ts`、`worker.ts` 在建连接池之前调它，`runWorker` 的 `systemsFactory` 改签名
- [ ] 7. 加 `packages/server/src/cli/systems-check.ts` 和 `package.json` 里的脚本
- [ ] 8. 同一个 PR 里更新文档：`docs/architecture/overview.md`（配置和信任边界）、README 的配置说明、`.env.example`（有的话）（00 页头的 `Changed by` 已在草稿提交里加了）
- [ ] 9. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里多视角评审，按细则处置
- [ ] 10. 准备走查：三个场景（文件里写的系统被接上并且改权限后重启生效；写错的文件服务起不来、检查命令报出位置；不设环境变量时和现在一样），每个都有自动测试守着，agent 先自己走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-04：草稿在分支 `phase1-specs` 上，已提交、没推送。已做：spec、decisions、evidence 起草；owner 定了 D1–D4；挑刺评审和处置（log.md）。半成品：D5 没回；可测性试译已派、没回。下一步：处置试译清单并记进 log.md，等 owner 回 D5 和批 ready。同一分支上另有 `docs/features/factory-demo-data/` 的草稿，是另一份 spec。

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
| 6 | 单元 | systems-config 验收 6: 不认识的键、缺键、类型不对都报错 | test | — |
| 7 | 单元 | systems-config 验收 7: 权限里的错带完整位置 | test | — |
| 8 | 单元 | systems-config 验收 8: 权限里连接器没有的工具名报错 | test | — |
| 9 | 单元 | systems-config 验收 9: 名字叫 __proto__ 的键一律拒绝 | test | — |
| 10 | 单元 | systems-config 验收 10: 同一步里多处写错一次全报 | test | — |
| 11 | 单元 | systems-config 验收 11: 报错不带文件里的值 | test | — |
| 12 | 单元 | systems-config 验收 12: 演示开关和文件同时开 demo 报错 | test | — |
| 13 | 单元 | systems-config 验收 13: 太大、太多、不是 JSON 都拒绝 | test | — |
| 14 | 单元 | systems-config 验收 14: 文件有错时服务不启动也不连数据库 | test | — |
| 15 | 单元 | systems-config 验收 15: 后台进程照文件接系统，文件有错不启动 | test | — |
| 16 | 单元 | systems-config 验收 16: 检查命令的退出码和输出 | test | — |
