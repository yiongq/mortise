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
