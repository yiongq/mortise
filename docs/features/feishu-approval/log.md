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

## 评审 · 2026-12-06 · 审过 27edfd7
结论：不通过    评审：三个视角各一个新上下文的 Opus 子 agent：对照 spec（Opus）、安全（Opus）、突变（Opus），没有反驳者（每条发现都有存活突变或已实跑的复现）；汇总评审 Opus 5.5（claude-opus-5-5），只读评审包 `.sdd/local/review-pack-feishu-approval-27edfd7.md` 和三个视角的回复原文。只审 27edfd7（基线 793f6c0）；之后的 3049914、7c35c72、11e4332 没审，留给下一轮增量评审核对，所以下面各条都还没有处置。不通过的理由：1 条带证据的 blocker、4 条带证据的 major 都没有处置；`tests/core/web-migration.pg.test.ts` 在真 Postgres 上会红，验收测试不是全绿。未开自动合并：还没有 PR，合并留给 owner
突变：三个视角共出 94 个（对照 spec 7、安全 29（另有 M97 原文定位失败，不计）、突变 58），首跑存活 22 个（对照 spec 7：M40–M46；安全 5：M90，等价的 M74、M77、M88、M99；突变 10：M18、M28、M29、M30、M33、M34、M52、M58，等价的 M48、M51），扣掉等价的 6 个，实际存活 16 个、去掉跨视角重复后 10 处（M40=M90=M18、M41=M30、M42=M28、M43=M29、M46=M33），都写进下面的发现，未处置。登记：三个视角的突变块原样追加 69 个，突变视角的 M44、M45 和对照 spec 撞号，改成 M100、M101；突变视角另外 24 个被杀的突变没登记。撤销 11 个（见下），其中 M73、M94 用 M102、M103 重新登记。
发现：
- [blocker] 后台进程判「已决定」时漏掉 `denied`，全量测试照样全绿（对照 spec、安全、突变三个视角都报了）。对照 spec：Nothing tests that a denied approval is skipped like an approved one (M40). In `createOutboxWorker` → `decided()`, deleting `|| rows[0]!.status === "denied"` stays green on the full suite. After a denial, open and notify would still go out: the approver gets a card for a denial that is already final. The expire message would also go out, with `update_time` = expiry time, which is later than the REJECTED `update_time` (decision time). Feishu keeps the later one, so the denied ticket would end up as "已终止". That breaks the invariant "已批准或已拒绝的单，不会被同步成「已终止」". Every worker-side skip test uses an approved ticket; the acceptance 7 test does not run the worker. 安全：If `decided()` in the worker forgets denied (M90), a denied approval gets TERMINATED in Feishu after expiry + 60 s. TERMINATED's `update_time` is the expiry time, larger than the decision time, so Feishu keeps TERMINATED and the earlier REJECTED loses. This breaks the rule "已批准或已拒绝的单，不会被同步成「已终止」". 突变：被拒的单，`expire` 照样投出。它的 `update_time` 是过期时间，比决定时间大；按 E3，飞书会用 TERMINATED 盖掉 REJECTED。先拒后同步时，`open` 和带快捷按钮的 `notify` 也照发。验收 10、25、26 和 worker 测试只走「批准」这条路，没有一条测试先拒再过期。定级：对照 spec、安全定 major（生产代码现在是对的，属测试缺口，按验收和规矩的底线），突变定 blocker；照定级表 blocker 行「已决定的单被同步成相反或终止的状态」定 blocker，三个视角说的后果正是这一行 · 证据：对照 spec：surviving mutant M40。安全：M90 survives all 7 feishu test files and the full `pnpm test`. The only full-run failures were the known sandbox ones (`cli.test`, `core-http` lint, plus hook timeouts that pass when run alone). Every worker test that reaches expiry uses approved only. Repro test (passes on unmutated code, fails under M90 with an extra `"TERMINATED"`): in `feishu-approval.core.test.ts`'s `setup()`, call `pending` → `runWorker` → callback REJECT → `runWorker` → `UPDATE biz.approvals SET expires_at = now() - interval '2 minutes'` → `runWorker({at:+2h})`, then expect `instanceCalls().map(b=>b.status)` to equal `["PENDING","REJECTED"]`. 突变：存活突变 M18
- [major] `tests/core/web-migration.pg.test.ts` 在真 Postgres 上会红，CI 的 `pg` 门禁过不了，`ci-ok` 绿不了（对照 spec、安全两个视角都报了，都定 major）。对照 spec：The case is "已有0001业务数据上执行0002，旧API、角色和业务权限完全保留…". The author updated the expected `migrate` output to include `0003_worker_approval_status.sql`, but left `expect(await permissions()).toEqual(access)` unchanged. `permissions()` reads `pg_policies WHERE schemaname='biz' AND tablename <> 'web_sessions'`, and 0003 adds the `worker_read` policy on `biz.approvals`, so the comparison must fail. That makes the `pg` gate red, so `ci-ok` cannot pass. Grading: table row "major: 违反其余验收或规矩但不越权、不泄漏" (gate failure). 安全：It isn't a security issue, but `ci-ok` is a required check, so it blocks the merge. Floor: a broken gate · 证据：对照 spec：I reproduced it on PGlite. Starting from a database with only 0001 applied and running the full migrations directory as `biz_owner`, `pg_policies` gains `{"tablename":"approvals","policyname":"worker_read","roles":"{biz_worker}","cmd":"SELECT",…}` and the deep-equal fails. Docker is not available here, so I could not run real `pnpm test:pg`; the logic is identical. 安全：in a temp worktree I applied 0001 with PGlite, snapshotted with the same query, ran 0002 and 0003, and the comparison failed with an extra `"policyname": "worker_read"`. There's no Docker here, so I couldn't run `pnpm test:pg` itself
- [major] 生产入口的接线全无测试，serve 和后台进程不把飞书同步接进去时全量照样全绿（对照 spec、突变两个视角都报了，都定 major）。对照 spec：removing `operations` from `startWorker` → `createOutboxWorker` (M41); removing `approvalSync` from the `createGovernance` call in serve (M42); removing `feishuCallback` from `createHttpServer` in serve (M43). Acceptances 1, 6, 10 and 11 would then not hold in the running service. Acceptance 15's test only checks that `runWorker` hands `operations` to a mocked `startRuntime`. Serve is only exercised up to a synthetic `createPool` error. Grading: dropping a spread line is an ordinary slip, and it breaks acceptances → floor major (table row "major … 不越权、不泄漏"). 突变：`serve` 不把 `createApprovalSync` 传给核心（M28）：线上永远不入队任何同步行；`serve` 不把 `feishuCallback` 传给 HTTP（M29）：回调地址成 404；`startWorker` 不把 `operations` 传给 `createOutboxWorker`（M30）：同步行永远不被领。原因：验收 1、6 的测试自己搭 governance、http app 和 outbox worker；验收 15 用桩替掉了 `startRuntime`，只断言 `runWorker` 把 operations 交给了桩。依据：验收 1、6、15 在真入口不成立，底线 major；定级表 major 行（不越权、不泄漏） · 证据：对照 spec：the three surviving mutants M41、M42、M43。突变：存活突变 M28、M29、M30
- [major] 「迁移和回退」写得不全：回退代码后旧版 `migrate` 跑不了，要手删 `biz.schema_migrations` 里 0003 那一行、再撤掉 `worker_read` 策略，spec 和 runbook 都没写（对照 spec、安全、突变三个视角都报了，都定 major）。对照 spec："迁移和回退" says the grants from 0003 are harmless to leave behind. But after rolling the code back, the old version's `db:migrate` refuses to run at all with `0003_worker_approval_status.sql: applied migration was deleted`. To unblock it you must delete that row from `biz.schema_migrations` by hand and drop the `worker_read` policy. Neither the spec nor the runbook mentions this; only REVOKE is mentioned. Old serve and worker still start, because they do not check migrations. Grading: question A says a rollback that is not possible and not documented is at least major. 安全：After code is rolled back, the old `pnpm db:migrate` refuses to run: `migrate()` in `packages/core/src/migrate.ts` throws `0003_worker_approval_status.sql: applied migration was deleted` because the row is still in `biz.schema_migrations`. "要收回就 REVOKE" leaves the `worker_read` policy in place; it also needs a `DROP POLICY` and deleting that `schema_migrations` row. serve and worker don't run migrate, so the service itself still starts. That makes this "rollback written but wrong", not "can't roll back". 突变：「迁移和回退」写「`0003` 给的权限留着无害」，这不对。回退到旧代码后，旧版的 `migrate` 见到已登记的 0003 而目录里没有这个文件，直接报错，以后在旧版本上跑不了任何迁移。spec 没写要先删 `biz.schema_migrations` 里那一行、再撤掉权限和策略。依据：问题 A「退不回去又没写」，至少 major · 证据：对照 spec：Migrate to 27edfd7 (PGlite `createTestDatabase()`); as `biz_owner`, run `migrate(pool, <0001 and 0002 from 793f6c0>)`; it throws the error above. I ran this and confirmed it. 安全：Repro: migrate to 27edfd7, check out 793f6c0, run `pnpm --filter @mortise/core db:migrate`, and it fails. 突变：用 HEAD 的迁移目录建库（`createTestDatabase()`，PGlite）；`SET ROLE biz_owner`；用只含 793f6c0 的 `0001_init.sql`、`0002_web_sessions.sql` 的目录调 `migrate(pool, dir)`；报错 `0003_worker_approval_status.sql: applied migration was deleted`（已实跑）
- [major] 验收 15「长度按字符数」测不出来（对照 spec、突变两个视角都报了）。对照 spec：Key length is not tested with astral-plane characters (M46). Replacing `[...value].length` with `value.length` stays green. The test uses 32 Chinese characters, which are all in the BMP, so the two counts agree; astral characters such as emoji would expose the difference. 突变：现有用例「32 个汉字够长」和「`字`×31 太短」用的都是一个 UTF-16 单元就能放下的字，分不清 `[...value].length` 和 `value.length`。改成 `value.length` 后，16 个 emoji（32 个单元）的密钥能通过检查。依据：违反验收 15，底线 major。定级：对照 spec 定建议，突变定 major；照定级表 major 行「违反其余验收或规矩但不越权、不泄漏」定 major（验收 15 写明「长度按字符数」，存活突变下这条不成立，不越权不泄漏） · 证据：对照 spec：surviving mutant M46。突变：存活突变 M33
- [建议] The Markdown escape set is only partly covered (M44). Shrinking the `markdownText` regex to ``/[\\*_[\]()]/g`` (dropping `# > ~ |` and the backtick) stays green. Acceptance 3 only names link syntax and `*`. Grading: table row "建议: 飞书里的文案和展示".（对照 spec） · 证据：surviving mutant M44
- [建议] The 10 s per-request limit is untested (M45). `REQUEST_LIMIT_MS = 100_000` stays green: the tests always pass a 200 ms deadline, so the 10 s cap from "资源预算" is never exercised. Without the cap, a request is bounded only by the worker deadline (`leaseMs/2` = 30 s).（对照 spec） · 证据：surviving mutant M45
- [建议] The acceptance 25 test does not test the grace period. It commits the approval before the worker runs, so `onlyIfUndecided` alone skips the expire message. The real race (worker checks while the decision transaction is still uncommitted) is only covered indirectly by acceptance 11's 60 s deferral test. It also never asserts "之后发 APPROVED".（对照 spec） · 无证据 · 不修：只算建议
- [建议] `runOnce` in `packages/core/src/outbox.ts` uses `deferExpire(m).catch(() => false)`, which fails open: if the DB read errors, the expire message isn't deferred and goes out within the same round. This finding assumes more than the threat model covers: a DB error at exactly that moment, plus a decision transaction that straddles expiry and hasn't committed yet. Under those, an approved approval could end up TERMINATED in Feishu. Treating an error as "deferred" (`() => true`, so the row waits for its lease to expire and is retried) would fail closed.（安全） · 无证据 · 不修：只算建议
- [建议] The `worker_read` policy in 0003 is redundant (M88 is an equivalent mutation). The existing `tenant` policy from 0001 has no `TO` clause, so it already applies to `biz_worker` with the same condition. Dropping that line keeps acceptance 24 green and also fixes the second major finding.（安全） · 证据：等价突变 M88
- [建议] The HTTP-layer 64 KiB limit on the callback isn't tested on its own (M74 survives). `readCallback` still rejects before decrypting, so the response is the same and only memory use differs (up to 1 MiB buffered). Basis: the resource budget in "防谁和怎么定级"; this doesn't affect correctness.（安全） · 证据：M74 survives
- [建议] 名单上限差一（M34）。`list.length > 200` 改成 `>=` 后，正好 200 条会被拒，测试仍绿。接口写的是「1 到 200 条」，验收 14 只测了 201 条。为什么只是建议：验收 14 字面没被违反。（突变） · 证据：存活突变 M34
- [建议] 找决定人时去掉租户过滤（M52），测试仍绿。为什么只是建议：要多假设同一对 issuer + sub 在两个租户里各有一条、`feishuUserId` 不同，才会把任务状态记到错的人身上。（突变） · 证据：存活突变 M52
- [建议] `notify` 成功时把飞书返回的整个 `data` 存进应答（M58），测试仍绿。接口要求 `notify` 的应答只放 `{ message_id }`；验收 17 只给 `msg` 和 `error.message` 埋了标记。为什么只是建议：要多假设飞书的 `data` 里带敏感内容，才谈得上泄漏。（突变） · 证据：存活突变 M58
撤销突变 M37：原文在 HEAD 已不存在，3049914 删掉了 0003 里的 `worker_read` 策略
撤销突变 M86：原文在 HEAD 已不存在，3049914 删掉了 0003 里的 `worker_read` 策略
撤销突变 M88：原文在 HEAD 已不存在（3049914 删掉了 `worker_read` 策略）；安全视角也判它为等价突变
撤销突变 M74：等价突变，`readCallback` 在解密前照样按 64 KiB 拒，应答相同（安全视角判定）
撤销突变 M51：等价突变，同 M74（突变视角判定）
撤销突变 M77：等价突变，`feishuUserId` 在整张名单里唯一，签名按 `person.tenant` 算（安全视角判定）
撤销突变 M99：等价突变，只更严不更松，发起人仍得到「你不能批这张单」（安全视角判定）
撤销突变 M48：等价突变，审批单不会被删，「查不到这张单」的分支走不到（突变视角判定）
撤销突变 M73：「改成：」块里是说明文字「（删掉这一行）」，重放时会被原样替换进代码、因语法错误变红；用 M102 重新登记成空块
撤销突变 M94：同 M73，「改成：」块里是「（删掉这个分支）」；用 M103 重新登记成空块
撤销突变 M76：同 M73，「改成：」块里是「（删掉这两行）」；同一处已由 M24 用空块登记，不再重登

### 突变 M40 · feishu-approval 验收 10 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```ts
return rows.length === 0 || rows[0]!.status === "approved" || rows[0]!.status === "denied";
```
改成：
```ts
return rows.length === 0 || rows[0]!.status === "approved";
```

### 突变 M41 · feishu-approval 验收 15 · 门禁 test
文件：packages/server/src/worker.ts
原文：
```ts
    signer: o.signer,
    ...(o.operations ? { operations: o.operations } : {}),
  });
```
改成：
```ts
    signer: o.signer,
  });
```

### 突变 M42 · feishu-approval 验收 1 · 门禁 test
文件：packages/server/src/cli/serve.ts
原文：
```ts
      inFlight: SERVE_IN_FLIGHT,
      ...(approval
        ? {
            approvalSync: createApprovalSync({
              config: approval,
              systems,
              approvalBaseUrl: config.approvalBaseUrl,
            }),
          }
        : {}),
    });
```
改成：
```ts
      inFlight: SERVE_IN_FLIGHT,
    });
```

### 突变 M43 · feishu-approval 验收 6 · 门禁 test
文件：packages/server/src/cli/serve.ts
原文：
```ts
      ...(feishuCallback ? { feishuCallback } : {}),
```
改成：
```ts
```

### 突变 M44 · feishu-approval 验收 3 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```ts
/[\\*_[\]()#>~|`]/g
```
改成：
```ts
/[\\*_[\]()]/g
```

### 突变 M45 · feishu-approval 验收 12 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```ts
const REQUEST_LIMIT_MS = 10_000;
```
改成：
```ts
const REQUEST_LIMIT_MS = 100_000;
```

### 突变 M46 · feishu-approval 验收 15 · 门禁 test
文件：packages/server/src/feishu-approval-config.ts
原文：
```ts
if (name !== "FEISHU_APP_SECRET" && [...value].length < MIN_KEY_CHARS)
```
改成：
```ts
if (name !== "FEISHU_APP_SECRET" && value.length < MIN_KEY_CHARS)
```

### 突变 M70 · feishu-approval 验收 8 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
if (typeof inner.token !== "string" || !timingSafeEqual(digest(inner.token), digest(token)))
```
改成：
```
if (typeof inner.token !== "string")
```
Result: killed.

### 突变 M71 · feishu-approval 验收 8 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
    } else if (
      Object.hasOwn(inner, "approval_code") &&
      inner.approval_code !== options.approvalCode
    )
      return no("bad_approval_code");
```
改成：
```
    }
```
Result: killed.

### 突变 M72 · feishu-approval 验收 8 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
if (inner.instance_id !== context.approvalId || inner.task_id !== context.taskId)
```
改成：
```
if (inner.instance_id !== context.approvalId)
```
Result: killed.

### 突变 M73 · feishu-approval 验收 8 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
    if (body.byteLength > MAX_CALLBACK_BYTES) return no("too_large");
```
改成：
```
（删掉这一行）
```
Result: killed.

### 突变 M74 · feishu-approval 验收 8 · 门禁 test
文件：packages/server/src/http.ts
原文：
```
const FEISHU_CALLBACK_BYTES = 64 * 1024;
```
改成：
```
const FEISHU_CALLBACK_BYTES = MAX_BODY;
```
Result: still green, equivalent (`readCallback` still rejects bodies over 64 KiB first).

### 突变 M75 · feishu-approval 验收 8 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
if (given.length !== expected.length || !timingSafeEqual(given, expected))
```
改成：
```
if (given.length !== expected.length)
```
Result: killed.

### 突变 M76 · feishu-approval 验收 20 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
    if (pageOnly.has(JSON.stringify([view.system, view.tool])))
      return no("page_only", "这张单要在审批页批");
```
改成：
```
（删掉这两行）
```
Result: killed.

### 突变 M77 · feishu-approval 验收 8 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
(p) => p.tenant === callback.tenantId && p.feishuUserId === callback.feishuUserId
```
改成：
```
(p) => p.feishuUserId === callback.feishuUserId
```
Result: still green, equivalent.

### 突变 M78 · feishu-approval 验收 1 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
if (person.tenant !== tenantId || person.principal.userId === a.initiatorId) return false;
```
改成：
```
if (person.tenant !== tenantId) return false;
```
Result: killed.

### 突变 M79 · feishu-approval 验收 1 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
return Object.hasOwn(binding.rbac.roles, role) && binding.rbac.roles[role]?.approver === true;
```
改成：
```
return Object.hasOwn(binding.rbac.roles, role);
```
Result: killed.

### 突变 M80 · feishu-approval 验收 5 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
if (person.tenant !== tenantId || person.principal.userId === a.initiatorId) return false;
```
改成：
```
if (person.principal.userId === a.initiatorId) return false;
```
Result: killed.

### 突变 M81 · feishu-approval 验收 3 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
if (Array.isArray(value)) return value.map((item) => maskKeepingKeys(item, fields));
```
改成：
```
if (Array.isArray(value)) return value;
```
Result: killed.

### 突变 M82 · feishu-approval 验收 3 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
fields.has(key) ? HIDDEN : maskKeepingKeys(nested, fields),
```
改成：
```
fields.has(key) ? HIDDEN : nested,
```
Result: killed.

### 突变 M83 · feishu-approval 验收 26 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
if (payload.only_if_undecided && (await decided(message.tenantId, payload.approval_id)))
```
改成：
```
if (false && payload.only_if_undecided)
```
Result: killed.

### 突变 M84 · feishu-approval 验收 22 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
AND ((left(operation, $8) <> $9 AND system = ANY($2::text[]))
```
改成：
```
AND ((system = ANY($2::text[]))
```
Result: killed.

### 突变 M85 · feishu-approval 验收 21 · 门禁 test
文件：packages/core/src/governance.ts
原文：
```
                !m.operation.trim() ||
                m.operation.startsWith(APPROVAL_SYNC_PREFIX)
```
改成：
```
                !m.operation.trim()
```
Result: killed.

### 突变 M86 · feishu-approval 验收 24 · 门禁 test
文件：packages/core/migrations/0003_worker_approval_status.sql
原文：
```
USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
```
改成：
```
USING (true);
```
Result: killed.

### 突变 M87 · feishu-approval 验收 24 · 门禁 test
文件：packages/core/migrations/0003_worker_approval_status.sql
原文：
```
GRANT SELECT (tenant_id, id, status, expires_at) ON biz.approvals TO biz_worker;
```
改成：
```
GRANT SELECT ON biz.approvals TO biz_worker;
```
Result: killed.

### 突变 M88 · feishu-approval 验收 24 · 门禁 test
文件：packages/core/migrations/0003_worker_approval_status.sql
原文：
```
CREATE POLICY worker_read ON biz.approvals FOR SELECT TO biz_worker
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
```
改成：
```
（删掉这两行）
```
Result: still green, equivalent (the `tenant` policy already covers `biz_worker`).

### 突变 M89 · feishu-approval 验收 11 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
const EXPIRE_GRACE_SECONDS = 60;
```
改成：
```
const EXPIRE_GRACE_SECONDS = 0;
```
Result: killed.

### 突变 M90 · feishu-approval 验收 10 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
return rows.length === 0 || rows[0]!.status === "approved" || rows[0]!.status === "denied";
```
改成：
```
return rows.length === 0 || rows[0]!.status === "approved";
```
Result: survives (related tests and full suite both green).

### 突变 M91 · feishu-approval 验收 15 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```
const wrong = feishuApprovalEnvProblem(env, 4);
```
改成：
```
const wrong = feishuApprovalEnvProblem(env, 3);
```
Result: killed.

### 突变 M92 · feishu-approval 验收 20 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
          ...(open && d.quick
```
改成：
```
          ...(open
```
Result: killed.

### 突变 M93 · feishu-approval 验收 20 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
      if (d.quick) {
        if (!token || !key)
```
改成：
```
      if (true) {
        if (!token || !key)
```
Result: killed.

### 突变 M94 · feishu-approval 验收 27 · 门禁 test
文件：packages/server/src/http.ts
原文：
```
    if (!body && callback) {
      c.set("traceId", freshTraceId());
      c.set("callbackReason", "invalid");
      c.res = Response.json({ message: CALLBACK_UNUSABLE, without_prefix: true }, { status: 400 });
      return;
    }
```
改成：
```
（删掉这个分支）
```
Result: killed.

### 突变 M95 · feishu-approval 验收 11 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
const deferred = await Promise.all(claimed.map((m) => deferExpire(m).catch(() => false)));
```
改成：
```
const deferred = claimed.map(() => false);
```
Result: killed.

### 突变 M96 · feishu-approval 验收 10 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
      if (approvers.length === 0) return [];
      if (a.status
```
改成：
```
      if (a.status
```
Result: killed.

### 突变 M98 · feishu-approval 验收 15 · 门禁 test
文件：packages/server/src/feishu-approval-config.ts
原文：
```
if (name !== "FEISHU_APP_SECRET" && [...value].length < MIN_KEY_CHARS)
```
改成：
```
if (name === "FEISHU_APPROVAL_CONTEXT_KEY" && [...value].length < MIN_KEY_CHARS)
```
Result: killed.

### 突变 M99 · feishu-approval 验收 8 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
    const view = await o.approvals.getApproval(person.principal, callback.approvalId);
```
改成：
```
    const view = await o.approvals.getApproval(person.principal, callback.approvalId, { approversOnly: true });
```
Result: still green, equivalent (stricter, not looser).

### 突变 M1 · feishu-approval 验收 1 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
if (person.tenant !== tenantId || person.principal.userId === a.initiatorId) return false;
```
改成：
```
if (person.tenant !== tenantId) return false;
```
（被杀）

### 突变 M5 · feishu-approval 验收 2 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
points.slice(0, SUMMARY_CHARS - 1)
```
改成：
```
points.slice(0, SUMMARY_CHARS)
```
（被杀）

### 突变 M6 · feishu-approval 验收 3 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
if (Array.isArray(value)) return value.map((item) => maskKeepingKeys(item, fields));
```
改成：
```
if (Array.isArray(value)) return value;
```
（被杀）

### 突变 M54 · feishu-approval 验收 4 · 门禁 test
文件：packages/core/src/approvals.ts
原文：
```
       VALUES ($1,$2,$3,$4::jsonb,$5,'pending',0,$6,$7)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
```
改成：
```
       VALUES ($1,$2,$3,$4::jsonb,$5,'pending',0,$6,$7)`,
```
（被杀）

### 突变 M3 · feishu-approval 验收 5 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
if (person.tenant !== tenantId || person.principal.userId === a.initiatorId) return false;
```
改成：
```
if (person.principal.userId === a.initiatorId) return false;
```
（被杀）

### 突变 M55 · feishu-approval 验收 6 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
      inner.action_type === "APPROVE"
        ? "approved"
```
改成：
```
      inner.action_type === "APPROVE"
        ? "denied"
```
（被杀）

### 突变 M56 · feishu-approval 验收 7 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
        : inner.action_type === "REJECT"
          ? "denied"
```
改成：
```
        : inner.action_type === "REJECT"
          ? "approved"
```
（被杀）

### 突变 M23 · feishu-approval 验收 8 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      return no("bad_signature");
```
改成：
```
    if (given.length !== expected.length) return no("bad_signature");
```
（被杀）

### 突变 M26 · feishu-approval 验收 9 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
if (result.reason === "not_pending") return no("not_pending", "这张单已经处理过了");
```
改成：
```
if (result.reason === "not_pending") return no("not_pending", cannot);
```
（被杀）

### 突变 M10 · feishu-approval 验收 10 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
task: (id) => (id === r.decidedBy ? status : "DONE"),
```
改成：
```
task: () => status,
```
（被杀）

### 突变 M12 · feishu-approval 验收 11 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
const EXPIRE_GRACE_SECONDS = 60;
```
改成：
```
const EXPIRE_GRACE_SECONDS = 0;
```
（被杀）

### 突变 M57 · feishu-approval 验收 12 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
      if (failed) return undelivered(failed, reply.code, reply.logId);
```
改成：
```
      if (failed) return undelivered("feishu_invalid_input", reply.code, reply.logId);
```
（被杀）

### 突变 M36 · feishu-approval 验收 14 · 门禁 test
文件：packages/server/src/feishu-approval-config.ts
原文：
```
        if (identities.has(identity)) {
```
改成：
```
        if (identities.has(identity) && false) {
```
（被杀）

### 突变 M34 · feishu-approval 验收 14 · 门禁 test
文件：packages/server/src/feishu-approval-config.ts
原文：
```
else if (list.length > MAX_APPROVERS)
```
改成：
```
else if (list.length >= MAX_APPROVERS)
```
（存活）

### 突变 M100 · feishu-approval 验收 15 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```
feishuApprovalEnvProblem(env, 4)
```
改成：
```
feishuApprovalEnvProblem(env, 3)
```
（被杀）

### 突变 M33 · feishu-approval 验收 15 · 门禁 test
文件：packages/server/src/feishu-approval-config.ts
原文：
```
[...value].length < MIN_KEY_CHARS
```
改成：
```
value.length < MIN_KEY_CHARS
```
（存活）

### 突变 M30 · feishu-approval 验收 15 · 门禁 test
文件：packages/server/src/worker.ts
原文：
```
    ...(o.operations ? { operations: o.operations } : {}),
```
改成：
```
```
（删掉这一行，存活）

### 突变 M28 · feishu-approval 验收 1 · 门禁 test
文件：packages/server/src/cli/serve.ts
原文：
```
      ...(approval
        ? {
            approvalSync: createApprovalSync({
```
改成：
```
      ...(approval && false
        ? {
            approvalSync: createApprovalSync({
```
（存活）

### 突变 M29 · feishu-approval 验收 6 · 门禁 test
文件：packages/server/src/cli/serve.ts
原文：
```
      ...(feishuCallback ? { feishuCallback } : {}),
```
改成：
```
```
（删掉这一行，存活）

### 突变 M101 · feishu-approval 验收 16 · 门禁 test
文件：packages/server/src/cli/feishu-approval-setup.ts
原文：
```
feishuApprovalEnvProblem(env, 3)
```
改成：
```
feishuApprovalEnvProblem(env, 4)
```
（被杀）

### 突变 M58 · feishu-approval 验收 17 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
          return typeof id === "string" ? { message_id: id } : {};
```
改成：
```
          return plainObject(reply.data) ? reply.data : {};
```
（存活）

### 突变 M24 · feishu-approval 验收 20 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
    if (pageOnly.has(JSON.stringify([view.system, view.tool])))
      return no("page_only", "这张单要在审批页批");
```
改成：
```
```
（删掉这两行，被杀）

### 突变 M15 · feishu-approval 验收 21 · 门禁 test
文件：packages/core/src/governance.ts
原文：
```
                !m.operation.trim() ||
                m.operation.startsWith(APPROVAL_SYNC_PREFIX)
```
改成：
```
                !m.operation.trim()
```
（被杀）

### 突变 M14 · feishu-approval 验收 22 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
OR (operation = ANY($10::text[]) AND system = ANY($11::text[])))
```
改成：
```
OR (left(operation, $8) = $9 AND cardinality($10::text[]) >= 0 AND system = ANY($11::text[])))
```
（被杀）

### 突变 M39 · feishu-approval 验收 23 · 门禁 test
文件：packages/core/src/approvals.ts
原文：
```
          if (o.approvalSync)
            await insertApprovalSync(
```
改成：
```
          if (o.approvalSync && false)
            await insertApprovalSync(
```
（被杀）

### 突变 M37 · feishu-approval 验收 24 · 门禁 test
文件：packages/core/migrations/0003_worker_approval_status.sql
原文：
```
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
```
改成：
```
  USING (true);
```
（被杀）

### 突变 M13 · feishu-approval 验收 25 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
AND now() < a.expires_at + make_interval(secs => $5)`
```
改成：
```
AND now() < a.expires_at AND $5 > 0`
```
（被杀）

### 突变 M18 · feishu-approval 验收 10 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
return rows.length === 0 || rows[0]!.status === "approved" || rows[0]!.status === "denied";
```
改成：
```
return rows.length === 0 || rows[0]!.status === "approved";
```
（存活）

### 突变 M11 · feishu-approval 验收 26 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
    "approval_sync.open": (m, limits) =>
      syncInstance(m, limits, (d) => ({
        status: "PENDING",
        at: d.createdAt,
```
改成：
```
    "approval_sync.open": (m, limits) =>
      syncInstance(m, limits, (d) => ({
        status: "PENDING",
        at: Date.now(),
```
（被杀）

### 突变 M25 · feishu-approval 验收 27 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
    if (!person) return no("unknown_user");
```
改成：
```
    if (!person) return no("unknown_user", "你不能批这张单");
```
（被杀）

### 突变 M52 · feishu-approval 验收 10 · 门禁 test
文件：packages/server/src/feishu-approval.ts
原文：
```
(person) => person.tenant === tenantId && person.principal.userId === a.approverId,
```
改成：
```
(person) => person.principal.userId === a.approverId,
```
（存活）

### 突变 M48 · feishu-approval 验收 26 · 门禁 test
文件：packages/core/src/outbox.ts
原文：
```
return rows.length === 0 || rows[0]!.status
```
改成：
```
return rows[0]!.status
```
（存活，等价）

### 突变 M51 · feishu-approval 验收 8 · 门禁 test
文件：packages/server/src/http.ts
原文：
```
      callback
        ? FEISHU_CALLBACK_BYTES
        :
```
改成：
```
      callback
        ? MAX_BODY
        :
```
（存活，等价）

### 突变 M102 · feishu-approval 验收 8 · 门禁 test
文件：packages/connectors/src/feishu-approval.ts
原文：
```
    if (body.byteLength > MAX_CALLBACK_BYTES) return no("too_large");
```
改成：
```
```
（M73 重新登记：删掉这一行）

### 突变 M103 · feishu-approval 验收 27 · 门禁 test
文件：packages/server/src/http.ts
原文：
```
    if (!body && callback) {
      c.set("traceId", freshTraceId());
      c.set("callbackReason", "invalid");
      c.res = Response.json({ message: CALLBACK_UNUSABLE, without_prefix: true }, { status: 400 });
      return;
    }
```
改成：
```
```
（M94 重新登记：删掉这个分支）

## 评审 · 2026-12-06 · 审过 8c8a672
结论：通过    评审：第 2 轮，增量：只看 27edfd7..8c8a672（作者的 3049914、7c35c72、11e4332；8c8a672 只是第 1 轮的 log.md）。对照 spec、安全、突变三个视角合在一轮，由一个新上下文的 Opus 子 agent（Opus 5.5，claude-opus-5-5）做，没看作者的对话；读了第 1 轮记录、增量 diff、spec、0001/0003 迁移、`tests/core/web-migration.pg.test.ts`、`tests/core/approval-sync-worker.test.ts`、新的 `tests/server/feishu-approval-wiring.test.ts`、`packages/server/src/cli/worker.ts`、D5 决策卡。在 8c8a672 的临时 worktree 里重打突变、跑全量 `pnpm test`（沙箱外，75 个文件 1144 个用例全绿）。spec 改动核下来是澄清不是放宽：`0003` 不另加策略，租户隔离仍由 `0001` 不带 TO 的 `tenant` 策略（FORCE RLS）管住 `biz_worker`，M104 证明验收 24「读不到别的租户的行」仍由测试守着；回退段只是把漏掉的步骤补全，不涉及新机制，不用 owner 另批。未开自动合并：还没有 PR，合并留给 owner
突变：重打第 1 轮存活的 14 个（M18、M40、M90、M28、M29、M30、M41、M42、M43、M33、M46、M44、M100、M34），另复核作者引用的 M12，全部变红；对增量新出 3 个（M104–M106，都针对 `0003`），首跑全部变红，存活 0；3 个都登记在下面。wiring 测试的代理池只替换启动时的角色查询，其余查询原样走 PGlite，M28/M29/M30/M41/M42/M43 都在它上面变红，不是空心。
发现：
- [blocker] 后台进程判「已决定」时漏掉 `denied`，全量测试照样全绿（第 1 轮） · 证据：本轮在 8c8a672 重打 M18、M40、M90，`tests/server/feishu-approval.core.test.ts`「feishu-approval 验收 10: 决定后同步结果、过期不再同步」变红（加了经回调拒绝的单，过期后断言调用数仍是 sent + 3） · 已修 3049914
- [major] `tests/core/web-migration.pg.test.ts` 在真 Postgres 上会红（第 1 轮） · 证据：本轮在 PGlite 上照第 1 轮方法复现：只跑 0001 建库，以 `biz_owner` 用同一组 `pg_class` / `pg_policies` / `pg_roles` 查询拍快照，再跑 0002、0003 后重拍；用 HEAD 的 0003 两次快照相等，换回 27edfd7 的 0003 则不等。列级 GRANT 记在 `pg_attribute.attacl`，不进被比较的 `relacl`。本机没有 Docker，没跑真 `pnpm test:pg` · 已修 3049914
- [major] 生产入口的接线全无测试（第 1 轮） · 证据：本轮重打 M28、M29、M30、M41、M42、M43，`tests/server/feishu-approval-wiring.test.ts`「feishu-approval 验收 1、6: 真起的服务和后台进程接上了同步和回调」全部变红；待批单用不带 `approvalSync` 的 governance 建，同步行只可能来自 serve 自己的决定 · 已修 7c35c72
- [major] 「迁移和回退」写得不全（第 1 轮） · 证据：本轮在 PGlite 上照 spec 新写的步骤实跑：HEAD 建库后用只含 0001、0002 的目录跑 `migrate` 报 `applied migration was deleted`；以 `biz_owner` 执行 spec 写的 REVOKE 和删 `biz.schema_migrations` 那一行后，旧目录 `migrate` 返回 `[]`，`biz_worker` 对 `status` 已无 SELECT 权，再用 HEAD 目录前滚只重跑 0003 且成功。runbook 回退段写法一致 · 已修 3049914
- [major] 验收 15「长度按字符数」测不出来（第 1 轮） · 证据：本轮重打 M33、M46，`tests/server/feishu-approval-config.test.ts` 新用例 `FEISHU_APPROVAL_CALLBACK_KEY=🔑×16` 变红 · 已修 7c35c72
- [建议] Markdown 转义集只测了一部分（第 1 轮 M44） · 证据：本轮重打 M44，`tests/connectors/feishu-approval.test.ts`「feishu-approval 验收 3: 摘要转义 Markdown 符号、拆开网址；表单不加反斜杠」变红 · 已修 7c35c72
- [建议] 10 秒单次请求上限没测（第 1 轮 M45） · 证据：存活突变 M45 · 不修：只算建议，没有它时请求仍受后台进程截止时间（`leaseMs/2`）约束
- [建议] 验收 25 的测试没测宽限期（第 1 轮） · 无证据 · 不修：宽限期由验收 11「过期加 60 秒前不发终止，之后才发」守着，本轮复核 M12 在它上面变红
- [建议] `deferExpire` 读库出错时放行（第 1 轮，安全） · 无证据 · 不修：要多假设那一刻数据库出错且决定事务跨过期，在「防谁」之外
- [建议] 0003 的 `worker_read` 策略多余（第 1 轮） · 证据：等价突变 M88；3049914 已删该策略，本轮 M104 证明隔离仍有测试守着 · 已修 3049914
- [建议] HTTP 层 64 KiB 上限没单测（第 1 轮 M74） · 证据：等价突变 M74（已撤销） · 不修：`readCallback` 解密前照样按 64 KiB 拒，应答相同
- [建议] 名单上限差一（第 1 轮 M34） · 证据：本轮重打 M34，新用例「名单正好 200 条可以」变红 · 已修 11e4332
- [建议] 找决定人时去掉租户过滤（第 1 轮 M52） · 证据：存活突变 M52 · 不修：要多假设同一对 issuer + sub 在两个租户各有一条且 `feishuUserId` 不同
- [建议] `notify` 成功时存整个 `data`（第 1 轮 M58） · 证据：存活突变 M58 · 不修：只算建议，要多假设飞书的 `data` 里带敏感内容
- [建议] D5 决策卡「选错难退吗」还写着「回退时收回权限即可」，和改过的 spec「迁移和回退」不一致：只撤权限，旧版本的 `db:migrate` 仍会因 `schema_migrations` 里的 0003 行拒绝执行（本轮新发现） · 证据：上面第 4 条的 PGlite 实跑；`docs/features/feishu-approval/decisions.md` D5 · 不修：只算建议，决策卡记的是当时的取舍，回退步骤以 spec「迁移和回退」和 runbook 为准

### 突变 M104 · feishu-approval 验收 24 · 门禁 test
文件：packages/core/migrations/0003_worker_approval_status.sql
原文：
```
GRANT SELECT (tenant_id, id, status, expires_at) ON biz.approvals TO biz_worker;
```
改成：
```
GRANT SELECT (tenant_id, id, status, expires_at) ON biz.approvals TO biz_worker;
CREATE POLICY worker_read ON biz.approvals FOR SELECT TO biz_worker USING (true);
```
（被杀：验收 24 用别的租户读到一行）

### 突变 M105 · feishu-approval 验收 24 · 门禁 test
文件：packages/core/migrations/0003_worker_approval_status.sql
原文：
```
GRANT SELECT (tenant_id, id, status, expires_at) ON biz.approvals TO biz_worker;
```
改成：
```
GRANT SELECT (tenant_id, id, status, expires_at, args) ON biz.approvals TO biz_worker;
```
（被杀）

### 突变 M106 · feishu-approval 验收 11 · 门禁 test
文件：packages/core/migrations/0003_worker_approval_status.sql
原文：
```
GRANT SELECT (tenant_id, id, status, expires_at) ON biz.approvals TO biz_worker;
```
改成：
```
GRANT SELECT (tenant_id, id, status) ON biz.approvals TO biz_worker;
```
（被杀：验收 11 两条、验收 24）

## 实施 · 2026-12-06 · CI 的 pg job 补一处
- CI 第一次跑 `test:pg`（PR yiongq/mortise#18）挂在 `tests/core/storage.pg.test.ts`「01 验收 11: 运行权限逐列严格匹配存储表，跨租户外键被拒」：它逐列钉死各角色的权限，没算 `0003` 给 `biz_worker` 的四列 `SELECT`。本机没有 Docker，实现时没跑到这条。
- 测试改动：tests/core/storage.pg.test.ts · 01 验收 11 · `biz_worker` 在 `biz.approvals` 上多允许 `tenant_id`、`id`、`status`、`expires_at` 四列的 `SELECT`（spec 接口第 3 节和验收 24 要求的），其余列和其余权限照旧逐列判否，没放宽别的
单点核对：8f4a264 · 看了 `tests/core/storage.pg.test.ts`「01 验收 11: 运行权限逐列严格匹配存储表，跨租户外键被拒」和 log.md 的「测试改动」行，另看 14aa8f5 的 stat（只带进 maintenance-workorder 文档和重新生成的 docs/README.md）：只新加 `columnSelect`，仅在 `biz_worker`、`approvals`、`tenant_id`/`id`/`status`/`expires_at`、`SELECT` 同时成立时期望为真；`workerGrants.approvals` 仍是 `[]`，表级权限照旧全判否，app 角色、其余列、INSERT/UPDATE/REFERENCES 照旧逐列精确判，0003 多给一列也会红；「测试改动」行与代码一致。本机没有 Docker，没跑 `test:pg` · 通过
单点核对：4d778dd · 看了 `git show 4d778dd -- tests docs/features/feishu-approval/log.md`：`tests/connectors/feishu-approval.test.ts` 加「验收 17: 机器人消息的应答只留 message_id」「验收 12: 单次请求最多等 10 秒，后台截止时间更远也一样」，`tests/server/feishu-approval-sync.test.ts` 加「验收 10: 同一身份在两个租户的名单里，决定人按这张单的租户找」；只加用例和 `vi` 导入，没改弱已有断言。在 4d778dd 的临时 worktree 里按登记块打上 M45、M58、M52，各自只让对应的新用例变红（未打突变时两个文件 26 条全绿）。「实施」一节和代码一致；其中「63 个里 60 个变红」和那次偶发的警告是作者的记录，我没重跑全量 `--mutants`。本记录里 M45、M58、M52 三条原写「不修：只算建议」，log.md 只往后追加不改旧行，以这一行为准：这三条已由 4d778dd 修掉 · 通过

## 走查 · 2026-12-06 · 真飞书，跑在 73bd77f 合进 main 之后的 673f3c2
owner 经协调会话转来放行（钥匙串三项放好后回「好了」），范围是清单 a–h；每步之前在本会话里先说，要 owner 动手的地方在本会话里叫他。
- 环境：本机 Docker 起 Postgres 18（只绑回环），照 `packages/server/demo/bootstrap.mjs` 的步骤建角色、跑迁移、装演示表；serve 和 worker 用 pnpm 原生起；身份是合成的平台凭证和 actor 令牌（`mint-token`）；飞书四把钥匙从钥匙串取进进程环境变量，不打印、不写文件。走查目录在仓库外，跑完后在里面逐把比对过，没有任何一把。
- a. cloudflared 临时隧道（`--protocol http2`）一次建起。
- b. `feishu-approval-setup` 对飞书建审批定义成功，打印的编号写进系统配置文件。第 1 次真调飞书。
- c. serve、worker 起来，经隧道 `/health/live` 200。
- d.（验收 18 手机）AI 经 MCP 调 `demo_write` 得到「待审批」；worker 投出 `open` 和 `notify`，各 1 次成功。owner 手机上点「同意」：回调 200、原因词 `decided`，单子变已批准，`result` 1 次投出。AI 再调，写操作执行（`ok`）。
- f.（验收 18 电脑端卡片）同上，第二张在电脑端卡片上点「同意」，结果相同。
- g.（验收 19 侧边栏登录）没跑：审批页要本机登录（演示用的 Casdoor），这套环境没配。owner 选跳过，验收 19 仍是（人工），留到配好登录再做。
- h. 两张单都已同意，飞书里没有待办的单；`expire` 行到期时会因为已决定而跳过。已停 worker、serve 和隧道，删了数据库容器。日志里没有 5xx。
- 顺带看到的（不是 Mortise 的问题）：走查用的系统配置没给演示表的 `secret` 字段配抹字段，执行结果里带出了这个合成字段；仓库自带的演示绑定是配了的。worker 读审批单时，`ORDER BY created_at` 会报权限错误：0003 只给了四列，符合验收 24。

## 实施 · 2026-12-06 · 本地重放突变后补三条测试
- 合进带 `related_gates` 的 main（ab955df）后，本地跑 `python3 .sdd/spec-check.py --mutants`：63 个里 60 个变红，存活 3 个，是第 2 轮记成「不修：只算建议」的 M45（单次请求 10 秒上限）、M58（`notify` 应答只留 `message_id`）、M52（找决定人要按租户）。CI 的 `--mutants` 对存活的一律拦，所以补测试，不再按建议放着。
- 新增用例：「feishu-approval 验收 12: 单次请求最多等 10 秒，后台截止时间更远也一样」、「feishu-approval 验收 17: 机器人消息的应答只留 message_id」、「feishu-approval 验收 10: 同一身份在两个租户的名单里，决定人按这张单的租户找」。三个突变分别打上后，对应用例都变红。只加用例，没改已有断言。
- 那次重放还警过一次「`packages/connectors/src/feishu-approval.ts` 的相关测试在没打突变时不绿」；单独重跑 `vitest related` 是 20 个文件 331 条全绿，按偶发处理。

## 验收 · 2026-12-06
- 主会话问之前先向 owner 说明：验收 19（侧边栏里登录的那一步）上次真实走查跳过了，其余的真实飞书走查通过；然后问「feishu-approval 改 implemented 吗？」。
- owner 验收：「feishu-approval 改 implemented」（owner 和主会话的对话，2026-12-06，由主会话转达）。spec 页头的 Status 和 Approved、总参考阶段表的状态列随之改了；「以后再说」补了一行验收 19 的真实走查，docs/README.md 重新生成。
- 验收 19 没有走过，不算通过，仍是（人工），见上面「走查 · 2026-12-06」第 g 条。
- 最后一轮 CI（fc0b27d，run 47603558685）全绿；突变重放 63 个全部杀死，用了 41 分 6 秒，其中 59 个相关测试就杀死、4 个退回全量才杀死。
