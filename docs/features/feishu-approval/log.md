# feishu-approval · log

## 挑刺评审 · 2026-12-06 · 审过 beffe2c
结论：通过    评审：新上下文的 Opus 子 agent，读 spec、decisions、evidence（含探针 P1–P4 实测）、AGENTS.md、overview「信任边界」、spec-driven-dev，并对照 packages/core、server、connectors 的代码；角度为安全、并发与状态、测试、范围、一致性。并行另派一个 Sonnet 子 agent 对 evidence 的 E1–E9 读一手来源做对抗核查，结论已填进各条「核查」（提交 e6d891d）。
突变：无（审 spec）
怎么复跑：`python3 docs/features/feishu-approval/research/sync-interleavings.py`（同步先后顺序的模型，修之前报 6 种违反规矩的顺序）；`node_modules/.bin/tsx docs/features/feishu-approval/research/summary-mask-leak.ts`（摘要只抹顶层键时嵌套字段泄漏）。两段程序模拟的是修之前的 spec，留作反例。
发现：
- [blocker] 摘要只抹顶层键，嵌套对象和数组里被抹的字段原样进飞书和发件箱 · 证据：summary-mask-leak.ts 输出 `leaks masked value into Feishu: true` · 已修 3947942（先用核心 `maskFields` 递归抹再取顶层键；验收 3 加嵌套用例）
- [blocker] 决定事务用开始时的时间判过期，可能过期后才提交，后台读到 pending 就同步成已终止 · 证据：sync-interleavings.py S3 四种情况都出现 PENDING→TERMINATED；packages/core/src/approvals.ts → decide · 已修 3947942（expire 按数据库时钟等到过期加 60 秒；迁移改读 `expires_at`，回到 D5 卡原文；加验收 25）
- [blocker] 签名不含操作类型，拿到某条任务 `action_context` 的人可对那张单任选同意或拒绝；「三把都泄漏才防不住」不成立 · 证据：接口 4 签名输入和接口 5 `notify` 同时带口令、密钥和 `action_context` · 已修 3947942（飞书不让两个按钮各带上下文，改不了设计；改写「代价和已知限制」和「不防什么」如实写出，定级表 blocker 行收紧为「既没拿到 `action_context` 也不知道签名密钥」）。这条改的是接受的风险，请 owner 批 ready 时确认
- [major] `open`、`expire` 的 `update_time` 没定，`open`、`notify` 不带 `onlyIfUndecided`，已批的单可能停在 PENDING 或收到带按钮的卡片 · 证据：sync-interleavings.py S1、S2、S4 · 已修 3947942（`update_time` 按建单、决定、过期时间；`open`、`notify` 加 `onlyIfUndecided`；`result`、`expire` 带完整实例字段；加验收 26）
- [major] 后台进程读不到 `approvalBaseUrl`，发 `notify` 拿不到回调地址 · 证据：packages/server/src/runtime-config.ts → parseWorkerRuntimeConfig 的键里没有它 · 已修 3947942（服务端入队时把回调地址写进载荷；`setup(callbackUrl)`）
- [major] `onDecided` 拿不到当初的审批人清单，名单中途改过时被删的人的任务留在 PENDING · 证据：接口 2 `onDecided(tenantId, a: ApprovalView)` 的参数 · 已修 3947942（写明按当前名单重算，后果写进「代价和已知限制」；名单改动要重启服务，属少见情形，不为它加存储）
- [major] 验收 16 不查 `approval_code`，实现传错会多建定义 · 证据：P3 实测 · 已修 3947942
- [major] 入队前缀限制、未知操作名不领、事务回滚无同步行、后台只读三列，都没有验收 · 证据：packages/core/src/governance.ts → enqueue 只查系统名 · 已修 3947942（加验收 21–24）
- [建议] 验收 19 要写明从待办点「查看详情」（卡片走系统浏览器）· 证据：P4 · 已修 3947942
- [建议] 迁移读的列和 D5 卡不一致 · 证据：D5 卡原文 · 已修 3947942（并入第二条）
- [建议] `form` 的组成没写，列表显示会截断 · 证据：P4 · 已修 3947942（`form` 两项：过期时间、参数；「代价」写明截断）
- [建议] 他人卡片按钮在决定后还在；换口令或密钥后旧卡片失效 · 无证据 · 已修 3947942（写进「代价和已知限制」）
- [建议] 400 的不同 `message` 能试出名单 · 无证据 · 已修 3947942（签名验过前统一一句；加验收 27）
- [建议] setup 不需要签名密钥；`OperationDeliver` 未定义；`loadSystemsConfig` 返回值没写；任务的 `start_time`、`create_time` 没定 · 无证据 · 已修 3947942
- [建议] 演示系统不在系统配置文件里，名单引用不了 · 无证据 · 不修：演示系统不接飞书审批
- [建议] overview「信任边界」要加飞书回调入口，并说明抹字段和 `pageOnly` 在服务端做 · 无证据 · 不修：plan 步骤 12 在实现的 PR 里更新 overview
