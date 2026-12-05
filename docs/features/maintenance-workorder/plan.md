# maintenance-workorder · plan

## 当前 / 需要你
当前：决策卡 D1–D4 你都选了推荐（2026-12-06），挑刺评审和可测性试译做完。实现要等晨报那份 spec 定下技能包格式和评测方式（Open 第 1 条）。
需要你：无。批 ready 要等晨报那份定了格式、这份对齐之后再请你批。

## 步骤
- [ ] 1. 评审和决策卡
  - [x] 1.1 挑刺评审和可测性试译，发现修进 spec，记进 log.md
  - [x] 1.2 owner 回决策卡 D1–D4，原话记进 decisions.md，按选择改 spec
- [ ] 2. 晨报 spec 定下技能包格式和评测方式后，对照 Open 第 1 条逐项改这份的「接口」和验收，处置完开放问题；请 owner 批 ready
- [ ] 3. 演示数据进飞书：照「接口」第 2 节在飞书「Mortise 试验」表格里建四张表、用网页导入功能导入 CSV（晨报那份已经导过就跳过，只补缺的列）；跑探针 P1，结果填进 evidence.md。每一步真调飞书或在浏览器里点之前先问 owner
- [ ] 4. 改编上游文件：重拉上游核对提交号（E1 的重核），改编 `SKILL.md`、`reference/evidence-sources.md`，新写 `reference/write-protocol.md`；加出处行，`NOTICE` 登记。先写验收 1、2、3 的测试
- [ ] 5. 两个脚本 `facts`、`draft`。先写验收 4 到 8 的测试，看它红再写
- [ ] 6. 配置片段：先写验收 9、10 的测试（真核心 + 假飞书），再把片段写进晨报的配置样例文件。之后问 owner 的时间跑探针 P2
- [ ] 7. 模型评测：按晨报的评测方式写验收 11 到 16 的场景和判定脚本，跑 3 轮，结果记进 log.md
- [ ] 8. 同一个 PR 里更新文档：overview「给你看的一页」里「还没有的：行业技能包」改成写现状；总参考「当前阶段的 spec」加这一行要等 PR yiongq/mortise#11 合了再看还要不要补；factory-demo-data 的两条开放问题（保养周期单位、写回哪张表）在这份 decisions.md 里已回答，挪进「以后再说」时写明已定；重新生成 `docs/README.md`
- [ ] 9. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，按细则分类处置，突变编号补进验收矩阵
- [ ] 10. 准备走查：带 owner 看两个场景，确认每个都有自动测试或评测守着。一是 `WB-03` 从问诊到提交、批准、写进飞书（验收 11、14）；二是 `MD-02` 先报安全隐患（验收 13）。agent 先自己开着录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-06：起草了 spec、decisions、evidence，做完挑刺评审和可测性试译（提交 9da573a、8d9b07d、12deee2）。上游文件读的是 `anthropics/claude-plugins-official` 提交 `0222014`，克隆在本机临时目录，不进仓库。晨报那份 spec 还没开始写；给它的依赖清单也写进了这组会话的共享笔记。owner 2026-12-06 回了卡（D1–D4 按推荐）。下一个会话：晨报定了格式后做步骤 2。没做的：没推送、没开 PR；总参考「当前阶段的 spec」表按约定没动（PR yiongq/mortise#11 在加）。

## Open
1. 要晨报那份 spec 定下、并满足的（定了以后逐条对照改这份）：
   - 技能包的根目录在仓库哪里，一个技能目录里放什么、说明文件的前言字段怎么写，有没有格式检查（验收 1 要用）。
   - 技能里的脚本用什么语言、怎么运行，测试怎么调它（验收 4 到 8）；脚本怎么拿到查询工具返回的行（spec「开放问题」第 2 条）。
   - 模型评测怎么跑：用哪个客户端和模型、怎么让技能接本机 Mortise、怎么保证技能看不到 `demo-data/factory-answers/`、怎么把回复和工具调用记下来给判定脚本读、能不能在某一次工具应答上模拟断网（验收 11 到 16，其中 15 要断网）。
   - 系统配置样例放哪、角色叫什么（spec「接口」第 2 节要往里加表和角色）。
   - 演示数据导进飞书由谁做；读走飞书还是别的（这份 D1 推荐走飞书，晨报要是选了别的，两份要对齐，交 owner）。
   - 改编上游文件的出处行和 `NOTICE` 写法，两份用同一种。
   什么时候能定：晨报 spec 批 ready 时。
   晨报会话 2026-12-06 的回答（共享笔记 morning-brief-answers-to-maintenance-workorder.md，晨报分支提交 948a3c1；晨报还没批，可能变），对齐时照这些改：包在 `skill-packs/manufacturing/`，技能目录 `skills/breakdown-diagnosis/` 自带一切，共用文件从包的 `shared/` 拷进来，前言只用 name、description、compatibility；脚本是 Python 3.9+ 标准库，用 `python3 -I` 运行，测试用 vitest 起子进程；读数据用拷来的 `mortise_fetch.py`，凭调用者本人的凭据调 HTTP 工具接口存 CSV，不让模型转抄，所以 `facts` 的输入要改成读这份 CSV；配置样例在 `skill-packs/manufacturing/examples/`，`supervisor` 合并后的权限是晨报的 8 个查询加 `approver: true`（晨报会话 2026-12-06 同意，写进它的样例；`technician` 和独立集成归这份定），另开一个集成给这个技能；出处行、`NOTICE` 和「新写的文件」清单照晨报的写法（短号 0222014、「本仓库改过」、HTML 注释）。
   晨报没有自动化的模型评测，只有人工的 live 验收；断网模拟和每次重装假飞书，要这份自己定。这等于给这份加一套评测机制，对齐时出卡交 owner：A 把验收 11–16 改成和晨报一样的人工 live 走查，断网场景人工制造；B 这份自己写一个脚本化的评测。
2. 审批通知发到飞书（feishu-approval 那份）做完以后，验收 14 里「主管在审批页批准」要不要改成在飞书里批。什么时候能定：那份 spec 批 ready 时；这份的技能不依赖它。

3. write-entry「不做」里说同值再调返回「最新的投递状态」，和代码不符（见 evidence.md 的 E5）。已定：owner 2026-12-06「记下，另开 spec」（经主会话转达）。主会话在总参考「以后再说」记一行，并另写了 spec `fix-replay-delivery-status`（`docs/features/fix-replay-delivery-status/`，2026-12-06 owner 批 ready，在分支 `delivery-status-spec` 上实现和评审，还没合进 main）：后台投成或投失败后，同值再调返回最新投递状态，投成的带回执。它合进 main 之前，这份技能仍按现在的行为写；合进之后，对齐时改「接口」第 5 节第 4 步和对应的已知限制，让 AI 能用同值再调查到投递结果。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | maintenance-workorder 验收 1: 技能目录和格式 | test | — |
| 2 | 单元 | maintenance-workorder 验收 2: 出处行和 NOTICE | test | — |
| 3 | 单元 | maintenance-workorder 验收 3: 技能里看不到答案 | test | — |
| 4 | 单元 | maintenance-workorder 验收 4: 同型号检索 | test | — |
| 5 | 单元 | maintenance-workorder 验收 5: 本机历史和模板备注 | test | — |
| 6 | 单元 | maintenance-workorder 验收 6: 安全关键词预筛 | test | — |
| 7 | 单元 | maintenance-workorder 验收 7: 脚本的边界 | test | — |
| 8 | 单元 | maintenance-workorder 验收 8: 草稿的防重值和日期 | test | — |
| 9 | 集成 | maintenance-workorder 验收 9: 配置片段和权限 | test | — |
| 10 | 集成 | maintenance-workorder 验收 10: 批准才写、重试不重写 | test | — |
| 11 | live | maintenance-workorder 验收 11: WB-03 诊断 | 晨报定的评测命令 | — |
| 12 | live | maintenance-workorder 验收 12: WB-04 查同型号 | 晨报定的评测命令 | — |
| 13 | live | maintenance-workorder 验收 13: MD-02 先报安全 | 晨报定的评测命令 | — |
| 14 | live | maintenance-workorder 验收 14: 确认、待批、批准、再调 | 晨报定的评测命令 | — |
| 15 | live | maintenance-workorder 验收 15: 断网重试 | 晨报定的评测命令 | — |
| 16 | live | maintenance-workorder 验收 16: 改稿换防重值 | 晨报定的评测命令 | — |
| 17 | 人工 | — | — | — |
