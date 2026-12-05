# feishu-approval · plan

## 当前 / 需要你
当前：spec 起草完，还是 draft。下一步是步骤 1（owner 回决策卡）和步骤 2（探针）。
需要你：一是回 decisions.md 的 4 张卡，可以整批说「feishu-approval 的卡都按推荐」；二是确认档位 heavy（理由：碰凭据和审批，审批内容要出 Mortise 进飞书，还要先实测飞书发消息）；三是为探针在飞书开发者后台给应用「Mortise」开启机器人能力、开通 `im:message:send_as_bot`、发布新版本，建一个测试群并把机器人拉进去，然后告诉我群编号，我再逐个问你批不批跑探针。

## 步骤
- [x] 1. 起草 spec、plan、evidence、决策卡；旧调研稿逐条判断能不能用，依赖的飞书事实重读一手文档
- [ ] 2. owner 回决策卡 D1 到 D4；选了非推荐项的，照 decisions.md 那张卡的代价改 spec（D1 选 B、C 或 D2 选 B 时，先补核 evidence.md「旧调研稿怎么用」里说的那几节）
- [ ] 3. 探针 P1、P2、P3（每个先问 owner），结果填进 evidence.md，照「结果是 X 就改什么」改 spec；owner 在管理后台看月调用量上限，写进 E6
- [ ] 4. evidence.md 的 E1 到 E7 派一个没参与起草的子 agent 对抗核查，结论填进各条的「核查」
- [ ] 5. 挑刺评审（含测试视角），带证据的发现修进 spec；再做可测性试译，清单逐条处置；记录进 log.md。之后请 owner 批 ready
- [ ] 6. 配置：`approvalNotice` 的解析和校验、`FEISHU_APP_SECRET` 必需、`systems-check` 同样报错。先写验收 11、12 的测试（`tests/server/`，用例名带「feishu-approval 验收 N」），看它红再写实现
- [ ] 7. 核心入队：`GovernanceOptions.approvalNotice`，建单事务里写通知行、按防重值去重，保留 `approval_notice` 这个操作名。先写验收 3、4、5、10 的核心部分测试，再实现
- [ ] 8. 核心投递：`createOutboxWorker` 的 `notifier`，按操作名分派，没传就不领。先写验收 8、9 的核心部分测试，再实现
- [ ] 9. 飞书通知发送器：卡片、`uuid`、应答分类，用 `tests/support/fake-feishu.ts` 扩出发消息的应答。先写验收 1、2、6、7、13 的测试，再实现
- [ ] 10. 接线：`serve` 传 `recipientsFor`，`worker` 传通知发送器；和真的核心一起从工具调用走到假飞书收到卡片（验收 1 到 9 的端到端用例）
- [ ] 11. 同一个 PR 里更新文档：`docs/architecture/overview.md`（模块和边界加通知发送器、系统配置加 `approvalNotice`、信任边界加「Mortise → 飞书群」）；`docs/reference/feishu.md` 加发消息、去重、限频几行；`docs/ops/runbook.md` 加开机器人能力、开权限、发版、建群拉机器人、取群编号的步骤；总参考「以后再说」加「在飞书里直接批」「私信给个人」「批完更新卡片」三条（按 owner 对 D1、D2、D4 的选择）；重新生成 `docs/README.md`
- [ ] 12. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置，突变编号补进验收矩阵
- [ ] 13. 准备走查：带 owner 看两个场景，确认每个都有自动测试守着。一是本机服务配上测试群，发起一笔要审批的写，群里出卡片、点按钮打开审批页批准、再调执行（验收 14、15）；二是把机器人移出群再发起一笔，通知出现在「失败写回」页，单子照样能批（验收 7、8）。agent 先自己开着录制走通一遍
- [ ] 14. owner 验收 → 改 Status

## 交接
2026-12-06：起草完 spec、plan、evidence、decisions，Status 是 draft。没跑任何探针，没真调飞书，没读钥匙串。evidence.md 的 E1 到 E7 是起草的会话自己读的一手文档，还没有对抗核查（步骤 4）。没改总参考「当前阶段的 spec」那张表（另一个 PR 在加）。下一步：等 owner 回决策卡、做探针前的后台准备。

## Open
（无）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | feishu-approval 验收 1: 新待批单发一张卡片到路由的群 | test | — |
| 2 | 单元 | feishu-approval 验收 2: 卡片内容和按钮链接 | test | — |
| 3 | 集成 | feishu-approval 验收 3: 同一张单只发一次 | test | — |
| 4 | 集成 | feishu-approval 验收 4: 不需要通知的情形不入队 | test | — |
| 5 | 集成 | feishu-approval 验收 5: 参数和发起人不出 Mortise | test | — |
| 6 | 单元 | feishu-approval 验收 6: 一时失败按退避重试且去重值不变 | test | — |
| 7 | 集成 | feishu-approval 验收 7: 明确拒绝标失败并出现在失败页 | test | — |
| 8 | 集成 | feishu-approval 验收 8: 通知发不出不影响审批和写 | test | — |
| 9 | 单元 | feishu-approval 验收 9: 过期的通知不发 | test | — |
| 10 | 集成 | feishu-approval 验收 10: 建单回滚不留通知 | test | — |
| 11 | 单元 | feishu-approval 验收 11: 配置写错时拒绝且不带值 | test | — |
| 12 | 单元 | feishu-approval 验收 12: 缺密钥不启动、不配不变 | test | — |
| 13 | 集成 | feishu-approval 验收 13: 密钥和令牌不进任何记录 | test | — |
| 14 | live | （live）owner 的测试群收到卡片 | — | — |
| 15 | live | （人工）飞书里点按钮打开审批页并批 | — | — |
