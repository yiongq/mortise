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

## 可测性试译 · 2026-12-06 · 审过 341f42e
新上下文的 Sonnet 子 agent 只读 spec.md，把验收和规矩翻成测试骨架，交回 37 条「要靠猜」的清单。逐条处置如下（「改了」都在 28bc9b5）。
- 验收 1、6 · 任务编号怎么拼、大小写 · 改了：`SHA-256(审批单号 + "\n" + feishuUserId)` 小写十六进制前 32 位
- 验收 1、6 · 签名密钥取哪种字节 · 改了：环境变量的 UTF-8 字节
- 验收 1、10、11、12、26 · 「后台跑一轮」范围 · 改了：验收开头写明跑到没有到期的行
- 验收 1、2、3、16、20 · 飞书请求体字段名和类型 · 不改：spec 有意按编号引用 evidence 的 E2、E3、E5，测试照那里的字段写
- 验收 1、16 · 详情链接怎么拼 · 改了：去掉结尾斜杠再拼
- 验收 2 · 北京时间写法 · 改了：`YYYY-MM-DD HH:mm`，秒截掉
- 验收 2 · 100 字怎么数、含不含「…」 · 改了：按 Unicode 码点，超过的截 99 加「…」共 100
- 验收 2、3 · `summaries` 形状 · 改了：每项一条「键：值」
- 验收 2、3 · 排序、取前 5、截断、转义的先后 · 改了：抹、排序、取前 5、截断、最后转义
- 验收 5 · 「被拒的调用」两种读法 · 改了：权限检查拒绝、没建单的
- 验收 5 · `onPending` 为空的单被决定后 `onDecided` 返回什么 · 改了：按当前名单没有审批人时返回空数组
- 验收 6–9、20、27 · 回调怎么加密 · 不改：按 E4，验收 6 加了「按 E4 加密」
- 验收 6 · 审计导出里审批决定的字段 · 不改：用现有审批决定事件和导出，不是这份新增的格式
- 验收 8 · 「是别的单」的预期 · 改了：单号换成另一张存在的待批单、任务编号和签名还是这张的
- 验收 9 · 怎么认出「已处理」 · 改了：`message` 定为「这张单已经处理过了」，签名验过后的四种 `message` 都写死
- 验收 10、11、25 · 怎么推进时钟、怎么拖住事务 · 改了：测试直接改 `expires_at`、`next_at`；验收 23 注入方式由测试定
- 验收 12 · 假飞书的失败形式、退避、之后回什么 · 改了：形式引 feishu-connector spec 第 7 节，退避用现有 `attemptDelivery`，第四次回成功
- 验收 12 · 失败写回页、按哪份角色 · 改了：现有页面，按身份提供方的角色
- 验收 13 · 「立即」「挂着」 · 改了：不起后台进程、1 秒内返回、假飞书收到 0 个请求
- 规矩 10 · 拒绝按钮和回调入口算不算 · 改了：都算
- 验收 14 · 报错位置和原因词的写法 · 不改：沿用 systems-config 现有的报错写法
- 验收 15 · 「不启动」的表现、长度怎么数、报几项 · 改了：抛错退出、按字符数、空串算缺、只报第一项
- 验收 16 · 结尾换行、令牌请求算不算 · 改了：编号加换行；令牌请求不算
- 验收 16 · 缺配置或环境变量时 setup 怎么办 · 改了：非零退出，报错写法同服务启动
- 验收 17、规矩 8 · 审计里发起人编号查多大范围 · 改了：只查这份 spec 新增的行和事件，原有审计照旧
- 验收 17 · 建定义请求只有验收 16 才发 · 改了：验收 17 加跑 16
- 验收 18 · 电脑端卡片的通过标准 · 改了：P3 已实测能按，改成另一张在电脑端按同意也批准
- 验收 20、规矩 7 · `pageOnly` 的任务带不带 `action_context` · 改了：不带
- 验收 21 · 入队失败的形式、前缀带不带点 · 改了：`Tx.enqueue` 抛错，只拦带点的前缀
- 验收 23 · 怎么注入回滚、调用方看到什么 · 改了：注入由测试定，调用方拿到报错、没有单
- 验收 24 · 三列还是四列、读不到时零行还是报错 · 改了：四列（含租户），其他列报权限错误，别的租户零行
- 验收 26 · `open` 带 `onlyIfUndecided` 后没有晚到的 `open` · 改了：写成请求已发出、被假飞书拖住
- 验收 27 · 「各种 400」的范围 · 改了：签名验过前的所有 400，比 `message`
- 规矩 3 · `decide` 自带的审计和发件箱行算不算「改变」 · 改了：允许
- 规矩 5 · 两种形状只来一部分字段 · 改了：有 `instance_id` 就按待办形状、三项缺一即无效；卡片形状带了 `approval_code` 也要对
- 规矩 9 · `result`、`expire` 也带摘要 · 改了：四种都用同一个摘要函数
- 规矩 15 · 不配时回调入口 · 改了：不注册，404

## 评审 · 2026-12-06 · 审过 2662513
结论：通过    评审：新上下文的 Opus 子 agent，没看过作者对话；读评审包 `.sdd/local/review-pack-feishu-approval-2662513.md`（spec、diff、tamper、门禁警告、验收矩阵），另读 decisions.md、evidence.md、plan.md、log.md、AGENTS.md 的 diff、`packages/core/src/guard.ts` → `maskFields`，跑 `python3 .sdd/spec-check.py`。PR 只有文档和 `research/` 下两个不进生产的小程序，按 heavy 档的 spec 阶段核对，不出突变。(1) 两个 research 程序只用 `itertools`、`print`，ts 那个只 import `packages/core/src/guard.js`，不连网、不读环境变量和密钥、不写文件；`packages`、`tests`、`scripts`、`tsconfig.json`、`vitest.config.ts`、depcruise、oxfmt 都不引用或包含它们（`pnpm lint` 的 oxlint 扫 `.` 会扫到那个 ts，单跑 `oxlint --deny-warnings` 退出 0）。两个都退出 0：sync-interleavings.py 报「orderings violating spec invariants: 6」（S1 一种、S2 一种、S3 四种，S4 打印 True），模型按修之前的规则（`open` 用发送时间、`open`/`notify` 不带 `onlyIfUndecided`、`expire` 不等 60 秒）；现行 spec 改成 `open` 用建单时间、`result` 用决定时间（至少大 1）、`open`/`notify`/`expire` 带 `onlyIfUndecided`、`expire` 按数据库时钟等过期加 60 秒，S1、S2、S4 的前提没了，S3 只在决定事务超过 60 秒时还会出现，「代价和已知限制」和接口第 3 节写明了、验收 25 守着；6 是修之前的反例数。summary-mask-leak.ts 报 `leaks masked value into Feishu: true`，模拟的是旧的只抹顶层键；现行 spec 改成递归抹，不泄漏，但同一输出 `core masked : {"customer":{"name":"Li"},"note":"x"}` 说明 `maskFields` 是删键，见发现 1。(2) 新增行没有密钥、口令、令牌、手机号、邮箱、隧道地址：隧道写成 `https://<临时隧道>`，审批定义编号只留前缀，`13800000000` 是占位号，样例 `a987sf9s` 最早见于 9390686（早于所有探针）、配的是 `acme` 和 `example.com`，evidence P3 的 4 个 IP 是飞书回调出口，`198.18.x` 是本机代理保留网段。(3) AGENTS.md 只在「开发」踩坑里加 cloudflared `--protocol http2` 一行，「硬规矩」没动；docs/README.md 由 `--index` 生成，spec-check 没报入口页过期。(4) 页头 Status/Approved 格式对、原话点名这份 spec；「给你看的一页」39 行；plan 验收矩阵覆盖 1–27；dae3853（改 ready）到 2662513 之间 spec.md 没改，不缺修订记录；docs-sync 警 overview.md 由 plan 步骤 12 在实现 PR 里改，本 PR 不用改。(5) D1–D6 都有 owner 原话，agent 自定 14 项，和「要你定的」对得上，spec 的机制都在这些决定和挑刺评审处置之内。门禁文件没改；未开自动合并：PR 是草稿，合并留给 owner。
突变：无（没有生产代码）
发现：
- [major] 参数摘要自相矛盾：接口第 4 节要「先用核心的 `maskFields`……递归抹一遍，被抹的值是「已隐藏」」，但 `maskFields` 删键、不写「已隐藏」，照接口实现做不到验收 3 和规矩「被抹的字段只出现「已隐藏」」；要做到得改 `maskFields`（读结果和投递应答在用，`packages/core/src/governance.ts`、`packages/core/src/delivery.ts`）或另写，spec 没定。定级依据防谁表 major 行（违反验收，不越权不泄漏）。 · 证据：`packages/core/src/guard.ts` → `maskFields` 的 `.filter(([key]) => !blocked.has(key))`；`maskFields({phone:"x",customer:{phone:"y",name:"Li"},contacts:[{phone:"z"}]}, ["phone"])` 输出 `{"customer":{"name":"Li"},"contacts":[{}]}` · 已修 bbe449b（复审核对属实：接口第 4 节写明按键名递归、保留键、值换「已隐藏」，不改 `maskFields`、服务端另写；修订记录有行，属澄清）
- [建议] 后台进程读几列前后不一：「给你看的一页」写三列、plan 矩阵第 24 行写「三列」，接口第 3 节迁移和验收 24 是四列（含 `tenant_id`）。 · 证据：spec.md「代价和已知限制」那行、接口第 3 节迁移 `0003`、验收 24；plan.md 矩阵第 24 行 · 已修 bbe449b（复审核对属实：一页改成「租户、编号、状态、过期时间」，矩阵改「四列」）
- [建议] 「怎么算做完」没列验收 21–27，owner 验收按这张清单走会漏掉。 · 证据：spec.md「怎么算做完」第 1–8 条的验收号；docs/spec-driven-dev.md「怎么算做完每条标（验收 N）」 · 没修好：bbe449b 第 2、4、7 条补了 21–26，但验收 27（签名验过前报错一致）仍不在任何一条里（第 3 条只到 6、7、8、9、20） → 已修 90cba92（第 2 轮核对）
- [建议] 「要你定的」写「选错难退的 0 张」又在括号里举 D3。 · 证据：spec.md「要你定的」；decisions.md D3「选错难退吗」 · 已修 bbe449b（复审核对属实：改成「1 张（D3：……）」）
- [建议] 接口第 5 节 `open` 没写实例本身的 `update_time`，写成发送时间就会退回 PENDING。 · 证据：sync-interleavings.py 输出 `open.ut=send_time : final=PENDING   <-- regressed to PENDING` · 已修 bbe449b（复审核对属实：写明实例的 `update_time` 也是建单时间、不用发送时刻；修订记录有行）
- [建议] 两个 research 程序文件头写的是修之前的 spec，没注明。 · 证据：`research/sync-interleavings.py` docstring、`research/summary-mask-leak.ts` 第 1 行 · 已修 bbe449b（复审核对属实：两个文件头都加了「Written against the spec BEFORE commit 3947942」并说明输出是反例）
单点核对：d4a6f6a · 对比 bbe449b 与 d4a6f6a 的 spec.md，唯一差别是回调入口那行在「→ 400」处拆成两行（「；」改「。」、新行加「- 回调入口的应答：」），其余逐字相同 · 通过

## 评审 · 2026-12-06 · 审过 90cba92
结论：通过    评审：第 2 轮复审，同一个新上下文的 Opus 子 agent，只看增量 `git diff 2662513 90cba92`（不含 log.md）：bbe449b、d4a6f6a 上一轮已核对；本轮看 90cba92，只改 spec.md 两行。「怎么算做完」第 3 条末尾加「报错不泄露名单」、验收号加 27，现在 1–27 每条都在「怎么算做完」里；修订记录那行由「补列验收 21–26、24」改成「补列验收 21–27」，和正文一致，属和正文对齐、不放宽。两个 research 文件在 2662513 之后只改了文件头注释（bbe449b，上一轮已核对）。「给你看的一页」行数没变；门禁文件没改；未开自动合并：PR 是草稿，合并留给 owner。
突变：无（没有生产代码）
发现：本轮没有新发现；上一轮第 3 条已由 90cba92 修好，处置已补在那条后面。

## 实施 · 2026-12-06 · d349085 到 14f5ef2
- 每步先写点名验收的测试、看它红再实现。步骤 7、8 把核心改动撤掉重跑，对应用例按预期变红；步骤 10 手工改坏飞书侧 5 处（任务编号的拼法、签名的输入、`update_time` 取决定时间、`pageOnly` 不带快捷操作、口令比较），都有用例变红。正式突变由评审登记。
- `pnpm check`：1140/1141 通过，挂的是 AGENTS.md 写明的沙箱用例 `tests/server/cli.test.ts`「正式静默pnpm失败出口不回显参数、kid或文件路径」（读 `~/.npmrc` 报 EPERM）。`pnpm test:pg` 本机没有 Docker，没跑，交给 CI 的 `pg` job。
- 和 spec 的出入（都是澄清，不放宽）：
  - `taskContext`、`taskSignature`、`feishuTaskId` 写在 `packages/connectors/src/feishu-approval.ts`，`packages/server/src/feishu-approval.ts` 再导出。连接器包不能依赖服务端包（`config/workspace-layers.json`），而回调解析和同步载荷都要用它们。
  - 验收 10、11、23、24、25 用 pglite 的单元测试（`createTestDatabase`、`SET ROLE biz_worker`）守着，门禁从 `test:pg` 改成 `test`；迁移 `0003` 也在 pg 的三份迁移列表测试里，由 CI 的 `test:pg` 跑。
  - 验收 26 的「`open` 被拖住、`result` 先到」在飞书侧测：用一个记状态、按 `update_time` 丢旧同步的假飞书，不经后台进程。
  - 参数摘要的键名也截到 100 个码点（spec 只说值），免得超长键名撑破卡片。
  - 回调的 400 都带 `without_prefix:true`，让 HTTP 层不在提示前加通用前缀，验收 27 要求的「完全相同」才成立。
  - 飞书的令牌和发送逻辑从 `createFeishuConnector` 抽成 `createFeishuTransport`，多维表格连接器和审批桥共用；原有 230 条连接器用例不改照过。
- 顺手：`tsconfig.tsbuildinfo` 在 d349085 被误提交，14f5ef2 撤出跟踪并在 `.gitignore` 加 `*.tsbuildinfo`。
- 测试改动：tests/repo/baseline-guards.test.ts · 公开入口导出清单 · 核心新增导出 `ApprovalSync`、`ApprovalSyncMessage`、`OperationDeliver`，清单跟着加三个名字，没放宽比较方式
- 测试改动：tests/core/install.pg.test.ts · 迁移列表 · 新增迁移 `0003_worker_approval_status.sql`，期望列表加一项
- 测试改动：tests/core/migrate-encoding.pg.test.ts · 迁移列表和校验和 · 同上，加 `0003` 一项
- 测试改动：tests/core/web-migration.pg.test.ts · 迁移列表 · 同上，加 `0003` 一项
- 测试改动：tests/support/fake-feishu.ts · 只加了 `approvalOk`、`sealedCallback` 两个帮手，原有的不动
