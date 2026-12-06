# factory-demo-feishu-load · plan

## 当前 / 需要你
当前：实现在分支 `claude/factory-demo-feishu-load-impl-d044a8`，步骤 1 到 9 做完：脚本、假飞书、验收 1 到 14 的测试、配置样例改单选、文档。`pnpm check` 除沙箱里已知的那一条外全绿，`pnpm test:pg` 全绿。下一步是独立评审（步骤 10）。
需要你（都经主会话转达）：
1. 想清掉临时表 `zz_probe`（现在 0 行）的话在飞书里手删；留着也不碍事，它不在清单里。

## 步骤
- [x] 1. 假的飞书多维表格（内存里的表、列、行，六种业务请求和换令牌），文件头写明复现了真飞书的哪几条行为，照探针结果校准
- [x] 2. 参数、环境变量、清单和 CSV 的读入与校验；值的翻法（日期、时刻、数字、单选）（验收 13、14 的清单部分、验收 10 的参数部分）
- [x] 3. 飞书请求层：七种请求、令牌、串行、重试、请求数上限、不跟重定向、输出里不带密钥和 `msg`（验收 9、10）
- [x] 4. `load`：读、查、建、修、核，含 `--dry-run`（验收 1、2、3、4、7、8）
- [x] 5. `clean`（验收 5、6）
- [x] 6. `verify`，经连接器的查询工具读（验收 11）
- [x] 7. `config`（验收 12）
- [x] 8. 配置样例里 `maintenance_work_orders` 的 `type`、`status` 改成单选（保养工单的实施已经改了就不动）；验收 14 对样例的那一半；同时改晨报的测试夹具 `tests/skill-packs/manufacturing/support.ts` → `feishuCell`（单选列要给字符串），并跑 `pnpm test:pg`
- [x] 9. 文档：`docs/ops/runbook.md` 加「装演示数据」一节；`docs/reference/feishu.md` 加探针核到的行；`package.json` 加命令；AGENTS.md「开发」加一条怎么跑
- [ ] 10. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审（对照 spec、安全、突变三个视角），带证据的问题按细则分类处置
- [ ] 11. 准备走查：场景是验收 15 的五条命令和 owner 打开表格看；agent 先对真表格走通一遍（每次真调飞书前问 owner），命令和输出留档
- [ ] 12. owner 验收 → 改 Status

## 交接
2026-12-06：spec、decisions、evidence、plan 起草完；调研两路加对抗核查；挑刺评审三轮、可测性试译一轮，处置都在 log.md，最后一条评审记录是通过。分支已合进当天的 origin/main，没 push、没开 PR。没写任何实现代码。探针 P1 到 P3 都跑完、结果记在 evidence.md，spec 只改了几处说明。owner 已批 ready。下一步：等 owner 说推不推、开不开 PR；晨报的实现进 main 后从步骤 1 开工，实现时把探针核到的行写进 `docs/reference/feishu.md`（plan 第 9 步）。实现要等晨报的实现合进 main（验收 14 和步骤 8 要用它的配置样例）。spec 有 3.3 万字，超过 heavy 档 2.5 万字的提醒线（只警不拦）。

## Open
- 配置样例里两列改单选（spec「开放问题」第 2 条）：已定，这份的实施先开工，在本分支改了样例和晨报夹具；保养工单的草稿 PR 16 要是也改了同一处，合并时取一边即可。
- maintenance-workorder「接口」第 2 节「样例写真实编号」和 D3 不一致（spec「开放问题」第 3 条）：那份实施开工时由那边记一行修订。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 的 gates 里的通用名。突变一列等评审登记后补。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | factory-demo-feishu-load 验收 1: dry-run 一行不写 | test | — |
| 2 | 集成 | factory-demo-feishu-load 验收 2: 空表格装出 9 张表 | test | — |
| 3 | 集成 | factory-demo-feishu-load 验收 3: 重跑零写入 | test | — |
| 4 | 集成 | factory-demo-feishu-load 验收 4: 改坏的行恢复 | test | — |
| 5 | 集成 | factory-demo-feishu-load 验收 5: 不是脚本的行不碰 | test | — |
| 6 | 集成 | factory-demo-feishu-load 验收 6: clean 留表留编号 | test | — |
| 7 | 集成 | factory-demo-feishu-load 验收 7: 列对不上不写 | test | — |
| 8 | 集成 | factory-demo-feishu-load 验收 8: 中途失败后重跑收敛 | test | — |
| 9 | 集成 | factory-demo-feishu-load 验收 9: 重试、串行和请求上限 | test | — |
| 10 | 集成 | factory-demo-feishu-load 验收 10: 凭据只去两个地址 | test | — |
| 11 | 集成 | factory-demo-feishu-load 验收 11: verify 走连接器 | test | — |
| 12 | 集成 | factory-demo-feishu-load 验收 12: config 生成本机配置 | test | — |
| 13 | 集成 | factory-demo-feishu-load 验收 13: 答案装不进去 | test | — |
| 14 | 单元 | factory-demo-feishu-load 验收 14: 覆盖两份技能要的表和列 | test | — |
| 15 | live | （live）（人工） | — | — |
