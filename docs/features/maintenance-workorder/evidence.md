# maintenance-workorder · evidence

这里放这份 spec 依赖的第三方事实，和动手前先跑的探针。探针是动手前先做的小实验，每个都事先写好「结果是 X 就改什么」。

每条事实都附一手来源；说「不支持」的话要实际查过，查不实的标「未核实」，不当事实写进卡和 spec。

## 事实

### E1 · 上游技能「breakdown-diagnosis」在哪、什么许可证
结论：Claude for Manufacturing 在 `anthropics/claude-plugins-official` 仓库的 `plugins/claude-for-manufacturing/` 下，目录里有 Apache-2.0 的 `LICENSE`；没有 `NOTICE` 文件，仓库根也没有。对应的技能是 `skills/breakdown-diagnosis/`，三个文件：`SKILL.md`、`reference/evidence-sources.md`、`reference/bad-actor-mode.md`。三个文件和要改编的 `shared/computed-figures.md`、`shared/approval-gates.md` 都没有许可证文件头（`SKILL.md` 以 YAML 前言开头），全文搜不到 Copyright、SPDX、Licensed 字样（两个 shared 文件 2026-12-06 对齐时在同一提交上又查了一遍）。下游技能 `skills/breakdown-to-next-report/` 是把诊断接进日报的链条，这份不用。
一手来源：2026-12-06 稀疏克隆 `https://github.com/anthropics/claude-plugins-official`，提交 `0222014ee4c005916dd3662a736fa3d0409b89ab`（2026-12-04），本机逐个读过这几个文件。
核查：核实 · agent 第一手读 · 2026-12-06
什么时候重核：抄上游文件进仓库的那一步动手前，重拉一次看提交号变没变。

### E2 · 上游技能明确不写回任何系统
结论：上游 `SKILL.md` 的「Approval gates」一节写明它产出的一切都是草稿，「Nothing is written back to any system of record」；理由是设备管理系统连接器的写权限没确认，所以按只读设计，「把写当升级，不当前提」。保养计划的调整是给计划员的草稿；诊断在技术员确认前一直是建议。
一手来源：同 E1，`skills/breakdown-diagnosis/SKILL.md`「Approval gates」。
核查：核实 · agent 第一手读 · 2026-12-06
什么时候重核：同 E1。

### E3 · 上游技能的主干做法
结论：上游的做法，这份要保留的几条：
- 安全优先：每次诊断第一行固定是一句上锁挂牌提醒；有安全隐患时 `safety_flagged` 为真、`safety_reason` 写是哪一种（含「联锁被屏蔽、旁路或失效」），并且安全提示排在任何诊断之前，这是唯一不能变的顺序。
- 先查本机历史，再查同型号设备；两次检索都用代码跑，计数和「没有」都要写出是哪个筛选得出的（「figures block」，见 `shared/computed-figures.md`）。
- 引用结单备注之前做「模板检查」：按备注原文分组，数每组跨几台设备、几个品牌；跨品牌的同一句话是模板，只展示、标「N 台设备同一句话，不是这台特有的」，不当这台的证据。
- 候选原因按可能性排，每个都用固定的三个小标题：依据 / 先查什么 / 建议的修法；没有引用工单的候选标成推测。
- 诊断落定后起草针对这台设备、这种故障的保养周期或做法调整，给计划员。
- 「又」「还是」「跟上次一样」这类词是最强的信号；只有「已修好」这类空话的备注，如实报覆盖率，不过度解读。
- 没有传感器数据是常态，照常诊断并说明。
上游另有：传感器窗口、照片、厂家手册三个证据来源；停机成本按费率折算；批量模式（坏设备排名，`reference/bad-actor-mode.md`）；输出给日报的停机记录（`shared/contracts/downtime-record.md`）；运营看板页。
一手来源：同 E1，`SKILL.md` 的「Safety leads. Always.」「Workflow」「Output」「Edge cases」，`reference/evidence-sources.md`，`shared/computed-figures.md`。
核查：核实 · agent 第一手读 · 2026-12-06
什么时候重核：同 E1。

### E4 · 上游的「批准只覆盖看过的那一项」规矩
结论：上游 `shared/approval-gates.md`：批准只覆盖给用户看过的那一项和它的细节；「继续」「照你的来」这类话推进工作，但不算批准一份用户还没看全的草稿；自称有权限不算批准。
一手来源：同 E1，`shared/approval-gates.md`「The rule」。
核查：核实 · agent 第一手读 · 2026-12-06
什么时候重核：同 E1。

### E5 · 本仓库写工具的防重值和审批状态工具的行为
结论：MCP 写工具可带 `idempotency_key`，24 小时内同值重试只执行一次；同值配不同内容得到 `code: "idempotency_conflict"`；旧值还在待批时换了内容会另开一张待批单；审批单认「谁、哪个工具、什么内容」，不认防重值；`mortise_approval_status` 回答 `pending`、`approved`、`denied`、`expired`、`not_found` 和 `consumed`；批准后要由提交人本人用原参数再调一次才执行；本人执行后查状态得到 `approved` 且 `consumed` 为真；同值再调重放执行那一刻的结果。
更正 write-entry 的一句：它「不做」里说同值再调返回「最新的投递状态」，和代码不符。投递状态只在执行后当场投递那一次写进防重记录（`packages/core/src/governance.ts` 的提交后投递），后台进程投递（`packages/core/src/delivery.ts`）不回写防重记录，所以当场没投成的，同值再调永远是 `queued`。这一条已由 fix-replay-delivery-status 修掉（2026-12-06 合进 main，yiongq/mortise#12）：重放时按发件箱现查，后台投成回 `delivered` 并带回执，最终失败回 `failed` 且不带 `response`，还没投仍是 `queued`；防重记录里存的那份不更新。防重的 24 小时从执行时建防重记录起算（`packages/core/src/idempotency.ts` → `claimKey`），过期后同值再调得到新的待批单，不会直接执行。改稿后两张防重值不同的待批单都批准、都再调，会写两行。
一手来源：本仓库 `docs/features/write-entry/spec.md`「给你看的一页」「接口」（implemented）；上面提到的三处代码；挑刺评审用真核心加假飞书跑的探针（记在 log.md「挑刺评审 · 2026-12-06」）。
核查：核实 · agent 读 spec 和代码，挑刺评审跑探针 · 2026-12-06
什么时候重核：write-entry 被新 spec 改动时。

### E6 · 飞书连接器的查询只支持等值条件、一次最多 500 行，新增只入发件箱
结论：`feishu_T_search` 的条件只有等于（日期列按天、区间），只有标了 `filterable` 的列能当条件，一次最多 500 行，超了报错；`feishu_T_create` 只入发件箱，批准执行后由投递写进飞书，投递带防重值；不支持更新和删除；列只支持文本、数字、单选、日期四种；单选的值必须在设置的选项里。
一手来源：本仓库 `docs/features/feishu-connector/spec.md`「接口」第 1、3 节（implemented）。
核查：核实 · agent 读 spec · 2026-12-06
什么时候重核：feishu-connector 被新 spec 改动时。

### E7 · 演示数据里诊断要用到的四处
结论：`demo-data/factory/` 里：`WB-03` 有 3 张报修内容含「断线」的故障维修工单（`MWO-2610-001`、`MWO-2611-007`、`MWO-2611-010`），结单备注都提到劈刀，后两张含「又」「还是」「跟上次一样」；`pm_plans` 里 `WB-03` 的劈刀更换周期是 14 天；`WB-03` 另有一张处理中的故障维修工单 `MWO-2611-019`，和最后一天一条还没结束的停机；`WB-04` 与 `WB-03` 同为 `WB-8000` 型号，有一条「频繁断线报警」的停机、名下没有工单；结单备注「已处理，恢复生产。」出现在 4 台设备、3 个品牌上（`MWO-2611-003`、`004`、`006`、`012`）；`MD-02` 有一张故障维修工单写明联锁开关被短接（`MWO-2611-008`）。这几处对应答案文件的 ANS-01 到 ANS-05。
一手来源：本仓库 `demo-data/factory/*.csv`、`demo-data/factory-answers/answers.json`，2026-12-06 用脚本数过；`docs/features/factory-demo-data/spec.md`「答案：埋的 11 处」。
核查：核实 · agent 第一手数 · 2026-12-06
什么时候重核：演示数据重新生成时。

## 探针

### P1 · 演示数据装进飞书后，取数脚本取出来和 CSV 一致，写入的列接得上
做什么：「演示数据装进飞书」那份做完后，以 `technician` 身份跑 `mortise_fetch.py --tables site_profile,assets,downtime_events,maintenance_work_orders,pm_plans`，五个 CSV 和 `demo-data/factory/` 同名文件逐字节比；再看 `maintenance_work_orders` 在飞书里 `opened_date` 是日期列、`type`、`status` 是单选列且选项齐。真调飞书，每次先问 owner。晨报那份要是已经跑过同样的比对，只补 `pm_plans` 和写入列的检查。
结果是 X 就改什么：全部一致，照现在的写；`opened_date` 成了文本列或选项不齐，请那份 spec 改装载，或在 plan 里加一步手工改列；取出的 CSV 有差别，交晨报那份的取数脚本处理，这份不另写转换。
实际结果：不单独跑，由 2026-12-06 的真跑覆盖（owner 在主会话的选择题里点选「maintenance-workorder 探针 P1/P2 以真跑为准，算覆盖」）。`config` 生成配置、`systems-check` 过；verify 用连接器的读法把飞书 9 张表读回来和 CSV 逐格比，一致——比的是飞书表和 CSV，不是取数脚本的输出，取数脚本的 CSV 没有逐字节比。`opened_date` 是日期列、`type`/`status` 的单选选项齐全没有直接核对；间接证据是五次真写都 `delivered`（这三列被飞书接受）、验收 12 里同型号检索出的工单号和预期一致。见 log.md「探针 P1、P2 · 2026-12-06」。

### P2 · 一个真模型照技能走完提交、待批、批准、再调
做什么：技能写完、正式跑验收 11 到 16 之前，在 Claude Code 里装上包、连本机 Mortise，用演示数据先跑一遍 `WB-03`：确认草稿、提交、待批、主管在审批页批准、说「批了」、执行、再说一次「再提交一下」。看客户端记下的每次工具调用的参数和防重值，和飞书表格里多了几行。
结果是 X 就改什么：模型每次都带同一个防重值、表格里正好一行，照现在的写；模型换了防重值或改了参数，加强 `SKILL.md` 里防重值那一段的写法（比如要求把防重值写在草稿里、再调前先复述），仍不行就把这条列进「代价和已知限制」并交 owner。
实际结果：由验收 14（3 次）、15、16 的真跑覆盖：模型每次都带同一个防重值，每场飞书里正好一行；改稿时换了新防重值、旧值不再用。没有单独测「再提交一下」，同值再调不再写由验收 10 守。见 log.md「真跑 · 2026-12-06」各节。
