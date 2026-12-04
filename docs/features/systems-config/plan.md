# systems-config · plan

## 当前 / 需要你
当前：实现和两轮独立评审做完，第 2 轮结论是通过（log.md，审过 ce66bb0）。只剩走查和验收。
需要你：验收 systems-config。走查三个场景：一、文件里写的系统被接上（要起服务和数据库，本机 Docker 没起，agent 没走通这一个，由验收 2、14、15 的测试守着）；二、写错的文件，`pnpm --filter @mortise/server run systems-check <文件>` 报出位置、退出 1（agent 走通过）；三、不设 `SYSTEMS_CONFIG_FILE` 时和原来一样（验收 1，现有测试一条没改）。同意就回「systems-config 改 implemented」。

## 步骤
- [x] 1. owner 回四张卡；按结果改 spec
- [x] 2. 挑刺评审，带证据的发现修进 spec；再做可测性试译，清单逐条处置；都记进 log.md
  - [x] 2.1 挑刺评审和处置
  - [x] 2.2 owner 回 D5
  - [x] 2.3 可测性试译和处置
- [x] 3. owner 批 ready
- [x] 4. 写验收 1–16 和六条规矩的测试，用例名带「systems-config 验收 N」；跑一遍，确认新行为的用例是红的
- [x] 5. 实现 `packages/server/src/systems.ts` 的 `loadSystemsConfig`、`builtinConnectorTypes`，改 `createRuntimeSystems`
- [x] 6. 接线：`packages/server/src/runtime-config.ts` 加 `readSystemsConfigFile`；`packages/server/src/cli/serve.ts`、`worker.ts` 在建连接池之前调它，`runWorker` 的 `systemsFactory` 改签名
- [x] 7. 加 `packages/server/src/cli/systems-check.ts` 和 `package.json` 里的脚本
- [x] 8. 同一个 PR 里更新文档：`docs/architecture/overview.md`（配置和信任边界）、README 的配置说明、`.env.example`（有的话）（00 页头的 `Changed by` 已在草稿提交里加了）
- [x] 9. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里多视角评审，按细则处置
- [x] 10. 准备走查：三个场景（文件里写的系统被接上并且改权限后重启生效；写错的文件服务起不来、检查命令报出位置；不设环境变量时和现在一样），每个都有自动测试守着，agent 先自己走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-04：分支 `phase1-specs`，没推送。已做：实现（11015ef）、第 1 轮评审（不通过，8 条 major，都是测试缺口）、修复（ce66bb0）、第 2 轮复审（通过，1a617fc）。没做：`pnpm test:pg` 本机没有数据库，等推送后 CI 的 `pg` job 跑；走查的第一个场景没有真起服务。ce66bb0 之后分支上有 factory-demo-data 的文档提交（d393354），`review` 检查因此会拦，开 PR 之前请复审补一行单点核对，或者把两份 spec 拆成两个 PR。复审另提了一条建议：检查命令的入口测试只用了带 `--` 的写法，不带 `--` 的没测，记在这里，没修。下一步：等 owner 验收。

## Open
- （已定）验收 1–17 都在单元层测，门禁都是 `test`，不碰 CI 的 `spec-check` job 没有数据库那个问题。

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
| 11 | 单元 | systems-config 验收 11、规矩: 报错不带文件里的值（九处各一条） | test | — |
| 12 | 单元 | systems-config 验收 12: 演示开关和文件同时开 demo 报错 | test | — |
| 13 | 单元 | systems-config 验收 13: 太大、太多、不是 JSON 都拒绝 | test | — |
| 14 | 单元 | systems-config 验收 14: 文件有错时服务不启动也不连数据库 | test | — |
| 15 | 单元 | systems-config 验收 15: 后台进程照文件接系统，文件有错不启动 | test | — |
| 16 | 单元 | systems-config 验收 16: 检查命令的退出码和输出 | test | — |
| 17 | 单元 | systems-config 验收 17: 读文件只读普通文件，超限就拒绝 | test | — |
