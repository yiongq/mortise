# maintenance-workorder · plan

## 当前 / 需要你
当前：验收 11–16 真跑完（第 7 步），结果见 log.md「真跑汇总 · 2026-12-06」：12、13、14、15 过，11、16 不过。本机环境已拆（serve 由 owner 停）。
需要你：
1. 验收 11 不过怎么收（Open 第 8 条）：补技能引导后重跑，还是改验收。
2. 验收 16 不过和「送线路径」分不出新旧单怎么收（Open 第 9 条）。
3. 第 3、6.2 步的探针 P1、P2：真跑已经用真飞书走通了配置、读和写，是算覆盖了，还是另跑探针。
## 步骤
- [x] 1. 评审和决策卡
  - [x] 1.1 挑刺评审和可测性试译，发现修进 spec，记进 log.md
  - [x] 1.2 owner 回决策卡 D1–D4，原话记进 decisions.md，按选择改 spec
- [x] 2. 对齐晨报、批 ready
  - [x] 2.1 对照晨报 spec「接口」第 1 到 3 节和它的验收，改这份的「接口」、规矩、验收、决策，复审处置
  - [x] 2.2 owner 回 D5（选 A，2026-12-06），验收 11 到 16 照人工跑写
  - [x] 2.3 owner 批 ready（2026-12-06「maintenance-workorder 改 ready」）
- [x] 3. 等「演示数据装进飞书」那份做完（它要满足「接口」第 2 节对 `maintenance_work_orders` 的要求），跑探针 P1，结果填进 evidence.md。每次真调飞书前先问 owner
- [x] 4. 技能文件
  - [x] 4.1 改编 `SKILL.md`、`reference/evidence-sources.md`、`reference/computed-figures.md`、`shared/write-protocol.md`（拷进 `reference/`），加出处行；验收 2（出处行部分）、3 的测试
  - [x] 4.2 晨报实现合进 main 后：拷 `mortise_fetch.py`，`NOTICE` 补五行（`- ` 开头，放在「改编自 Anthropic 的 Claude for Manufacturing」那段下面），README 加 breakdown-diagnosis 的三级标题一节，列六个工具；补齐验收 1、2 的测试；处置第 2 轮复审留下的三条建议（非 UTF-8 用例、逐列安全匹配用例、`write-protocol.md` 和 spec 修订里错误类别的措辞）；重拉上游核对提交号（E1 的重核）
- [x] 5. 两个脚本 `facts.py`、`draft.py`。先写验收 4 到 8 的测试，看它红再写
- [x] 6. 配置样例：先写验收 9、10 的测试（真核心 + 假飞书），再把表、角色、集成加进 `examples/`。之后问 owner 的时间跑探针 P2
  - [x] 6.1 `examples/` 加 `pm_plans` 表、工单表的写入设置（`writable`、必填、`type`/`status` 单选）、`technician` 角色、`breakdown-diagnosis` 集成；验收 9、10 的测试
  - [x] 6.2 探针 P2（真调飞书，先问 owner），等第 3 步
- [x] 7. 真模型的验收：照 D5（人工跑）跑验收 11 到 16，结果逐条记进 log.md
- [ ] 8. 同一个 PR 里更新文档：overview「给你看的一页」里「还没有的：行业技能包」改成写现状；总参考「当前阶段的 spec」加这一行要等 PR yiongq/mortise#11 合了再看还要不要补；factory-demo-data 的两条开放问题（保养周期单位、写回哪张表）在这份 decisions.md 里已回答，挪进「以后再说」时写明已定；重新生成 `docs/README.md`
- [ ] 9. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，按细则分类处置，突变编号补进验收矩阵
- [ ] 10. 准备走查：带 owner 看两个场景，确认每个都有测试或人工验收守着。一是 `WB-03` 从问诊到提交、批准、写进飞书（验收 11、14）；二是 `MD-02` 先报安全隐患（验收 13）。agent 先自己开着录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-06（真跑）：照方案 1（审批页令牌登录）跑完验收 11–16，每次写完 `clean --rows skill` 清回、verify `ok`，判定和清理记在 log.md。提交都没推，#16 还是草稿，head 在本机。下一个会话：等 owner 定「需要你」三条；定了按选择改技能或改 spec（放宽要点名批），要重跑的照 `side-session-notes` 里 maintenance-workorder-live-commands.md 重搭；然后第 8、9、10 步，最后 owner 验收。
2026-12-06（实现）：从 main 开了分支 `maintenance-workorder-impl`（没推送）。`facts.py`、`draft.py` 和验收 4–8 的测试写完，测试先红后绿，手工突变都能拦住（评审又找出 6 个漏的，补了用例，见 log.md「评审 · 2026-12-06 · 审过 c7a6ffd」）。四个说明文件由 Opus 子 agent 起草，验收 2、3 的测试过。spec 第 5 节第 5 步补了一句澄清（记了修订）。晨报会话 2026-12-06 在 `claude/morning-brief-impl` 做实现，已在 README「新写的文件」加了这份的三行；工具清单、NOTICE 五行、examples 里 `maintenance_work_orders` 的写入设置、`technician`、`breakdown-diagnosis` 集成留给这份在它合进 main 后补，它不占这些键。下一个会话：晨报实现合进 main 后，把它合进这个分支，做 4.2 和第 6 步。
2026-12-06（spec）：对齐晨报做完。技能放 `skill-packs/manufacturing/skills/breakdown-diagnosis/`，读数据改用拷来的 `mortise_fetch.py` 存 CSV，`facts.py` 读 CSV（看不到的表写 null、不报错），`draft.py` 从 `site_profile` 读时区和厂名，新单写 `site` 和 `source_ref`；出处行照晨报规则 4；配置加 `technician`、独立集成；「接口」第 5 节就是晨报规则 5 留的写操作约定。真模型验收出了 D5，owner 选了 A（人工跑）。晨报分支 `claude/morning-brief-spec-v2-9559d1` 提交 `002cc73`（PR 13 未合）。没做的：没推送、没开 PR；总参考「当前阶段的 spec」表按约定没动。owner 2026-12-06 批了 ready。下一个会话：实现要等晨报实现合进 main 和「演示数据装进飞书」那份。

## Open
1. 实现依赖晨报那份的实现：包骨架、`shared/scripts/mortise_fetch.py`、规则 8 的格式检查、`examples/` 里的配置样例和 `supervisor` 角色（8 个查询加 `approver: true`，晨报会话 2026-12-06 同意）。什么时候能定：晨报实现合进 main 时开工第 4 步；那之前晨报改了「接口」第 1 到 3 节，这份跟着改并记修订。
2. 晨报规则 5 说写操作的约定由这份补进那一节；晨报已 ready，正文不能动。现在由这份「接口」第 5 节承担，要不要在晨报的修订记录里补一行指向，交 owner（spec「开放问题」第 1 条）。
3. 「演示数据装进飞书」那份 spec 还没写；它要满足这份「接口」第 2 节对 `maintenance_work_orders` 的要求（`opened_date` 是日期列，`type`、`status` 是单选且选项齐，`site`、`source_ref` 也装）。那份起草时要把这几条带上，由起草它的会话或 owner 转达。
4. 审批通知发到飞书（feishu-approval 那份）做完以后，验收 14 里「主管在审批页批准」要不要改成在飞书里批。什么时候能定：那份 spec 批 ready 时；这份的技能不依赖它。
5. write-entry「不做」里说同值再调返回「最新的投递状态」，和代码不符（见 evidence.md 的 E5）。已定：owner 2026-12-06「记下，另开 spec」（经主会话转达），由 `fix-replay-delivery-status` 修掉，2026-12-06 合进 main（yiongq/mortise#12），这份已对齐。
6. 第 3 轮评审的两条建议，留给 owner 或收尾时定：一是 `write-protocol.md` 第 7 步（防重冲突后换新防重值）没提醒旧那张可能已经写进去，spec「接口」第 5 节第 7 步原文如此，要加得改 spec；二是 main 上已有的：审批决定接口和取数脚本用同一套凭证，调用者本人是主管时，模型手里就有能批单的令牌（`packages/server/src/http.ts` → `createHttpApp` 的 `/api/v1/approvals/:id/decision`），这份 spec「防谁」里「它拿不到审批人的身份」只在调用者不是审批人时成立。
7. approval-decision-channel（yiongq/mortise#22，ready，未实现）实现后，用令牌登录的审批页只能看，`factory-demo` 这类调用者令牌租户又接不了 Casdoor（能经调用者令牌访问的租户不许映射给 Casdoor 组织，`packages/server/src/config.ts` 里的判断），只剩飞书审批一条路；建工单的工具也不能进 `pageOnly`。到时 spec 里「主管在 Mortise 审批页批」的写法（「验收标准」开头一段、验收 14–16，技能里的 `write-protocol.md`、SKILL.md 第 4 步）要改成在飞书批，按澄清记修订记录。什么时候做：走查跑完之后、那份实现合进 main 之前（主会话 2026-12-06 转达）。现在的走查照方案 1 在审批页批，不受影响。
8. 验收 11 第 1 次真跑不过（log.md「真跑 · 2026-12-06」）：验收写死主因是劈刀、草稿要缩短劈刀周期（埋的答案 ANS-01），SKILL.md 没有「换了件还复发就缩短该件周期」这类引导，模型从数据推出另一个说得通的结论。二选一由 owner 定：①认埋的答案，补技能引导（或数据）后重跑；②改验收 11（spec 已 ready，放宽要 owner 点名批）。三次结论一致（log.md「真跑汇总 · 2026-12-06」）。
9. 验收 16 真跑不过一条：改稿那一回合只给新草稿表、没出结构化记录。二选一由 owner 定：①技能里写明改稿后要重出完整回复（含结构化记录）后重跑；②改验收 16 的判法（放宽要 owner 点名批）。另：旧草稿本来就含「送线路径」，验收 16「内容含送线路径」分不出新旧单，要换一个词（改验收，要 owner 点名批）。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | maintenance-workorder 验收 1: 目录正好七项，共用文件和包 README 对得上 | test | — |
| 2 | 单元 | maintenance-workorder 验收 2: 出处行 | test | — |
| 3 | 单元 | maintenance-workorder 验收 3: 技能里看不到答案 | test | — |
| 4 | 单元 | maintenance-workorder 验收 4: 同型号检索 | test | — |
| 5 | 单元 | maintenance-workorder 验收 5: 本机历史和模板备注 | test | — |
| 6 | 单元 | maintenance-workorder 验收 6: 安全关键词预筛 | test | — |
| 7 | 单元 | maintenance-workorder 验收 7: 脚本的边界 | test | — |
| 8 | 单元 | maintenance-workorder 验收 8: 草稿的防重值和日期 | test | — |
| 9 | 集成 | maintenance-workorder 验收 9: 样例配置、六个工具、技术员能查、主管不能写 | test | — |
| 10 | 集成 | maintenance-workorder 验收 10: 待批、批准后正好写一次、同值再调不再写 | test | — |
| 11 | live | maintenance-workorder 验收 11: WB-03 诊断 | 人工（D5） | — |
| 12 | live | maintenance-workorder 验收 12: WB-04 查同型号 | 人工（D5） | — |
| 13 | live | maintenance-workorder 验收 13: MD-02 先报安全 | 人工（D5） | — |
| 14 | live | maintenance-workorder 验收 14: 确认、待批、批准、再调 | 人工（D5） | — |
| 15 | live | maintenance-workorder 验收 15: 断网重试 | 人工（D5） | — |
| 16 | live | maintenance-workorder 验收 16: 改稿换防重值 | 人工（D5） | — |
| 17 | 人工 | — | — | — |
