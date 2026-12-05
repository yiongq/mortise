# feishu-connector · log

## 挑刺评审 · 2026-12-05 · 审过 0b31c02
评审人：新上下文的 Opus 子 agent，只读 spec、evidence、decisions、research 和仓库代码，没调飞书。突变：无（审 spec）。
评审写了两个小程序留在 `research/`：`queue-model.mjs`（排队、令牌、重试间隔的模型，虚拟时钟）、`jsonb-key-order.mjs`（发件箱 payload 读回来的键序）。跑法：`node docs/features/feishu-connector/research/queue-model.mjs`、`node docs/features/feishu-connector/research/jsonb-key-order.mjs`，都不连网。

发现和处置（1 个 blocker、10 个 major、11 条建议）：

| 编号 | 问题 | 证据 | 处置 |
|---|---|---|---|
| B1 | 工具输入用了「几种形状选一」「可为 null」，服务端编不过，服务起不来；19 条验收都发现不了 | `packages/server/src/tool-schema.ts` → `compileToolInput` 的分支里没有这两种；评审用 zod 实测抛错 | 已修：「接口」第 3 节改成一个严格对象，`equals` 一律字符串，新增不收 `null`；验收 1 加 `compileToolRegistry` |
| M1 | 原因词出不了连接器：读被核心换成「执行失败」，写的 `message` 不存 | `call-audit.ts` → `classifyError`；`delivery.ts` → `attemptDelivery` | 写一侧已修：原因词放进 `response.reason`。读一侧：一页写明调用方只看到失败；要不要改核心透出原因，交 owner（plan Open） |
| M2 | `where` 原样发给飞书，行规则和抹字段在这之后才做：能用条件猜出被抹掉的列，能用 `limit` 二分数出行规则之外的行数 | 评审给的两种查询；`guard.ts` → `filterResult` 在 `execute` 之后 | owner 选 D10=A：设置里加 `filterable`，默认 false；行数泄露写进「不防什么」；验收 6、8 已加 |
| M3 | 隔 10 分钟重发飞书回 1254608，现在归「其它 code」会判成失败，可表里已有这一行；发件箱第 5 次起的重试都落在这一段 | evidence.md P3 补测；`delivery.ts` → `DEFAULT_RETRY`；queue-model 第三节 | owner 选 D11=A：1254608 算已投递、不带记录编号，已进第 7 节和验收 11。防重一共管多久还在测，记在开放问题 |
| M4 | 同一条消息两次投递的请求体可能不同：payload 键序、两次之间改了设置 | jsonb-key-order.mjs | 已修：请求体按设置里 `fields` 的顺序；验收 12 比字节；「迁移和回退」加一句。飞书比对看不看键序后来实测：不看（evidence.md P5） |
| M5 | 验收 18 写成批准后自动执行，实际要发起人再调一次 | `approvals.ts` → `decide`；`tests/core/governance.approval.test.ts` | 已修 |
| M6 | 验收 16 分不出排队按表别名还是按 `appToken` | queue-model 第一节 | 已修：加一张共用 `appToken` 的表；知识库编号和自身编号被当成两个表格写进一页 |
| M7 | 换令牌失败的结果可能被一直沿用，验收 14 测不出 | queue-model 第二节 | 已修：第 6 节加「失败不留」，验收 14 加恢复后再调 |
| M8 | 请求格式没写死：`page_size` 的位置、数字和日期条件的值 | research/bitable-records.md；探针脚本实际用的写法 | 已修：第 4 节写出完整请求，验收 4、5、10 做深度相等，验收 19 加带条件和卡上限的查询 |
| M9 | `fetch` 默认跟随重定向，会把带密钥的请求体重发到别处 | 评审本机实测 307 | 已修：每个请求 `redirect: "error"`，进规矩和验收 15 |
| M10 | `required` 和 `limit` 没有出处 | decisions.md 里找不到 | 已修：补进「agent 自定」 |
| S1–S4 | 读的时限、写的 15 秒从哪算、排队中的中止、飞书侧仍可能重叠 | queue-model | S1–S3 已修进第 4、5 节和验收 17；S4 写进一页 |
| S5 | 令牌：先后两个失效多换一次；临到期换失败时旧令牌其实还能用 | queue-model 第二节 | 前一半已修（第 6 节、验收 14）；后一半不采纳，理由记在 decisions「agent 自定」 |
| S6 | 时区那条参照写错 | UTC 中午 12 点在 UTC+12 及更东才偏 | 已修（一页、decisions） |
| S7 | 第 3 节和第 4 节第 5 步对单选输出说法不一 | spec 原文 | 已修 |
| S8 | 旧文字没更新 | spec、plan | 一页已修；第 7 节末段和开放问题第 1 条已按 D11 改；plan 已更新 |
| S9 | 报错词该用正则卡住；读一侧没放 `msg` 哨兵；令牌只在头里没查 | 验收原文 | 已修（验收 1、6、11、15） |
| S10 | 一个部署只能给一个租户接飞书 | 第 4 节第 1 步 | 写进一页 |
| S11 | 验收 19 的「重投」和删行 | 发件箱不重投已投递的消息；P3 应用无删除权限 | 已修 |
| 附 | 只核对列名、不核对类型，一页没说 | D3 和「agent 自定」 | 写进一页 |

没能查的（都要调飞书）：防重比对看不看键序；什么时候从返回原记录变成 1254608；防重一共管多久；`conditions` 和 `children` 能不能同时出现；真实环境会不会返回 3xx。

## 可测性试译 · 2026-12-05 · 审过 0b31c02
试译人：新上下文的 Opus 子 agent，只读 spec.md。读的是 0b31c02 之后工作区里的 spec，挑刺评审的修改已经在里面。
- 验收 1 · 工具名要不要比顺序 · 改了：写明不看顺序
- 验收 2 · 「同时做两处改动」是哪两处 · 改了：指定「顶层加 `appSecret`」和「`appId` 改成 `abc`」
- 验收 3 · 系统配置文件的外层结构和两个加载函数的参数没写 · 不改：那是 connector-settings 和 systems-config 的接口，「外部依据」已指过去
- 验收 4、6、10、13 · 假飞书查询、新增、换令牌成功应答的外层结构没写 · 改了：验收标准开头补了三种应答的形状，下一页看 `has_more`
- 验收 11 · 失败和重复提交时 `log_id` 取响应头还是响应体 · 改了：一律取响应头 `x-tt-logid`，验收 11 的应答都带这个头
- 验收 12、14 · 哪些原因词后面允许带错误码 · 改了：验收标准开头写明都允许
- 验收 9 · 调不存在的工具抛什么错 · 改了：写明什么错不限
- 验收 8、18 · 用真核心时权限配置和入口函数怎么写 · 不改：照核心现有测试的写法（`tests/core/governance.approval.test.ts`、`packages/core/test/pglite.ts`），不在这份 spec 里重抄
- 验收 8 · 第二次调用「失败」是哪种结果 · 改了：只断言结果不是 `ok`，且假飞书没多收到请求
- 验收 18 · 「状态是 delivered」去哪里看 · 改了：看调用返回的 `writes[0]`
- 验收 18 · 发起人自己批「被拒绝」怎么体现 · 不改：这是核心已有的行为，核心自己的测试守着；这里要守的是之后假飞书没收到请求
- 验收 15 · 夹带地址的值放在哪种调用里、地址跟什么比 · 改了：查询条件的 `equals` 和新增的列值，地址和验收 4、10 的一样
- 验收 16 · 「此刻只收到一个」等多久再断言 · 不改：测试手法，等第一个请求到了再冲几轮微任务即可
- 验收 17 · `o.deadline` 的类型、时限用哪个时钟 · 改了一半：`now` 只管令牌到期，时限用计时器；`o.deadline` 的类型以 `packages/core/src/types.ts` 的 `OutboxDelivery` 为准，不重抄
- 验收 17 · 假飞书不应答时理不理中止信号 · 不改：两种假飞书下结果都得一样，测试作者任选
- 规矩「地址以写死的地址开头」 · 字符串前缀还是同源，和验收 15 不一致 · 改了：规矩改成和验收 15 一样的写法
- 规矩「行数不超过 limit」 · 飞书多返回却没说有下一页时怎样 · 改了：第 4 节第 4 步加「返回的行比 `limit` 多也报 `feishu_too_many_rows`」
- 规矩「公开导出不变」 · 没有验收 · 改了：写明不写测试，靠分层检查和评审
- 验收 19 · 真跑用哪份设置、经哪个入口 · 改了：表和列见 evidence.md，查询直接调连接器

## 评审 · 2026-12-05 · 审过 57a89ba
结论：通过    评审：这份目前只有文档和 `research/` 下两个不进生产的小程序，没有生产代码；和 connector-settings 的第 2、3 轮复审是同一个新上下文的 Opus 子 agent，只读。`queue-model.mjs` 只用 Node 内置，`jsonb-key-order.mjs` 只用 PGlite 内存库；两个文件都不连网、不读密钥和环境变量、不写文件，`packages`、`tests`、`scripts` 里没有引用；各跑一次都正常退出。`queue-model.mjs` 抄的重试间隔和 `packages/core/src/delivery.ts` 一致。spec 在 ee42be2、57a89ba 里的改动（接口第 2 节一句、压缩措辞、修订记录）逐处看过，没有放宽。第 3 轮维持结论。未开自动合并：还没有 PR
突变：无（没有生产代码）
发现：
- [建议] `queue-model.mjs` 是按 0b31c02 的 spec 写的，现在跑出来的部分 VIOLATION 和现行 spec 不一致（1254608 已按 D11 算已投递，分界是 3 到 7 分钟不是 10 分钟） · 证据：它的输出里仍有「→ rejected feishu_rejected」 · 不修：它是挑刺评审当时的证据，上面「挑刺评审」一节写明了审的是 0b31c02、每条的处置都在那张表里；现行 spec 只引用 `jsonb-key-order.mjs`。评审同意
单点核对：b67f17b · 看了 `git diff 57a89ba b67f17b`：只改了 connector-settings 的 spec 和测试，没动这份的文件，也没碰生产代码 · 通过

## 实施 · 2026-12-05
分支 `feishu-connector-impl`，步骤 4 到 10。每一步先写测试看它红，再写实现：步骤 4 的 28 条先因模块不存在而红；步骤 5、6 加的 48 条、步骤 7、8 加的 55 条都先红后绿。步骤 9 的集成测试（验收 3、8、18）和接进内置清单是一起写的，没有单独看过红，留给评审的突变去验。

写入这一侧第一次跑有 2 条不过，是测试辅助函数写错了（给默认参数传 `undefined` 会取到默认值），改的是测试，实现没动。

spec 没写、实施时自定的几处（都往严的方向，可推翻）：
- `createFeishuConnector` 收到没过检查的设置时抛 `feishu_invalid_settings`；加载函数会把它报成 `connector_failed`。spec 只说了设置过了检查时不抛错。
- 没设 `FEISHU_APP_SECRET` 时取令牌直接算 `feishu_auth_failed`，不发请求。
- 一张表没有任何列标 `filterable` 时，查询工具的输入里没有 `where` 这个键（服务端的模式编译器不收空的枚举）；连接器自己的校验照样拒绝。
- 数字列的 `equals` 只收 `-?数字(.数字)?`，整数和小数部分各最多 20 位；不收指数写法。
- 发件箱消息的 `payload` 多出 `table`、`fields`、`enqueued_at` 之外的键，算 `feishu_invalid_input`。
- 飞书应答 `code` 0 但没有记录编号时仍算已投递，`response` 里不带 `record_id`。
- 查询应答里某条记录没有 `record_id`、或 `items` 不是数组，算 `feishu_bad_value`。
- `client_token` 用 `encodeURIComponent` 编码后放进地址；UUID 编码前后一样，所以和「原样传」不冲突，只是防别的字符改写地址。
- 写的 15 秒从这条消息轮到它时起算，换令牌的时间算在里面。
- 只有 `from` 没有别的条件时，发给飞书的 `conditions` 是空数组加 `children`。这种组合没在真飞书上测过（P5 测的是直接条件加嵌套一起用），走查时要补测。

检查：`pnpm check` 在沙箱里 1040 条过、1 条不过，不过的是 AGENTS.md 记着的那条 `cli.test.ts`（沙箱读不到 `~/.npmrc`）。`pnpm test:pg` 没跑。

## 评审 · 2026-12-05 · 审过 991ccd5
结论：通过    评审：heavy，共两轮，各是一个新上下文的 Opus 子 agent，只读，突变做完都还原，工作区干净。第 1 轮审 828eb7a，结论不通过：没有 blocker，5 条 major（4 条测试缺口、1 条文档写反），9 条建议。修复提交成 991ccd5。第 2 轮另派一个没看过作者对话的子 agent 审 991ccd5，只给两次提交和第 1 轮的发现清单：5 条 major 都处置属实，991ccd5 改的两处生产代码（`parseSearch` 的默认值、`send` 的 code 判断）没有放宽也没有退化，新用例没有空心断言，验收 14、16、17 的新用例连跑 15 遍没有抖动；另报 5 条建议。`tests/connectors` 230 条全过。作者在沙箱里跑 `pnpm check`：除 AGENTS.md 记着的那条 `cli.test.ts` 外全过。`pnpm test:pg` 没跑，等 CI 的 `pg`。未开自动合并：还没有 PR
突变：两轮共 110 个。第 1 轮 66 个（M1 到 M66），杀死 54 个，存活 12 个：M12、M20、M21、M25、M34、M58、M59 在 991ccd5 补了用例，第 2 轮重做已杀死（R2-M3、R2-M6、R2-M4、R2-M7、R2-M5、R2-M1、R2-M2）；M49、M60、M61、M62 不修，见发现；M50（去掉建连接器时的设置复查）在 spec 的前提下等价。第 2 轮 44 个（R2-M1 到 R2-M44），杀死 29 个，存活 15 个：R2-M13、R2-M14、R2-M15、R2-M16 就是第 1 轮不修的那四个；R2-M22、R2-M24 到 R2-M29、R2-M38、R2-M40 见发现；R2-M33（业务请求不带 content-type，spec 没规定，验收 19 真调时会碰到）和 R2-M37（`expires_in` 不是正数，飞书不会给）评审认为不用报
发现：
- [major] 同一个多维表格有三条以上的消息交错时，排队没有测试守 · 证据：M58（排队链不接前一个）、M59（清理队尾时不核对是不是自己）存活，评审的探针能杀 · 已修 991ccd5，第 2 轮已复审：验收 16 加三条消息交错的两例，R2-M1、R2-M2 被杀死
- [major] 「别的请求已经换过令牌时，晚到的令牌无效应答不把新令牌丢掉」没有测试守 · 证据：M12 存活 · 已修 991ccd5，第 2 轮已复审：验收 14 加一例，R2-M3 被杀死
- [major] 读不出 code、HTTP 429 算限流，没有测试守 · 证据：M21 存活 · 已修 991ccd5，第 2 轮已复审：验收 11 加响应体不是 JSON 的 429、404 两例，R2-M4 被杀死
- [major] 日期列的条件只写 `field` 时要拒绝，没有测试守 · 证据：M34 存活 · 已修 991ccd5，第 2 轮已复审：验收 6 加一例，R2-M5 被杀死
- [major] `docs/reference/feishu.md` 把 `isGreater` 的方向写反了 · 证据：evidence.md P3、P4（零点整的行不命中，零点之后的行命中） · 已修 991ccd5，第 2 轮已复审：改成「严格晚于那天零点」
- [建议] 返回的行数正好等于 `limit` 时算成功，没有测试守 · 证据：M20 存活 · 已修 991ccd5，第 2 轮已复审：R2-M6 被杀死
- [建议] 等令牌的时候也受 `o.deadline` 管，没有测试守 · 证据：M25 存活 · 已修 991ccd5，第 2 轮已复审：R2-M7 被杀死
- [建议] 计时器和 `o.signal` 的监听器用完不清，没有测试守 · 证据：M60、M61、M62 存活，第 2 轮 R2-M13、R2-M14、R2-M15 仍存活 · 不修：后果只是计时器事后对已结束的请求再中止一次；核心的 `packages/core/src/delivery.ts` → `callDeliver` 每次投递都新建 AbortController，监听器不会越积越多。第 2 轮评审同意
- [建议] 飞书答 code 0 但 HTTP 不是 2xx 时算成功，没有测试守 · 证据：M49、R2-M16 存活 · 不修：构造出来的情形，evidence.md 里成功的应答都是 HTTP 200；反方向（HTTP 200、code 是失败）验收 11 守着。第 2 轮评审同意
- [建议] 飞书的 `code` 不是非负整数时，报错信息会不合「原因词加数字」的格式 · 证据：第 1 轮探针，code 1.5 时报错带出 `1.5` · 已修 991ccd5，第 2 轮已复审：`send` 只认非负的安全整数，R2-M8、R2-M9、R2-M10、R2-M21 被杀死
- [建议] 查询的 `limit`、`where` 传 `null` 被当成没传 · 证据：第 1 轮探针 · 已修 991ccd5，第 2 轮已复审：只有键缺失才取默认值，R2-M11、R2-M12、R2-M17、R2-M18、R2-M19 被杀死
- [建议] `docs/reference/feishu.md` 能力表三行说得比证据多（查询默认行数、防重的时间范围、权限免审） · 证据：对照 evidence.md E3、P5 和 `research/bitable-records.md` · 已修 991ccd5，第 2 轮已复审：前两行属实；权限行还留着半句泛指的「在自建应用里是免审权限」，见下面一条
- [建议] `docs/architecture/overview.md`「信任边界」两句说得比实际多 · 证据：没有机制拦连接器绕过核心 · 已修 991ccd5，第 2 轮已复审
- [建议] `docs/ops/runbook.md` 的原因词表不全 · 证据：对照 `feishu.ts` 的原因词 · 已修 991ccd5，第 2 轮已复审：补了 4 个
- [建议] `docs/reference/feishu.md` 权限行前半句「这两项在自建应用里是免审权限」和句末「哪些算免审由各企业的管理员配置」自相矛盾 · 证据：evidence.md E3 · 已修 b53da29：删掉泛指的半句，只留 owner 企业里实测的结果
- [建议] `docs/ops/runbook.md` 把 `feishu_wrong_tenant` 写成「正常用不会出现」，但发件箱里还有旧消息时改了设置里的 `tenantId` 就会出现 · 证据：`feishu.ts` → `deliver` 第一步按现在的 `settings.tenantId` 比较 · 已修 b53da29：拆成单独一行，写明先核对 `tenantId` 有没有改过
- [建议] 设置检查的几处边界没有测试守：`appId`、`tableId` 的格式要整串匹配，`tenantId` 不许空，表、列、选项的个数上限 · 证据：R2-M24 到 R2-M29 存活，位置是 `feishu.ts` → `checkFeishuSettings` · 不修：能写出这种设置的只有配置作者，spec「不防什么」已把配置作者排除在外；走查时如果 owner 要再补
- [建议] 查询工具说明里「最多返回 500 行，超过会报错，请加条件」这句没有测试守 · 证据：R2-M38 存活 · 不修：说明文字，定级表里算建议，不为一句话加断言
- [建议] 调 `deliver` 时 `o.signal` 已经中止的情形没有测试守 · 证据：R2-M40 存活 · 不修：核心的 `callDeliver` 不会传进已中止的 signal
- [建议] 飞书的格子显式给 `null` 的情形没有测试守 · 证据：R2-M22 存活，位置是 `feishu.ts` → `cell` · 不修：P4 实测空格子不带键，这是构造出来的情形
单点核对：b53da29 · 看了 `git diff 991ccd5 b53da29`：只改了 `docs/reference/feishu.md` 权限行的半句和 `docs/ops/runbook.md` 原因词表的一行（拆成两行），没碰生产代码和测试 · 通过

评审没能验证的，留给步骤 12 的走查和验收 19：
- 换令牌的表单写法、`page_size` 放在地址里、筛选 JSON（尤其只有 `from`、`conditions` 是空数组这一种）、日期按 UTC 中午归到当天、`client_token` 防重、`x-tt-logid`，都只在假飞书上测过。
- 飞书会不会返回负数或小数的 `code`。991ccd5 把这类当成读不出 code，配上 HTTP 5xx 时从「失败」变成了「重试」；evidence.md 里没有这种应答。
- 应用不是表格协作者时飞书返回哪个错误码，runbook 里是推的，没实测。
- `tableId` 的格式不整串匹配时会不会把请求带出写死的地址前缀（R2-M24），只按 URL 规范推过，没实际跑。

## 验收 · 2026-12-05
走查准备（步骤 12）：agent 在 owner 的机器上、提交 9ae9719 上把三个场景走了一遍。场景三的四段真调飞书，每段跑之前 owner 在对话里说了「跑 search」「跑 from」「跑 limit」「跑 order」「重跑 order」。原始输出：`.sdd/local/walkthrough/feishu-connector/dry-run-2026-12-05.txt`（场景一、二）、`live-2026-12-05.txt`（场景三）。

- 场景一（验收 2、3）配置写错一处：把一列的 `type` 写成 `selct`，`systems-check` 报 `systems.0.settings.tables.0.fields.2.type: invalid_shape`，退出码 1；写对的那份报 `ok`。
- 场景二（验收 11、12）假飞书先答 1254290、再答 HTTP 429 加 99991400、第三次成功：三次投递的结果是重试、重试、已投递；三个请求的地址（含 `client_token`）和请求体相同，令牌只换 1 次。
- 场景三（验收 19）真调飞书：
  - `search`：换令牌、查停机记录都是 HTTP 200，返回 6 行；文本、数字、单选、日期四种列翻对了，空格子是 `null`，不在设置清单里的选项「P3新选项」原样返回。`page_size` 放在地址里飞书认。
  - `from`：只有一个「从某天起」的条件（`conditions` 空数组加 `children`）飞书收，返回 3 行有开始时间的，开始时间为空的 3 行不返回。「实施」一节末条自定的那种写法就此在真飞书上测过。起始日期比所有数据早，没测边界那一天。
  - `limit`：表里 6 行，上限 7 和 6 都成功返回 6 行，上限 5 报错。行数正好等于页大小时飞书的 `has_more` 是否。
  - `order`：提工单得到待审批，此时没有请求发给飞书；发起人自己批被拒（`not_approver`）；主管批准后也没有请求；同一个请求再调，换令牌 1 次、新增 1 次，都是 HTTP 200，`writes[0]` 是 `delivered`，记录编号 `reczz28herMBoI0X`；第三次调是 `replayed`，没有新请求。
- 不对之处：`order` 第一次跑时走查脚本把计划日期写成了 `2026-12-10`，批准后执行报 `feishu_invalid_input`，没有请求发给飞书，表里没写入。连接器按 spec 只收 `YYYY-MM-DDTHH:mm:ss.sssZ`，是脚本错了；改了脚本重跑通过。顺带看到：脚本直接调核心，绕过了服务入口的输入检查，所以格式不对的请求先拿到了批准；入口对日期列只查长度 24，这一条记进 plan 的 Open。
- owner 的原话（agent 列出三个场景、逐个问对不对之后，对话里回的）：「三个场景都对」。场景一、二 owner 看的是 agent 贴出的命令和输出，没有要求当面重跑；场景三的四段是 owner 逐段说了跑、当场看的输出。
CI：草稿 PR yiongq/mortise#7（提交 9ae9719）四项检查全过，`pg` 在内。
owner 原话：「feishu-connector 改 implemented」。Status 改成 implemented。
