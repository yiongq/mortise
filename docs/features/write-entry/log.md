# write-entry · log

## 挑刺评审 · 2026-12-05 · 审过 aba7e46
结论：不通过    评审：新上下文的 Opus 子 agent，只读，从六个角度审（和现有代码对不对得上、安全、同时发生和状态切换、测试视角、范围、写法）。没找到能绕过审批、权限、行规则的路；查状态不泄露别人审批单的内容和存在与否；验收 13、14 写的每一步，现有核心都给出同样的结果。4 条 major 都是 spec 自己说的话和现有代码或它自己的定级表对不上，修进了 7565bba。评审写的小程序在 `research/r1-review-sequences.ts`，用内存数据库建真的核心，把防重值、审批单、重放的各种先后顺序走了一遍，跑法：`node --import tsx docs/features/write-entry/research/r1-review-sequences.ts`，现在输出「全部符合」。探针脚本 `research/p1-error-code.ts` 评审也核过：只监听 127.0.0.1 的随机端口，不读环境变量和密钥，不写文件。
突变：无（审 spec）
发现：
- [major] 给 `TOOL_RESULT_SCHEMA` 的出错结果加 `code` 会连带改动两份 OpenAPI 文档，和「HTTP 接口和文档不变」自相矛盾 · 证据：`packages/server/src/openapi.ts` → `resultSchemas` 照 `TOOL_RESULT_SCHEMA.oneOf` 生成 `ToolResultError`；小程序「入口层」一段加上 `code` 后两份文档都变了 · 已修 7565bba：另加一份只给 MCP 用的结果格式，原来那份不动
- [major] 验收 8 和规矩里写的 `/api/v1/openapi.json` 不存在，照字面测会对着 404 的正文通过；改对路径也守不住上一条 · 证据：`createHttpApp` 只注册了 `/api/openapi-3.1.json` 和 `/api/openapi-3.0.json` · 已修 7565bba：改成两个真实路径，断言返回 200、三个新词都不出现、`ToolResultError` 的属性正好三个
- [major] 「重试不会重复执行」没写期限，过了 24 小时用同一个防重值重试会再执行一次 · 证据：小程序 S-ttl，正好 24 小时时重试 `execute` 变成 2 次；`governance.ts` → `lookupWrite`、`idempotency.ts` → `claimKey` 按 `idempotencyTtlMs` 过期 · 已修 7565bba：一页、「怎么算做完」、工具说明那句话、定级表都写明 24 小时
- [major] spec 说带不带防重值审计记录都一样，其实审计里有防重值的哈希；照字面套定级表，正确的实现也会撞上 blocker。验收 13 最后一步断言的「审计里的参数没有这个键」永远成立，是测空的 · 证据：`packages/core/src/call-audit.ts` → `callAuditEvent` 写 `idempotency_key_hash`，审计事件里没有 `args` 字段；小程序 S13 · 已修 7565bba：写明 `args_hash` 不变、`idempotency_key_hash` 是所填值的哈希、原文不进审计；blocker 行改成指原文；验收 13 改成比 `args_hash` 和查原文
- [建议] 批准了、没用掉、但已过有效期的审批单，查状态回答 approved，照说明再调却得到新的待批单；同一个防重值在待批期间配了两份内容、两张单都批准后，后一条再调得到防重冲突 · 证据：`approvals.ts` → `view` 只把过期的 pending 算成 expired；小程序 S-expire、S-pend · 已修 7565bba：前一种改成回答 expired（服务入口多一个可选的时钟参数，记在 decisions.md 的自定里）；后一种在工具说明里写明遇到防重冲突换新值重新提交。定级表加了一行 major「查状态说能执行、照说明再调却执行不了」
- [建议] 一页说「把旧值用在新请求上会被拒绝」，待批期间不成立：要到执行时才占防重记录 · 证据：小程序 S13、S-pend · 已修 7565bba：一页写明待批期间会另开一张待批单
- [建议] spec 说 `arguments` 不是对象时返回「参数错误」结果，实际是 MCP 库先回协议错误 · 证据：`tests/server/http-tools.test.ts`「03 验收 2」 · 已修 7565bba：写明照旧是协议错误，这份不改
- [建议] 把 `ApprovalDesk` 列为实现位置，和「不改核心」的规矩冲突 · 证据：现有的 `getApproval` 已经够用，小程序 S13 核过五种调用者 · 已修 7565bba：从实现位置里去掉，写明只调用不修改；规矩收紧成不改 `packages/core` 下的任何文件
- [建议] 把 `compileToolInput` 列为实现位置，但它的产出就是 OpenAPI 的请求体，OpenAPI 那边不认 `pattern` · 证据：`openapi.ts` → `operation`、`cloneSchema` 的白名单 · 已修 7565bba：写明 MCP 的输入格式只在 `tools/list` 里拼，`compileToolInput` 不动
- [建议] 验收 13 只比查状态前后四张表的行数，规矩写的是行数和内容都不变 · 证据：规矩第 3 条对比验收 13 第 3 步 · 已修 7565bba：改成逐行比内容

评审没能验证的：
- 真的 Postgres 下两个请求同时抢一张审批单没实测（内存数据库只有一个连接），按代码推断结论相同。留给实现后的 `pnpm test:pg`。
- `/mcp` 入口这一层还没实现，验收 1 到 12 只核对了代码和现有测试。
- evidence.md 的 E2（模型只能填参数）仍是未对抗核查；D1 选错难退，这份 spec 开工前要重核。
- 探针 P2 没跑。

## 可测性试译 · 2026-12-05 · 审过 7565bba
试译：新上下文的 Sonnet 子 agent，只读了 spec.md 一份文件，把 14 条验收和 8 条规矩翻成测试骨架，交回 21 条「要靠猜」的地方。逐条处置如下，改动都在 spec 的「接口」「一直要成立的规矩」「验收标准」三节。
- 验收 1 到 12 · 怎么造验明身份的请求、假核心假连接器怎么写、W 和 R 叫什么、列工具会不会按权限过滤 · 改了一半：W、R 起名 `w`、`r`，写明调用者对两个都有权限；夹具照 `tests/server/http.test.ts` 现有的写法，不重抄
- 验收 1 · R「与之前相同」没有原值 · 改了：`description` 是 `"查一下"`，`inputSchema` 深度等于 `compileToolInput` 算出的那份
- 验收 1 · `MCP_TOOL_RESULT_SCHEMA` 的结构没写 · 改了：写明是 `oneOf` 五种、`code` 用 `const`、测试 import 导出的常量来比
- 验收 4、6、11 和出错结果的规矩 · `traceId` 期望什么 · 改了：只断言非空字符串；假核心被调了的还要等于它收到的那个
- 验收 6 · 文本要不要逐字相同 · 改了：全等于 `JSON.stringify(structuredContent)`
- 验收 6 · 冲突的错从哪来、怎么认 · 改了：从 `@mortise/core` 导入，`new` 不带参数，靠 `instanceof` 认
- 验收 6 · 两个客户端库的版本和调法 · 改了：仓库已有的依赖，版本见 evidence.md E4，都用 `callTool`，断言 `isError` 和 `structuredContent`
- 验收 8 · HTTP 调用的路径和鉴权、`invalid_request` 在哪个字段 · 改了一半：写明在响应体的 `code`；路径和鉴权照现有夹具
- 验收 8 · `ToolResultError` 两份文档是不是都在同一个路径 · 改了：写明两份都在 `components.schemas` 下
- 验收 8 和 HTTP 不变的规矩 · 「和之前相同」没有原值 · 改了：写明测试就是验收 8 的几条断言，不做快照，现有的 HTTP 和 OpenAPI 测试一条不改
- 验收 9 · 报错是全等还是包含、同步还是异步、键看哪一层 · 改了：`message` 全等，同步抛，只看顶层属性
- 验收 10 · 假审批单省略的字段、时间的类型、「没有」指什么 · 改了：列出其余必填字段，时间都是 ISO 字符串，「没有」指键不存在
- 验收 12 · 假审批台别的方法、身份的期望值 · 改了：`listPending`、`decide` 也要没被调；身份深度等于同一调用者调 W 时假核心收到的
- 验收 13 · 真核心怎么搭、怎么批准、有效期多久 · 改了：照 `tests/connectors/feishu.core.test.ts`，批准直接调核心的 `decide`，有效期 1 小时
- 验收 13、14 · 结果的形状、`approvalId` 在哪 · 改了：都看 `structuredContent`，`pending` 这些词指 `kind`，`approvalId` 在顶层
- 验收 13 和查状态不改东西的规矩 · 四张表的名字、谁连查 5 次、快照取在哪 · 改了：写出四个表名，快照取在第一次 `pending` 之后，`requester` 连查 5 次后比较
- 验收 13 · 不带防重值的那次调用放在哪、哪几条审计、哈希怎么编码 · 改了：放在整串最后；按 `idempotency_key_hash` 挑，至少 4 条，`args_hash` 正好两种取值；十六进制小写
- 验收 13、14 · 共用一个核心还是各起一个 · 改了：各起新的；14 的角色是 13 的再加一个 `free`
- 请求摘要相同的规矩 · 摘要在哪看 · 改了：写明由验收 13 的 `args_hash` 比对和验收 14 的共用待批单守着，不另写测试
- 看不见和不存在回答相同的规矩 · 「逐字节」比什么 · 改了：`structuredContent` 深度相等，`content[0].text` 是同一串字符
- 出错结果的规矩 · 哪两句话、管到哪些出错路径 · 改了：点名两句话，只管这份 spec 写到的几处（验收 4、5、6、7、11）

## 评审 · 2026-12-05 · 审过 7565bba
结论：通过    评审：这份目前只有文档和 `research/` 下两个不进产品的小程序，没有生产代码。新上下文的 Sonnet 子 agent，只读。两个小程序都只在本机回环地址和内存数据库里跑：没有发往外面的请求，不读环境变量和密钥，不写文件；`packages`、`tests`、`scripts` 和各配置文件里没有引用，文件名也不会被测试收进去；没有抄进来的第三方代码，没有写死的密钥。各跑一次都正常退出。`r1-review-sequences.ts` 的「全部符合」是算出来的：评审把两条期望改坏，输出变成「不符 2 处」。未开自动合并：还没有 PR
突变：无（没有生产代码）
发现：
- [建议] `r1-review-sequences.ts` 有不符时退出码仍是 0 · 证据：文件里没有设置退出码，评审改坏两条期望后退出码还是 0 · 不修：它是给人看的评审证据，不进脚本和 CI，看的是最后一行；要接进自动检查时再补
- [建议] `pnpm lint` 会扫到这两个文件，类型检查和格式检查不会 · 证据：`package.json` 的 `lint` 扫整个仓库，`tsconfig.json` 的 include 和 `format:check` 的路径清单里没有 `docs` · 不修：作者跑了 `pnpm lint`，通过；`research/` 不进类型检查和格式检查是这个仓库现有的做法（feishu-connector 的 `research/` 也一样）
单点核对：0582508 · 看了 `git diff 7565bba 0582508`：只改了 `docs/features/write-entry/spec.md` 和 `log.md`，两个小程序没动，没碰生产代码和测试 · 通过
单点核对：5479ff7 · 看了 `git diff 0582508 5479ff7`：只改了这份的 spec.md（开放问题一句）、evidence.md（探针 P2 一句）、plan.md、log.md 和重新生成的 `docs/README.md`，把 P2 挪到实现第一步之后；两个小程序没动，没碰生产代码和测试 · 通过

## 批准 · 2026-12-05
owner 原话：「write-entry 改 ready」（对话）。批之前 agent 在对话里列了要读的两处：spec「给你看的一页」和 decisions.md 的「agent 自定」9 项；owner 没有推翻哪一项。Status 改成 ready。


## 实施 · 2026-12-05
- 步骤 3 到 7：先写测试。验收 1、2、4、6、9、10、11、12 和 13、14 在没有实现时是红的；验收 3、5、7 一开始就绿（不带防重值的行为没变，多余的键本来就被拒绝），验收 8 守的是「不变」，也一开始就绿。
- 实现只动了 `packages/server/src/http.ts` 和 `packages/server/src/tool-results.ts`。HTTP 入口里校验 `Idempotency-Key` 的正则提成了常量 `IDEMPOTENCY_KEY`，和 MCP 共用，行为没变。
- 发现 spec 的一处错：验收 8 说 OpenAPI 文档的文本里没有 `idempotency_conflict`，其实 HTTP 的 409 响应一直有。没改 spec，记在 plan 的 Open 第 1 条等 owner。
- 测试改动：`tests/server/http.test.ts` · 「02 验收 5、7: 固定新协议完成发现与调用，和旧协议规范化结果一致」「02 验收 5: 旧 TS 客户端经同一入口握手、列工具和调用」 · 工具列表多了内置工具 `mortise_approval_status`，期望的名字清单从一个改成两个，别的断言没动。
- 开工前重核了 evidence.md 的 E2，结论不变，Cursor 仍未核实，写在 E2「核查」下。
- 步骤 8：`docs/architecture/overview.md`、`docs/architecture/master-reference.md`「以后再说」、`docs/README.md` 已更新。
- 检查：`pnpm check` 在沙箱里 1068 条过 1067 条，没过的是 AGENTS.md 记的 `tests/server/cli.test.ts` 那条沙箱已知失败。`pnpm test:pg` 没跑（要本机数据库）。

