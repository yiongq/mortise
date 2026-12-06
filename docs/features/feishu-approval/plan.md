# feishu-approval · plan

## 当前 / 需要你
当前：步骤 6 到 14 做完。真飞书走查过了验收 18（手机和电脑端卡片各批一张，回调批准，同步成已同意，AI 再调执行），记录见 log.md「走查 · 2026-12-06」；验收 19（侧边栏登录）owner 选跳过，要配好本机登录再做。PR yiongq/mortise#18 是草稿，这份记录还没推（CI 的 spec-check 在重放突变，期间不推）。
需要你：(1) spec-check 警告评审已超过三轮，要你定是否就此收口；(2) 等 CI 跑完再推这份记录、把草稿转成可评审；(3) 验收，改 Status（第 15 步，只能你来）。

## 步骤
- [x] 1. 起草 spec、plan、evidence、决策卡；owner 改成在飞书审批应用里批后重写，依赖的飞书事实重读一手文档
- [x] 2. owner 回决策卡 D1 到 D6；选了非推荐项的，照那张卡的代价改 spec（D2 选 B、C 时先补核通讯录和网页授权的文档）
- [x] 3. 探针 P1（关口）、P2、P3、P4（每个先问 owner），结果填进 evidence.md，照「结果是 X 就改什么」改 spec；owner 在管理后台看月调用量上限，写进 E9
- [x] 4. evidence.md 的 E1 到 E9 派一个没参与起草的子 agent 对抗核查，结论填进各条的「核查」
- [x] 5. 挑刺评审（含测试视角和安全视角），带证据的发现修进 spec；再做可测性试译，清单逐条处置；记录进 log.md。之后请 owner 批 ready
- [x] 6. 配置：`feishuApproval` 的解析和校验（含 `pageOnly`）、四个必需环境变量、`systems-check`。先写验收 14、15 的测试（用例名带「feishu-approval 验收 N」），看它红再写实现
- [x] 7. 核心入队（含验收 21、23）：`ApprovalSync` 接进 `approvalGate` 的待批路径和 `ApprovalDesk.decide`，防重值去重，保留 `approval_sync.` 操作名。先写验收 4、5 和 1、10 的核心部分测试，再实现
- [x] 8. 核心投递（含验收 22、24、25）：`createOutboxWorker` 的 `operations`、`only_if_undecided` 的检查、迁移 `0003`。先写验收 10、11、13 的核心部分测试（碰数据库权限的进 `test:pg`），再实现
- [x] 9. 服务端要同步什么：`createApprovalSync`、`taskContext`，审批人的算法、任务编号、任务签名、能不能一键批、参数摘要的抹、截、转义。先写验收 2、3 的测试，再实现
- [x] 10. 飞书侧：`createFeishuApprovalBridge` 的四种同步、`setup`、`readCallback`，扩 `tests/support/fake-feishu.ts` 加审批接口和加密回调。先写验收 1、2、12、16、17 的测试，再实现
- [x] 11. 回调入口和命令：`POST /feishu/approval/callback`、`feishu-approval-setup`、`serve` 和 `worker` 的接线。先写验收 6 到 9、20、26、27 的测试，再实现；最后和真的核心一起从工具调用走到回调批准再执行
- [x] 12. 同一个 PR 里更新文档：`docs/architecture/overview.md`（模块和边界加飞书审批同步和回调入口，对外入口加回调地址，信任边界加「飞书 → 回调入口」，系统配置加 `feishuApproval`）；`docs/reference/feishu.md` 加三方审批几行；`docs/ops/runbook.md` 加开权限、发版、跑 setup、配环境变量、开隧道的步骤；`.env.example`（有的话）加三个回调变量；总参考「以后再说」加没做的（多级审批、自动绑定账号这类）；重新生成 `docs/README.md`
- [x] 13. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置，突变编号补进验收矩阵
- [x] 14. 准备走查：带 owner 看两个场景，确认每个都有自动测试守着。一是本机服务经隧道接 owner 的飞书，AI 发起一笔要审批的写，手机上一键同意，AI 再调执行（验收 18）；二是电脑端点「查看详情」在侧边栏打开审批页批另一张（验收 19、10）。agent 先自己开着录制走通一遍
- [ ] 15. owner 验收 → 改 Status

## 交接
2026-12-06：owner 看了第一版（只发群提醒、去网页批）说不对，要在飞书「审批」应用里批，于是整份重写：spec、plan、evidence、decisions 都是新版，Status 是 draft。没跑任何探针，没真调飞书，没读钥匙串。E1 到 E9 是起草的会话自己读的一手文档，还没有对抗核查。没改总参考「当前阶段的 spec」那张表。下一步：等 owner 回决策卡、开权限、给 `user_id`。
同日再补：owner 说 D1 到 D6「都按推荐」，结果填进 decisions.md；D3 选错难退，owner 随后单独回了「D3=A」，又回「确认 heavy」确认档位。
同日：owner 让 agent 代办，agent 在开发者后台给「Mortise」开通了 `approval:external_approval`、`approval:external_instance`、`approval:approval:readonly`（都是免审权限），版本页显示「当前修改均已发布」，没另发版本，P1 会顺带验证权限是否生效；owner 的飞书 `user_id` 记在本机 `.sdd/local/feishu-approval.md`（仓库公开，不进仓库）。
同日：P1 跑过，能做；建定义时按人设可见要多开通讯录权限，spec 改成可见人 NONE。下一步 P2。
同日：P2 跑过，旧数据不盖新数据、已终止会从待办消失、同步后飞书不提醒，三条都和 spec 一致，正文不改。下一步 P3。
同日：P3 跑过。卡片回调不带单号和任务编号，spec 改成把它们放进 `action_context`；成功响应定为 200 加 `{"code":0}`；setup 要传固定的自定义编号；电脑端卡片能按。下一步 P4。
同日：owner 批 ready（「feishu-approval 改 ready」）。之后改 spec 要在「修订记录」记一行，放宽要求或新增机制先问 owner。
同日：步骤 4 对抗核查完（e6d891d）；挑刺评审 3 个 blocker、5 个 major 已修进 spec（3947942），记录在 log.md；可测性试译 37 条已逐条处置（28bc9b5），记录在 log.md。
同日：P4 跑过。`form` 不渲染 Markdown、转义会露出 `\`，改成只换行变空格；卡片摘要转义后裸网址仍会变链接，加 `://` → `：//`。测试待办 C、D、E 已同步成已终止。P1 到 P4 跑完，P5 留到走查。spec 正文本来就按推荐写，不用改。
同日补：owner 担心回调只靠口令和密钥，于是加了每条任务的 HMAC 签名（必做，密钥 `FEISHU_APPROVAL_CONTEXT_KEY` 只在 Mortise）、验收 20 和决策卡 D6；P3 加了核 `action_context` 原样带回和来源 IP。
同日：步骤 6 到 12 实现完，实施记录和偏离见 log.md「实施 · 2026-12-06」。没真调飞书，没读钥匙串，没推送。下一步：步骤 13 的独立评审，处置发现后准备走查。
同日：步骤 13 做完。三个视角（对照 spec、安全、突变）各一个新上下文 Opus 子 agent，第 1 轮汇总不通过（8c8a672：1 blocker、4 major，都是测试缺口和回退文档，代码行为本身没错），修在 3049914、7c35c72、11e4332，第 2 轮增量复审通过（894380e）。矩阵的突变列已填。没真调飞书，没读钥匙串，没推送。
同日：步骤 14 走查。a–f 在真飞书上过了，g 跳过，h 清理完；没删 4C6A 开头的测试定义。记录只在本地提交。

## Open
（无）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | feishu-approval 验收 1: 新待批单同步成待办并发卡片 | test | M1、M28、M42、M78、M79 |
| 2 | 单元 | feishu-approval 验收 2: 标题是系统和工具，表单写北京时间到分钟和参数 | test | M5 |
| 3 | 单元 | feishu-approval 验收 3: 被抹的字段只显示「已隐藏」，嵌套的同名字段也算 | test | M6、M44、M81、M82 |
| 4 | 集成 | feishu-approval 验收 4: 同一张单再调不多插同步行 | test | M54 |
| 5 | 集成 | feishu-approval 验收 5: 不该同步的情形不入队 | test | M3、M80 |
| 6 | 集成 | feishu-approval 验收 6: 回调同意后执行 | test | M29、M43、M55 |
| 7 | 集成 | feishu-approval 验收 7: 回调拒绝 | test | M56 |
| 8 | 集成 | feishu-approval 验收 8、27: 不合格的回调不改状态，签名验过前报错一致 | test | M23、M70、M71、M72、M75、M102 |
| 9 | 集成 | feishu-approval 验收 9: 重放的回调不改状态 | test | M26 |
| 10 | 集成 | feishu-approval 验收 10: 决定后同步结果、过期不再同步 | test | M10、M18、M40、M52、M90、M96 |
| 11 | 集成 | feishu-approval 验收 11: 过期加 60 秒前不发终止，之后才发 | test | M12、M89、M95、M106 |
| 12 | 集成 | feishu-approval 验收 12: 一时失败重试、明确失败进失败页 | test | M45、M57 |
| 13 | 集成 | feishu-approval 验收 13: 飞书挂了不挡网页审批和写 | test | — |
| 14 | 单元 | feishu-approval 验收 14: 配置写错时拒绝且不带值 | test | M34、M36 |
| 15 | 集成 | feishu-approval 验收 15: 服务和后台进程缺签名密钥不启动，配齐后后台进程拿到四种同步 | test | M30、M33、M41、M46、M91、M98、M100 |
| 16 | 单元 | feishu-approval 验收 16: 建审批定义的命令只打印编号 | test | M101 |
| 17 | 集成 | feishu-approval 验收 17: 密钥、口令、令牌不进任何记录 | test | M58 |
| 18 | live | （live）owner 的飞书里手机一键同意后执行 | — | — |
| 19 | live | （人工）电脑端侧边栏打开审批页并批 | — | — |
| 20 | 集成 | feishu-approval 验收 20: 只能在审批页批的工具在飞书里批不了 | test | M24、M92、M93 |
| 21 | 单元 | feishu-approval 验收 21: 连接器不能入队审批同步操作 | test | M15、M85 |
| 22 | 集成 | feishu-approval 验收 22: 未知同步操作名不被领 | test | M14、M84 |
| 23 | 集成 | feishu-approval 验收 23: 事务回滚没有同步行 | test | M39 |
| 24 | 集成 | feishu-approval 验收 24: 后台进程只读审批单四列 | test | M87、M104、M105 |
| 25 | 集成 | feishu-approval 验收 25: 压线批准不被同步成已终止 | test | M13 |
| 26 | 集成 | feishu-approval 验收 26: 先决定后同步的顺序 | test | M11、M83 |
| 27 | 集成 | feishu-approval 验收 8、27: 不合格的回调不改状态，签名验过前报错一致 | test | M25、M103 |
