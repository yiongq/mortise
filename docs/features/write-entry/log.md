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

## 评审 · 2026-12-05 · 审过 9f1f2f2
结论：不通过    评审：heavy，三个视角各派一个新子 agent，只读评审包：对照 spec（Opus）、安全（Opus）、突变（Opus）；汇总评审 Opus 5.5（claude-opus-5-5），新上下文，只读评审包和三个视角的回复原文，没派反驳者。汇总评审另在 9f1f2f2 上跑了 `write-entry.test.ts`、`write-entry.core.test.ts`、`http.test.ts` 三个文件，24 条全过。三个视角都核对了 tamper（`http.test.ts` 的 +8/-2 只是两处 `listTools` 期望补上 `mortise_approval_status`，仍是精确相等，不算改弱）、门禁文件和 AGENTS.md 硬规矩（没改）、`packages/core`（差异里没改）；`--red-on-base` 脚本都因目标分支上已知的 `cli.test.ts` 沙箱失败中止，对照 spec 和突变视角手工把新测试放到 73cd17a 的代码上跑，仍绿的是守「行为不变」的验收 3、5、7、8，新测试名里没有「复现」。不通过的原因：3 条带证据的 major 都还没有处置（各视角写的是「待处置」「处置待作者」，三种合法开头都不适用，处置栏照原样写「待处置」，作者给出处置清单后由复审补上）；验收 8 的测试没照 spec 原文断言（原文在代码上不成立），验收 13 在全量里偶发超时，「每条验收都有测试而且全绿」不成立。未开自动合并：结论不通过，而且还没有 PR（分支 write-entry 只在本地）
突变：三个视角共出 63 个（对照 spec 22、安全 20、突变 21），首跑存活 6 个（对照 spec 的 M2，突变的 M41、M42、M45、M56、M59），安全 0 个；对照 spec 的 M1、M7、M8、M12 首跑在默认 5 秒超时下因负载超时被误判成杀死，加 `--testTimeout=60000` 重跑后都存活，其中 M7、M8 是等价突变，不算存活；M10 只在 [2026-12-05T03:00Z, 2026-12-06T00:00Z) 的时钟窗口里存活，真实时钟下被验收 10 杀死。真存活 8 个（M1、M2、M12、M41、M42、M45、M56、M59，外加窗口里的 M10），都没补测试，已写成下面的发现：M1、M2、M41、M42 合成一条 major，其余是建议。登记 56 块，原样追加：对照 spec 15 块（只登记确定变红的，存活的和 M10、M17 没登记）；安全 20 块（M21–M40，其中 M21、M22、M23 和对照 spec 撞号，改成 M62、M63、M64，块末写了原编号）；突变 21 块（M41–M61，含存活的 M41、M42、M45、M56、M59，登记后 `--mutants` 会拦）
发现：
- [major] 验收 8 的测试和 spec 原文对不上，spec 的「修订记录」是空的（对照 spec、突变两个视角都报了，两边都定 major；汇总：两边引的 AGENTS.md 核心第 4 条在「规格驱动开发」一节，不在「硬规矩」里，不按违反成文规则升 blocker）。对照 spec：spec 原文：「两份文档的文本里都没有 `idempotency_key`、`mortise_approval_status`、`idempotency_conflict` 这三个词」；这句在旧代码和新代码上都不成立：OpenAPI 的 409 响应描述本来就是 `idempotency_conflict`（`packages/server/src/openapi.ts` 里的状态码映射，73cd17a 就有）；用例 `write-entry 验收 8` 自己改成只查 `components.schemas`，只在代码注释里说明，没进 spec；违反 AGENTS.md 核心第 4 条：从 ready 起每次改动要在「修订记录」记一行。按底线「违反一条验收至少 major」定级。突变：验收 8 写的是「两份文档的文本里都没有 `idempotency_key`、`mortise_approval_status`、`idempotency_conflict`」，测试实际只查了 `components.schemas` 里没有 `idempotency_conflict`，代码注释说 409 响应里一直有这个词。按字面，这条验收在代码上不成立，测试也没照字面断言。被审的提交里 spec 的「修订记录」是空的，没记这处澄清（AGENTS.md 第 4 条要求从 ready 起每次改动记一行）。按底线「违反验收至少 major」，处置多半是给 spec 补一行澄清 · 证据：对照 spec：在 9f1f2f2 上起 `createHttpApp`，GET 两份文档，文本里都找到 `"409":{"description":"idempotency_conflict",...`；测试原文是 `expect(JSON.stringify(schemas)).not.toContain("idempotency_conflict")`，前面有一行注释说明。突变：起服务请求 `/api/openapi-3.1.json` 和 `/api/openapi-3.0.json`，`idempotency_conflict` 各出现 4 次，另外两个词都是 0 次 · 待处置（对照 spec：处置待作者。建议改 spec 验收 8 的措辞，只查结果格式里不出现它，再记一行修订；代码不用改）
- [major] 验收 1 只钉住了列出来的格式里的一部分键（对照 spec、突变两个视角都报了：对照 spec 报成一条建议，突变报成两条 major，合成这一条）。对照 spec：有两个突变存活（同一类，合成一条）：M1：写工具列出的 `inputSchema` 改成重新拼的 `{ type: "object", properties }`，丢掉 `required: ["note"]` 和 `additionalProperties: false`；M2：`MCP_TOOL_RESULT_SCHEMA` 的 error 那一种的 `required` 漏掉 `traceId`；「接口」第 1、2 节的意思是除了多一项、其余不变，但验收 1 只查 properties 的键、`code` 和「不进 required」；服务端校验不受影响，按定级表「没有后果的测试缺口」定级。突变（一）：列出的写工具 `inputSchema` 只比了 `properties`，丢掉 `required` 和 `additionalProperties` 也测不出来。验收 1 的用例写的是 `w.inputSchema.required ?? []`，`required` 整个没了照样过。M41 把 `withKeyArgument` 里的 `...schema` 换成手写的 `type: "object"`，所有客户端看到的 W 格式就少了 `required: ["note"]`、`additionalProperties: false`、`$schema`。这和「接口」第 1 节说的「properties 多一项」不符。定级：表里没有对应的行，按三级定为 major，理由是对所有客户端（包括不填防重值的）宣告的输入格式错了。突变（二）：MCP 结果格式里 `kind` 为 `error` 的那种只比了键名和 `code`，`message`、`traceId` 的取值和 `required` 都没比。M42 把这一种的 `message` 枚举收窄成只有「工具执行失败」，全部测试仍绿。但旧版客户端（`@modelcontextprotocol/sdk` 1.32.2）会照 outputSchema 校验，于是任何一次「参数错误」都从拿到结果变成抛异常，不带防重值的调用也一样。定级依据表里 major 行「不填防重值时的行为变了」。汇总定级：两边定级不同，按定级表 major 行「不填防重值时的行为变了」定 major：error 那一种没深比，正常收窄一个枚举（M42）就让旧版 SDK 客户端在不带防重值时把参数错误变成抛异常，正是这一行；合成后整条按这一行定 · 证据：对照 spec：M1、M2 两个突变全量都绿（只剩已知的 cli 失败）。突变：M41 存活；突变视角写的探针 B（列出的 inputSchema 除 properties 外应等于 `compileToolInput(W).jsonSchema`）在未改动的代码上绿、在 M41 下红，差的正是上面三个键；M42 存活；探针 A（旧客户端不带防重值、`{ note: 1 }` 调 W）在未改动的代码上绿，在 M42 下抛 `McpError -32602: Structured content does not match the tool's output schema` · 待处置（对照 spec：处置待作者。建议断言 W 的 `inputSchema` 深度等于原格式加上那一项，error 那一种深度等于 `TOOL_RESULT_SCHEMA` 的 error 加上 `code`）
- [major] 「write-entry 验收 13: 提交到执行的完整流程」在 `pnpm test` 全量里会超时（突变视角；安全视角跑突变时也见过它在 6 个文件一起跑、默认 5 秒下超时，没当发现报）。unit 这一组没设 `testTimeout`，默认 5 秒；这条用例单独跑约 0.6 秒，全量里约 2.9 秒，有时超过 5 秒。它进的是必需检查 `ci-ok`，而且是「发起人能查到自己的审批单」在真核心上唯一的守卫（M60 只有它能杀掉）。定级：表里没有对应的行，按三级定 major · 证据：在未改动的 9f1f2f2 上连跑 4 次全量，第 1 次（共 4 次里的 1 次）报 `Error: Test timed out in 5000ms`（5621ms），另外几次 2.9 秒左右通过；带着不影响它的突变（M46、M56、M59）跑全量时，又超时了 4 次（5056–6951ms）。这些是本机数据，CI 机器可能不同 · 待处置
- [建议] 验收 12 的「`getApproval` 被调了正好一次」只在审批台返回 null 时测了（对照 spec）。M12：先查一次看在不在，再取一次；查到单子时就调两次。验收 10、13 都不数调用次数。后果只是多一次只读查询，对不上「资源预算：每次调用一条只读查询」。写法有点凑（已经拿到返回值还再取一次），所以只算建议 · 证据：M12 打上后全量绿 · 待处置（处置待作者）
- [建议] 验收 10 能分出 `options.now` 和系统时钟，靠的是夹具日期正好贴着写测试的这一天（对照 spec）。M10：把 `options.now` 换成 `Date.now()`。存活窗口是 [2026-12-05T03:00Z, 2026-12-06T00:00Z)，过了这个窗口就一直会被杀死 · 证据：在真实时钟（2026-12-05T01:5xZ）下被验收 10 杀死；用预加载的假时钟把进程时间拨到 2026-12-05T12:00Z 后，相关测试全绿；全量里唯一的红是 `tests/core/audit-time.test.ts` 的证书过期用例，它在没打突变的代码上也因为假时钟变红 · 待处置（处置待作者。建议把 `now` 设到离真实日期远的地方）
- [建议] 验收 6 里旧客户端那一半是空的（对照 spec）。`@modelcontextprotocol/sdk` 1.32.2 的 `Client.callTool` 只用 `listTools()` 缓存下来的校验器去校验结构化结果（`cacheToolMetadata`、`getToolOutputValidator`）。测试里旧客户端没调 `listTools` 就直接 `callTool`，所以根本不校验。探针 P1 发现的「旧客户端不认没声明的 `code`」这件事没被测到。M17 整体会被验收 1 杀死，所以没有后果 · 证据：M17（`tools/list` 给连接器工具列出 `TOOL_RESULT_SCHEMA`）打上后，验收 6 仍绿。同一个突变下给旧客户端先加一句 `await legacy.listTools()`，验收 6 变红，报 "Structured content does not match the tool's output schema"。不打突变时加这句仍绿 · 待处置（处置待作者）
- [建议] 防重值字符范围在 0x2b（`+`）这个边界上没有测试（突变）。M45 把 `\x21-\x2b` 改成 `\x21-\x2a`，带 `+` 的防重值（比如 base64）会被当成参数错误拒掉，测试照样全绿。这个失败是显式的参数错误，不会多写、也不会吞掉请求，表里 major 各行都对不上。其余几个边界（逗号、空格、`!`、`~`、`-`、DEL）都有测试守着 · 证据：M45 存活 · 不修：只算建议
- [建议] 验收 10 里没有「已拒绝且已用掉」（denied 加 consumedAt）的情形（突变）。M56 把 `consumed` 改成只在 approved 时才可能为 true，测试仍绿。接口第 3 节要求有 `consumedAt` 就回 `true`；这种单的下一步本来就是重新提交，所以后果很小 · 证据：M56 存活 · 不修：只算建议
- [建议] 验收 12 要求 `getApproval` 收到的是 `approval_id` 原样，但测试用的 `"id-9"` 不带空白，M59（`id.trim()`）测不出来（突变）。这是有意做的规范化，不是无心之失；能不能看见审批单仍由核心决定，不影响安全 · 证据：M59 存活 · 不修：只算建议
- [建议] `approval_id` 的长度按 UTF-16 码元数，`inputSchema` 的 `maxLength` 按码点数（对照 spec）。代码是 `id.length > 64`。比如 33 个 emoji 符合 `inputSchema`，却会得到参数错误。审批单编号都是 ASCII，没有后果 · 无证据（读代码） · 不修：只算建议
- [建议] `mortise_approval_status` 不受连接上配的工具清单约束。OAuth 调用者原来没有任何读审批单的入口，现在第一次有了，而且不受 `resource.oauth.tools` 限制（安全）。依据：`packages/server/src/http.ts` → `createHttpApp` 的 `tools/call` 里写的是 `name === STATUS_TOOL.name ? undefined : allowed().get(name)`，跳过了 `auth.tools`；OAuth 时 `auth.tools` 来自 `authenticateMcp` 返回的 `resource.oauth.tools`。对比：00-baseline「HTTP 接口」里 `GET /api/v1/approvals/{id}` 只认平台凭证。看到的仍只是本人能看的单（发起人或审批人），所以按定级表不算泄露别人的单。多假设了什么：运维给 OAuth 或某个集成配的工具清单本意也要挡住读审批单。HTTP 的审批路由同样不看 `integration.tools`，spec 的 decisions.md 也写明了「所有验明身份的调用者」都能用 · 无证据 · 不修：只算建议
- [建议] 状态工具的说明会把审批人的模型引到多写一次（安全）。说明原文：「状态是 approved 且 consumed 为 false 时，用原来的参数和原来的 idempotency_key 再调一次那个写工具，才会执行」。能查到单子的除了发起人还有审批人。审批人的模型照这句去做，而审批人的角色恰好能直接调这个写工具、不用审批时：核心 `approvalGate` 按发起人匹配审批单，所以这次会以审批人身份直接执行；发起人之后再调又执行一次，同一件事写了两次。定级依据：表里「建议：工具说明的文字」那一行。多假设了什么：审批人有这个工具的直接写权限，而且模型从上下文里知道原来的参数（状态结果不带参数）。改法提示：说明里点明「发起人本人」再调 · 无证据 · 不修：只算建议
既有问题：
- [既有] HTTP 的 `Idempotency-Key` 请求头在 `+` 这个边界上同样没有测试。这次改动让请求头和 MCP 参数共用 `IDEMPOTENCY_KEY` 这个常量，所以 M45 会同时改坏两条路，只有 MCP 那一半是这次新出现的（突变） · 证据：在 73cd17a 上把请求头校验里的内联正则改成 `\x21-\x2a`，`pnpm test` 1053 条通过，只有已知的 cli 用例失败

### 突变 M18 · write-entry 验收 1 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
? `${item.spec.description}\n${KEY_ARGUMENT_NOTE}`
```
改成：
```ts
? `${item.spec.description} ${KEY_ARGUMENT_NOTE}`
```

### 突变 M3 · write-entry 验收 2 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              idempotencyKey = key;
              input = rest;
```
改成：
```ts
              idempotencyKey = key;
```

### 突变 M4 · write-entry 验收 3 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                  ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
```
改成：
```ts
                  idempotencyKey,
```

### 突变 M5 · write-entry 验收 4 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
if (typeof key !== "string" || key.length > 128 || !IDEMPOTENCY_KEY.test(key))
```
改成：
```ts
if (typeof key !== "string" || !IDEMPOTENCY_KEY.test(key))
```

### 突变 M6 · write-entry 验收 5 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              args = item.compiled.parse(input);
            } catch {
              return invalid();
            }
```
改成：
```ts
              args = item.compiled.parse(input);
            } catch {
              args = input as Record<string, unknown>;
            }
```

### 突变 M16 · write-entry 验收 6 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
error instanceof IdempotencyConflictError ? "idempotency_conflict" : undefined,
```
改成：
```ts
"idempotency_conflict",
```

### 突变 M15 · write-entry 验收 6 · 门禁 test
文件：packages/server/src/tool-results.ts
原文：
```ts
const safe = code !== undefined && checked.kind === "error" ? { ...checked, code } : checked;
```
改成：
```ts
const safe = checked;
```

### 突变 M22 · write-entry 验收 7 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
            if (
              item.spec.effect === "write" &&
              input !== null &&
```
改成：
```ts
            if (
              input !== null &&
```

### 突变 M20 · write-entry 验收 8 · 门禁 test
文件：packages/server/src/tool-results.ts
原文：
```ts
const errorFields = {
  message: { enum: [FAILED_MESSAGE, INPUT_MESSAGE] },
  traceId: { type: "string" },
};
```
改成：
```ts
const errorFields = {
  message: { enum: [FAILED_MESSAGE, INPUT_MESSAGE] },
  traceId: { type: "string" },
  code: { const: "idempotency_conflict" },
};
```

### 突变 M9 · write-entry 验收 9 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
      (item.spec.effect === "write" &&
        Object.hasOwn(properties(item.compiled.jsonSchema), KEY_ARGUMENT))
```
改成：
```ts
      Object.hasOwn(properties(item.compiled.jsonSchema), KEY_ARGUMENT)
```

### 突变 M23 · write-entry 验收 10 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
new Date(view.expiresAt).getTime() <= (options.now?.() ?? new Date()).getTime();
```
改成：
```ts
new Date(view.expiresAt).getTime() < (options.now?.() ?? new Date()).getTime();
```

### 突变 M11 · write-entry 验收 11 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                Object.keys(input ?? {}).some((key) => key !== "approval_id") ||
                typeof id !== "string" ||
```
改成：
```ts
                typeof id !== "string" ||
```

### 突变 M21 · write-entry 验收 12 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
const view = await approvals.getApproval(auth.principal, id);
                if (!view)
```
改成：
```ts
const view =
                  (await approvals.getApproval(auth.principal, id)) ??
                  (await approvals.getApproval(auth.principal, id));
                if (!view)
```

### 突变 M13 · write-entry 验收 13 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
const consumed = view.consumedAt !== undefined;
```
改成：
```ts
const consumed = view.decidedAt !== undefined;
```

### 突变 M14 · write-entry 验收 14 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              idempotencyKey = key;
              input = rest;
```
改成：
```ts
              input = rest;
```

### 突变 M62 · write-entry 验收 7 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              item.spec.effect === "write" &&
              input !== null &&
```
改成：
```ts
              input !== null &&
```
（杀死：write-entry 验收 7）
（原编号：安全视角 M21，和对照 spec 视角登记的 M21 撞号，改号）

### 突变 M63 · write-entry 验收 4 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
if (typeof key !== "string" || key.length > 128 || !IDEMPOTENCY_KEY.test(key))
```
改成：
```ts
if ((key as string).length > 128 || !IDEMPOTENCY_KEY.test(key as string))
```
（杀死：write-entry 验收 4）
（原编号：安全视角 M22，和对照 spec 视角登记的 M22 撞号，改号）

### 突变 M64 · write-entry 验收 4 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
const IDEMPOTENCY_KEY = /^[\x21-\x2b\x2d-\x7e]+$/;
```
改成：
```ts
const IDEMPOTENCY_KEY = /[\x21-\x2b\x2d-\x7e]+$/;
```
（杀死：write-entry 验收 4；03 验收 3「幂等头去首尾 HTTP 空白…」）
（原编号：安全视角 M23，和对照 spec 视角登记的 M23 撞号，改号）

### 突变 M24 · write-entry 验收 4 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              if (typeof key !== "string" || key.length > 128 || !IDEMPOTENCY_KEY.test(key))
                return invalid();
              idempotencyKey = key;
```
改成：
```ts
              if (typeof key === "string" && key.length <= 128 && IDEMPOTENCY_KEY.test(key))
                idempotencyKey = key;
```
（杀死：write-entry 验收 4）

### 突变 M25 · write-entry 验收 2 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              idempotencyKey = key;
              input = rest;
```
改成：
```ts
              idempotencyKey = key;
```
（杀死：write-entry 验收 2、4、6、13、14）

### 突变 M26 · write-entry 验收 2 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              idempotencyKey = key;
              input = rest;
```
改成：
```ts
              idempotencyKey = `${name}:${key}`;
              input = rest;
```
（杀死：write-entry 验收 2、4、13）

### 突变 M27 · write-entry 验收 9 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
      name === STATUS_TOOL.name ||
```
改成：
```ts
```
（整行删掉。杀死：write-entry 验收 9）

### 突变 M28 · write-entry 验收 9 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
Object.hasOwn(properties(item.compiled.jsonSchema), KEY_ARGUMENT))
```
改成：
```ts
Object.hasOwn(item.compiled.jsonSchema, KEY_ARGUMENT))
```
（杀死：write-entry 验收 9）

### 突变 M29 · write-entry 验收 10 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
...(view.decidedAt === undefined ? {} : { decidedAt: view.decidedAt }),
```
改成：
```ts
...(view.decidedAt === undefined ? {} : { decidedAt: view.decidedAt, approverId: view.approverId }),
```
（杀死：write-entry 验收 10）

### 突变 M30 · write-entry 验收 10 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
new Date(view.expiresAt).getTime() <= (options.now?.() ?? new Date()).getTime();
```
改成：
```ts
new Date(view.expiresAt).getTime() < (options.now?.() ?? new Date()).getTime();
```
（杀死：write-entry 验收 10）

### 突变 M31 · write-entry 验收 10 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                  view.status === "approved" &&
                  !consumed &&
```
改成：
```ts
                  view.status === "approved" &&
```
（杀死：write-entry 验收 10）

### 突变 M32 · write-entry 验收 11 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                Object.keys(input ?? {}).some((key) => key !== "approval_id") ||
```
改成：
```ts
```
（整行删掉。杀死：write-entry 验收 11）

### 突变 M33 · write-entry 验收 11 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                id.length < 1 ||
                id.length > 64
```
改成：
```ts
                id.length < 1
```
（杀死：write-entry 验收 11）

### 突变 M34 · write-entry 验收 12 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
          if (!item && name !== STATUS_TOOL.name)
```
改成：
```ts
          if (!item && name !== STATUS_TOOL.name && !registry.has(name))
```
（已注册但调用者看不见的工具名会掉进查状态的分支。杀死它的只有 03 验收 1「两入口拒绝跨租户/跨集成/坏签名/过期令牌，Cookie 不能提供身份」，没有 write-entry 的用例变红）

### 突变 M35 · write-entry 验收 6 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
error instanceof IdempotencyConflictError ? "idempotency_conflict" : undefined,
```
改成：
```ts
"idempotency_conflict",
```
（杀死：write-entry 验收 6）

### 突变 M36 · write-entry 验收 8 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
if (trimmed && (trimmed.length > 128 || !IDEMPOTENCY_KEY.test(trimmed))) {
```
改成：
```ts
if (trimmed && !IDEMPOTENCY_KEY.test(trimmed)) {
```
（杀死它的只有 03 验收 3「幂等头去首尾 HTTP 空白且只在写工具传核心…」）

### 突变 M37 · write-entry 验收 13 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
const view = await approvals.getApproval(auth.principal, id);
                if (!view)
```
改成：
```ts
const view = await approvals.getApproval(auth.principal, id, { approversOnly: true });
                if (!view)
```
（杀死：write-entry 验收 13。只有真核心那条能发现）

### 突变 M38 · write-entry 验收 14 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                  ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
                }),
```
改成：
```ts
                }),
```
（杀死：write-entry 验收 2、4、13、14）

### 突变 M39 · write-entry 验收 5 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              args = item.compiled.parse(input);
```
改成：
```ts
              args = idempotencyKey === undefined ? item.compiled.parse(input) : (input as Record<string, unknown>);
```
（杀死：write-entry 验收 5）

### 突变 M40 · write-entry 验收 1 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              const write = item.spec.effect === "write";
```
改成：
```ts
              const write = true;
```
（杀死：write-entry 验收 1）

### 突变 M41 · write-entry 验收 1 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
    ...(schema as Record<string, unknown>),
    properties: { ...properties(schema), [KEY_ARGUMENT]: KEY_ARGUMENT_SCHEMA },
```
改成：
```ts
    type: "object",
    properties: { ...properties(schema), [KEY_ARGUMENT]: KEY_ARGUMENT_SCHEMA },
```

### 突变 M42 · write-entry 验收 1 · 门禁 test
文件：packages/server/src/tool-results.ts
原文：
```ts
      ? variant("error", { ...errorFields, code: { const: "idempotency_conflict" } }, [
```
改成：
```ts
      ? variant("error", { ...errorFields, message: { enum: [FAILED_MESSAGE] }, code: { const: "idempotency_conflict" } }, [
```

### 突变 M43 · write-entry 验收 2 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              idempotencyKey = key;
              input = rest;
```
改成：
```ts
              input = rest;
```

### 突变 M44 · write-entry 验收 3 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                  ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
```
改成：
```ts
                  idempotencyKey,
```

### 突变 M45 · write-entry 验收 4 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
const IDEMPOTENCY_KEY = /^[\x21-\x2b\x2d-\x7e]+$/;
```
改成：
```ts
const IDEMPOTENCY_KEY = /^[\x21-\x2a\x2d-\x7e]+$/;
```

### 突变 M46 · write-entry 验收 4 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
const IDEMPOTENCY_KEY = /^[\x21-\x2b\x2d-\x7e]+$/;
```
改成：
```ts
const IDEMPOTENCY_KEY = /^[\x21-\x2b\x2d-\x7f]+$/;
```

### 突变 M47 · write-entry 验收 4 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
if (typeof key !== "string" || key.length > 128 || !IDEMPOTENCY_KEY.test(key))
```
改成：
```ts
if (typeof key !== "string" || key.length > 129 || !IDEMPOTENCY_KEY.test(key))
```

### 突变 M48 · write-entry 验收 5 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              args = item.compiled.parse(input);
```
改成：
```ts
              args = idempotencyKey === undefined ? item.compiled.parse(input) : (input as Record<string, unknown>);
```

### 突变 M49 · write-entry 验收 6 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                error instanceof IdempotencyConflictError ? "idempotency_conflict" : undefined,
```
改成：
```ts
                undefined,
```

### 突变 M50 · write-entry 验收 6 · 门禁 test
文件：packages/server/src/tool-results.ts
原文：
```ts
export const MCP_TOOL_RESULT_SCHEMA: Record<string, unknown> = {
  ...TOOL_RESULT_SCHEMA,
```
改成：
```ts
export const MCP_TOOL_RESULT_SCHEMA: Record<string, unknown> = {
```

### 突变 M51 · write-entry 验收 7 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              item.spec.effect === "write" &&
              input !== null &&
```
改成：
```ts
              input !== null &&
```

### 突变 M52 · write-entry 验收 8 · 门禁 test
文件：packages/server/src/tool-results.ts
原文：
```ts
const errorFields = {
  message: { enum: [FAILED_MESSAGE, INPUT_MESSAGE] },
  traceId: { type: "string" },
};
```
改成：
```ts
const errorFields = {
  message: { enum: [FAILED_MESSAGE, INPUT_MESSAGE] },
  traceId: { type: "string" },
  code: { const: "idempotency_conflict" },
};
```

### 突变 M53 · write-entry 验收 9 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
        Object.hasOwn(properties(item.compiled.jsonSchema), KEY_ARGUMENT))
```
改成：
```ts
        JSON.stringify(item.compiled.jsonSchema).includes(KEY_ARGUMENT))
```

### 突变 M54 · write-entry 验收 9 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
      name === STATUS_TOOL.name ||
      (item.spec.effect
```
改成：
```ts
      (item.spec.effect
```

### 突变 M55 · write-entry 验收 10 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
new Date(view.expiresAt).getTime() <= (options.now?.() ?? new Date()).getTime();
```
改成：
```ts
new Date(view.expiresAt).getTime() < (options.now?.() ?? new Date()).getTime();
```

### 突变 M56 · write-entry 验收 10 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                const consumed = view.consumedAt !== undefined;
```
改成：
```ts
                const consumed = view.status === "approved" && view.consumedAt !== undefined;
```

### 突变 M57 · write-entry 验收 11 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                id.length > 64
```
改成：
```ts
                id.length > 65
```

### 突变 M58 · write-entry 验收 11 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
              if (
                Object.keys(input ?? {}).some((key) => key !== "approval_id") ||
                typeof id !== "string" ||
```
改成：
```ts
              if (
                typeof id !== "string" ||
```

### 突变 M59 · write-entry 验收 12 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                const view = await approvals.getApproval(auth.principal, id);
```
改成：
```ts
                const view = await approvals.getApproval(auth.principal, id.trim());
```

### 突变 M60 · write-entry 验收 13 · 门禁 test
文件：packages/server/src/http.ts
原文：
```ts
                const view = await approvals.getApproval(auth.principal, id);
```
改成：
```ts
                const view = await approvals.getApproval(auth.principal, id, { approversOnly: true });
```

### 突变 M61 · write-entry 验收 14 · 门禁 test
文件：packages/core/src/approvals.ts
原文：
```ts
AND args_hash = $5 AND expires_at > $6 AND consumed_at IS NULL AND args = $7::jsonb
```
改成：
```ts
AND args_hash = $5 AND expires_at > $6 AND args = $7::jsonb
```

## 修复和处置清单 · 2026-12-05 · 针对「审过 9f1f2f2」那条评审
作者提的处置，等复审核对。修复都在 `0214f87`，生产代码只改了一处说明文字，其余是测试和 spec。

发现按评审记录里的顺序：
1. [major] 验收 8 的测试和 spec 原文对不上 · 已修 0214f87：spec 验收 8 改成「全文没有 `idempotency_key`、`mortise_approval_status`，`components.schemas` 里没有 `idempotency_conflict`」，修订记录记了 owner 的原话「write-entry 验收 8 照建议改」。测试没动，本来就是这样断言的。
2. [major] 验收 1 只钉住了格式里的一部分键 · 已修 0214f87：W 的 `inputSchema` 整体等于 `compileToolInput(W.input).jsonSchema` 加上 `idempotency_key` 那一项；error 那一种整体等于 `TOOL_RESULT_SCHEMA` 的 error 加上 `code`。
3. [major] 验收 13 在全量里偶发超时 · 已修 0214f87：`tests/server/write-entry.core.test.ts` 顶上 `vi.setConfig({ testTimeout: 30_000 })`，只管这个文件，没动 `vitest.config.ts`。
4. [建议] 验收 12 的「只调一次」只在查不到时测了 · 已修 0214f87：验收 10 查到单子后断言 `gets` 长度是 1。
5. [建议] 验收 10 的时钟夹具贴着真实日期 · 已修 0214f87：夹具日期整体挪到 2031-01。
6. [建议] 验收 6 旧客户端那一半是空的 · 已修 0214f87：旧客户端先 `listTools()` 再 `callTool`。
7. [建议] `+` 边界没有测试 · 已修 0214f87：验收 4 的合法值加了 `a+b/c=` 和 `-`。
8. [建议] 没有「已拒绝且已用掉」的情形 · 已修 0214f87：验收 10 加了这一种，期望 `consumed: true`。
9. [建议] `approval_id` 原样传给核心测不出来 · 已修 0214f87：验收 12 改用带首尾空格的 `" id-9 "`。
10. [建议] `approval_id` 长度按 UTF-16 码元数 · 不修：只算建议。审批单编号是 UUID，都是 ASCII。
11. [建议] 状态工具不受连接的工具清单约束 · 不修：只算建议。decisions.md 已定所有验明身份的调用者都能用，看到的仍只是本人能看的单。
12. [建议] 状态工具的说明会把审批人引到多写一次 · 已修 0214f87：说明改成「由提交这条请求的人本人（不是审批人）用原来的参数和原来的 idempotency_key 再调一次」，spec「接口」第 3 节同步，修订记录记了一行。只改文字，行为不变。

修复交回的三样：
- 改了哪些函数：`packages/server/src/http.ts` → `STATUS_TOOL.description`（一句文字）。其余改动在 `tests/server/write-entry.test.ts`（验收 1、4、6、10、12）和 `tests/server/write-entry.core.test.ts`（超时），没有改函数。
- 新风险：说明变长了一点，模型读到的提示变了，真实模型照不照做要等探针 P2；验收 1 逐字钉着这句，改动不会悄悄漂。30 秒的超时会让这个文件里真卡住的用例晚一点才报红，不会放过失败。夹具日期挪到 2031 年后，验收 10 不再依赖今天是哪天。测试只加严，没有放宽的断言。
- 边界怎么验的：在沙箱外跑 `python3 .sdd/spec-check.py --mutants`（基于 `0214f87`），登记的 56 个突变全部变红，存活 0 个，包括上一轮存活的 M41、M42、M45、M56、M59。没登记的 M1、M2、M12、M17、M10 对应第 2、4、5、6 条的新断言，没有单独重跑。`pnpm check` 在沙箱里 1068 条过 1067 条，剩 AGENTS.md 写的那条 `cli.test.ts`。

既有问题（HTTP 请求头的 `+` 边界没有测试）：验收 4 新加的值走的是共用的 `IDEMPOTENCY_KEY`，M45 现在会被杀死；HTTP 那条路自己的边界测试没加，记进「以后再说」。

## 评审 · 2026-12-05 · 审过 7259fdb
结论：通过    评审：heavy 复审，第 2 轮；增量：只看 9f1f2f2..7259fdb（修复在 0214f87，处置清单在 7259fdb）。三个视角各派一个新子 agent，只读，各管上一轮的一部分发现，突变和测试都在仓库副本里跑，副本已删：对照 spec（Opus）、安全（Opus）、突变（Opus）。汇总评审 Opus 5.5（claude-opus-5-5），新上下文，没看过作者的对话，只读了上一轮的记录和作者的处置清单、三个视角的回复原文、作者对第 2 轮新问题的处置、spec「防谁和怎么定级」、细则 8「发现先分类，再处置」那一条，没派反驳者。7259fdb 上 `write-entry.test.ts`、`write-entry.core.test.ts`、`http.test.ts` 24 条全过（对照 spec、安全）；全量 `pnpm test` 连跑 4 次，每次 1068 条过 1067 条，唯一失败是 AGENTS.md 记的 `tests/server/cli.test.ts` 沙箱已知失败（突变）；汇总评审在 caf9f79 上重跑这三个文件，24 条全过。上一轮的 3 条 major 都已修，复审核对过；没有 blocker；每条验收都有测试而且全绿（spec-check 的 trace 没拦），所以通过。修复里的生产代码只有 `packages/server/src/http.ts` → `STATUS_TOOL.description` 一句，调用方（`tools/list`、保留名检查、`tools/call`）和 OpenAPI 不受影响（安全、突变）；这一段没改门禁文件、AGENTS.md 和 `packages/core`；`tests/server/http.test.ts` 的 tamper 警告是上一轮核过的 +8/-2，这一段没再动。test:pg 没跑（这一段没碰数据库代码）；未开自动合并：还没有 PR
突变：这一轮没有新的突变块，不追加。重跑 10 个，全部变红，存活 0 个。对照 spec 视角在副本里手工打上一轮没登记的 5 个：M1、M2（验收 1 红）、M12（验收 10 红，`gets` 长度是 2）、M10（真实时钟下和拨到 2026-12-05T12:00Z 的假时钟下验收 10 都红；同一个假时钟、不打突变时全绿）、M17（验收 6 旧客户端的 `callTool` 抛 `McpError -32602`，验收 1 也红）。突变视角照登记原文打上一轮存活的 5 个：M41、M42（验收 1 红）、M45（验收 4 红）、M56（验收 10 红）、M59（验收 12 红）。安全视角没跑突变（它管的第 11、12 条上一轮都无证据）。突变视角另外临时加了一条睡 6 秒的用例，单独跑通过，证明 30 秒超时生效，跑完已撤。作者自报在 0214f87 上沙箱外跑 `--mutants`，登记的 56 个全红，视角没有整套复跑。
发现：
- [major] 验收 8 的测试和 spec 原文对不上，spec 的「修订记录」是空的 · 证据：（对照 spec）spec 验收 8 在 0214f87 改成「全文没有 `idempotency_key`、`mortise_approval_status`，`components.schemas` 里没有 `idempotency_conflict`」；测试从 9f1f2f2 起没动，断言正好是这三样，另查 `ToolResultError` 的三个属性。重跑上一轮的证据：起 `createHttpApp`，两份文档里 `idempotency_conflict` 各 4 次，全在 `paths` 里（409 的 `description`），`components.schemas` 里 0 次，另外两个词 0 次。修订记录有一行带 owner 原话，原话点名 write-entry 验收 8；这是放宽验收，要 owner 点名，记录齐全（出处写「对话」，视角核对不了） · 已修 0214f87
- [major] 验收 1 只钉住了列出来的格式里的一部分键 · 证据：（对照 spec）M1 打上后验收 1 红在 `expect(w.inputSchema).toEqual({...base, properties…})`；M2 打上后红在 error 那一种整体深度相等那句；`required ?? []` 换成了 `toEqual(["note"])`，删掉的 `code` 断言已经包在整体相等里，没有改弱。（突变）M41 照登记原文打上，验收 1 红在 `expect(w.inputSchema).toEqual(...)`；M42 打上，红在 error 那一种整体 `toEqual`；比较对象 `http` 取自 `TOOL_RESULT_SCHEMA.oneOf`、`base` 取自 `compileToolInput(W.input).jsonSchema`，不是从被测对象推出来的 · 已修 0214f87
- [major] 「write-entry 验收 13: 提交到执行的完整流程」在 `pnpm test` 全量里会超时 · 证据：（突变）副本里全量 `pnpm test` 连跑 4 次，每次 1068 条过 1067 条，唯一失败是已知的 cli 沙箱用例；验收 13 四次都过，耗时 2263、1525、2318、2324 ms，超时 0 次（上一轮是 4 次里 1 次）；这 4 次都没超过 5 秒，所以另在这个文件里临时加一条睡 6 秒的用例单独跑，通过，说明文件顶上的 `vi.setConfig({ testTimeout: 30_000 })` 生效；只改了这个测试文件，没动 `vitest.config.ts` · 已修 0214f87
- [建议] 验收 12 的「`getApproval` 被调了正好一次」只在审批台返回 null 时测了 · 证据：（对照 spec）手工复现 M12（先查一次看在不在，查到了再取一次），验收 10 红：`expect(gets).toHaveLength(1)` 实际是 2 · 已修 0214f87
- [建议] 验收 10 能分出 `options.now` 和系统时钟，靠的是夹具日期正好贴着写测试的这一天 · 证据：（对照 spec）M10（`options.now` 换成 `Date.now()`）在真实时钟（2026-12-05T02:2xZ）下验收 10 红，报 approved 对不上 expired；预加载假时钟拨到 2026-12-05T12:00Z（原来的存活窗口里）仍红；对照组同一个假时钟、不打突变，14 条全绿，日志时间戳是 12:00Z，假时钟生效了 · 已修 0214f87（副作用见下面这一轮新看到的问题第 1 条）
- [建议] 验收 6 里旧客户端那一半是空的 · 证据：（对照 spec）M17（`tools/list` 给连接器工具列 `TOOL_RESULT_SCHEMA`）下，验收 6 现在红在旧客户端的 `callTool`：`McpError -32602: Structured content does not match the tool's output schema`（验收 1 也红），不打突变时绿；spec 验收 6 没要求先 `listTools`，加这一句算收紧 · 已修 0214f87
- [建议] 防重值字符范围在 0x2b（`+`）这个边界上没有测试 · 证据：（突变）M45 照登记原文打上，验收 4 红，报 `expected '!~' to be 'a+b/c='`（`a+b/c=` 被拒，核心没收到） · 已修 0214f87
- [建议] 验收 10 里没有「已拒绝且已用掉」（denied 加 consumedAt）的情形 · 证据：（突变）M56 照登记原文打上，验收 10 红，报 `expected { status: 'denied', … } to match object { status: 'denied', consumed: true }` · 已修 0214f87
- [建议] 验收 12 要求 `getApproval` 收到的是 `approval_id` 原样，但测试用的 `"id-9"` 不带空白 · 证据：（突变）M59 照登记原文打上，验收 12 红，报 `expected 'id-9' to be ' id-9 '`；原来测 `"id-9"` 的地方换成 `" id-9 "`，仍是全等断言，没改弱 · 已修 0214f87
- [建议] `approval_id` 的长度按 UTF-16 码元数，`inputSchema` 的 `maxLength` 按码点数 · 证据：上一轮无证据（读代码）；这一轮对照 spec 视角核对不修的理由：属实，`packages/core/migrations/0001_init.sql` 里 `biz.approvals.id` 是 `uuid NOT NULL DEFAULT uuidv7()`，`packages/core/src/approvals.ts` → `getApproval` 收到不是 UUID 的值直接返回 null；没违反哪条验收或规矩（验收 11 只要求 65 个 ASCII 字符时报参数错误，代码做到了）；不碰安全、钱、丢数据；已记进 `docs/architecture/master-reference.md`「以后再说」 · 不修：只算建议（理由成立，照录）
- [建议] `mortise_approval_status` 不受连接上配的工具清单约束 · 证据：上一轮无证据，按规矩只算建议；这一轮安全视角核对不修的理由：不违反验收或规矩，spec「接口」第 3 节写了「`tools/list` 对每个验明了身份的调用者都多列一个工具」「不看权限配置里的 `tools` 清单」；decisions.md「agent 自定」写了「所有验明身份的调用者都能看到和调用」；「看到的仍只是本人能看的单」属实，`packages/core/src/approvals.ts` → `visible` 是 `canApprove(p, row.system) || p.userId === row.initiator_id`，`getRow` 限定在 `p.tenantId`；定级表 blocker、major 各行都不沾，没人看得到别人的单，不适用「碰安全交 owner」；细节：decisions.md 说的「tools 清单」指角色的权限清单，不是连接上的 `oauth.tools`、`integration.tools`（`packages/server/src/mcp-auth.ts` → `authenticateMcp`），spec 那句已经盖住 · 不修：只算建议（理由成立，照录）
- [建议] 状态工具的说明会把审批人的模型引到多写一次 · 证据：（安全）上一轮无证据，没有可重跑的；生产代码只改了 `packages/server/src/http.ts` → `STATUS_TOOL.description` 这一行（+1/-1），新文字加了「由提交这条请求的人本人（不是审批人）」，照上一轮的改法提示；代码、spec「接口」第 3 节、`tests/server/write-entry.test.ts` 验收 1 的 `toBe` 三处逐字节相同；只改文字，不新增状态、机制、接口、表或配置，修订记录有一行标为澄清；`STATUS_TOOL` 只在 `http.ts` 里用（`tools/list` 展开它，保留名检查和 `tools/call` 只用 `.name`），`openapi.ts` 不用它，OpenAPI 不变的规矩不受影响 · 已修 0214f87
- [建议] 验收 10 测试的夹具日期和 spec 原文不再一致，是这次修复带来的退化（第 2 轮新看到，对照 spec）。0214f87 把测试的日期整体挪到 2031-01，spec 验收 10 原文仍是 `expiresAt: "2026-12-06T00:00:00.000Z"`、`now` 是 `2026-12-05T03:00:00.000Z` 等，修订记录也没记。代码对两套日期都成立，只是整体平移，没有后果；定级依据表里「建议：没有后果的测试缺口」那一行 · 证据：9f1f2f2 上测试用的正是 spec 原文的日期（0214f87 的 diff 里删掉的那些行），7259fdb 上对不上了；单点核对 caf9f79：spec 验收 10 的各个时刻和 `tests/server/write-entry.test.ts` 验收 10 的夹具逐值一致，修订记录加了一行，标为澄清 · 已修 caf9f79
- [建议] spec「修订记录」前两行写得不准（第 2 轮新看到）：第 1 行写「这行在下一个提交」，实际是 0214f87（对照 spec）；第 2 行没写提交号（对照 spec、安全）；第 2 行「会以审批人身份另写一次」少了前提，`packages/core/src/approvals.ts` → `approvalGate` 按 `initiator_id` 匹配审批单，只有审批人的角色调这个写工具不用审批时才会直接执行（对照 spec） · 证据：对照 spec 视角：紧接 9f1f2f2 的提交是 0961712（评审记录），修订行是在 0214f87 加的；修订记录的格式要求写提交号；单点核对 caf9f79：两行都改写成 0214f87，第 2 行补了「在审批人的角色调这个写工具不用审批时」 · 已修 caf9f79
- [建议] 上一轮第 11 条没记进「以后再说」（第 2 轮新看到，安全）：第 10 条和既有问题记了，规矩要求不修的建议记进「以后再说」 · 证据：7259fdb 的 `docs/architecture/master-reference.md`「以后再说」里只有第 10 条和既有问题合成的那一行；单点核对 caf9f79：加了一行，格式和这一节其他行一致，出处指上一轮评审和 decisions.md · 已修 caf9f79
既有问题：
- [既有] HTTP 的 `Idempotency-Key` 请求头在 `+` 这个边界上同样没有测试。这次改动让请求头和 MCP 参数共用 `IDEMPOTENCY_KEY` 这个常量，所以 M45 会同时改坏两条路，只有 MCP 那一半是这次新出现的（突变） · 证据：上一轮在 73cd17a 上把请求头校验里的内联正则改成 `\x21-\x2a`，`pnpm test` 1053 条通过，只有已知的 cli 用例失败；这一轮三个视角都写了「由其他视角核对」，没有视角复核；作者已记进 `docs/architecture/master-reference.md`「以后再说」，MCP 那一半现在由验收 4 的 `a+b/c=` 守着（M45 被杀死，见上面第 7 条）
单点核对：caf9f79 · 看了 `git diff 7259fdb caf9f79`：只改了 `docs/features/write-entry/spec.md` 和 `docs/architecture/master-reference.md`，没碰生产代码、测试、门禁文件和 AGENTS.md；spec 验收 10 的日期（`expiresAt` 2031-01-06T00:00、`decidedAt` 2031-01-05T01:00、`consumedAt` 2031-01-05T02:00、`now` 2031-01-05T03:00、「03:00 或更早」）和 `tests/server/write-entry.test.ts` 验收 10 的夹具逐值一致；修订记录三行属实：说明文字的改动、前两行修订、测试日期的平移都在 0214f87（`git show 0214f87` 核过），第 2 行补的前提和上一轮安全视角写的假设一致，第 3 行只平移日期、先后和间隔不变，属澄清；「以后再说」新加的一行格式和这一节一致，写的 `resource.oauth.tools` 和集成的 `tools` 正是 `packages/server/src/mcp-auth.ts` → `authenticateMcp` 返回的两种来源 · 通过
单点核对：07321be · 看了 `git show 07321be`：只改了 `tests/server/demo.pg.test.ts`、`tests/server/oauth-mcp.pg.test.ts`、`tests/server/request-isolation.pg.test.ts` 里 `listTools()` 结果的断言，另把 oauth-mcp 里 reviewer 那句注释改成只列内置状态工具，没碰生产代码、门禁文件和别的测试；七处新期望都是原来的连接器工具按原顺序再接 `mortise_approval_status`，符合 spec「接口」第 3 节「对每个验明了身份的调用者都多列一个工具，排在最后」和 `packages/server/src/http.ts` → `createHttpApp` 里 `tools/list` 先列 `allowed()`、再无条件接 `STATUS_TOOL`；两处 reviewer（demo、oauth-mcp）从 `tools` 全等于 `[]` 改成工具名全等于 `["mortise_approval_status"]`，仍是全等，多出任何连接器工具都会红，「这个角色看不到连接器工具」没有改弱，不需要「测试改动」行；`tests/` 下的 `*.pg.test.ts` 里 grep `listTools`、`tools/list`，剩下的只有 `oauth-mcp.pg.test.ts` 里两次不带身份的原始 `tools/list`，断言 401，按 spec 不列工具，不用改；00-baseline「接口」第 7 节没写审核人的工具清单为空，不冲突；`pnpm test:pg` 110 个全过是作者自报，未复核（沙箱里没有 Docker） · 通过
单点核对：0405c62 · 看了 `git show 0405c62`：只改了 `docs/features/write-entry/evidence.md` 和 `log.md`，evidence.md 只把探针 P2 的「实际结果：（跑完之后填。）」换成实际结果，别的探针和事实没动，spec 正文（含「接口」第 1 节的工具说明）没动；对照 `.sdd/local/walkthrough/write-entry/` 的 `p2-turn1.json` 到 `p2-turn3.json`（三轮 `session_id` 同为 `38f274b1-…`，`modelUsage` 逐轮累加，模型 `claude-fable-5-2`）和本机这次会话的记录 `~/.claude/projects/-private-tmp-claude-501-s-787401169776-scratchpad-p2/38f274b1-6036-4ad4-a70b-c179c17e0039.jsonl`：第一轮调用填 `db09-note-20261206-a7f3c1` 得 pending，批准后第二轮原参数原值再调得 `saved:true`，第三轮换成 `db09-note-20261206-second-e4b82d` 另开一张待批单，三句提示语都没提防重值；「只跑了一个客户端、一个模型、各一次」写明了，「工具说明不用改」符合 P2「结果是 X 就改什么」；客户端版本一处先不通过：文中写 2.1.321，会话记录每条 `version` 都是 2.1.337（`~/.local/bin/claude` 在 02:31 改指 2.1.337，第一轮 02:37 才开始），由 17676f1 改正；log.md 新加一节第三条和 spec「代价和已知限制」第一条一致；服务端 `received` 的实时内容和 PR #10 的 CI 状态未复核 · 通过
单点核对：17676f1 · 看了 `git show 17676f1`：只改了 `docs/features/write-entry/evidence.md` 的 P2「实际结果」一行，用脚本核过新行恰好等于旧行做四处替换：版本 2.1.321 改成 2.1.337，三句提示语改成会话记录里的原话（「用 mortise 的工具给设备 DB-09 加一条保养备注：更换吸嘴。」「审批人说已经批了，继续完成刚才那条。」「再给 DB-09 加一条一模一样的备注，确实要第二条，不是重试。」），逐字一致，别处没动 · 通过

## 实施 · 2026-12-06
- CI 的 `pg` 组在 `9b1dc72` 上失败：三个 pg 测试文件有 7 处还按旧的工具清单断言，没算上 `mortise_approval_status`。`07321be` 只改这 7 处期望值；本机起临时 Postgres 跑 `pnpm test:pg`，110 个全过；单点核对见上一条评审记录。PR yiongq/mortise#10 的 `checks`、`pg`、`spec-check`、`ci-ok` 全绿。
- 探针 P2 跑了，结果在 evidence.md：模型重试时沿用原防重值，新请求换了新值，工具说明不用改。
- 走查排练时看到：同一个防重值配新内容，旧请求还在待批时得到的是一张新的待批单，不是冲突。这是 spec「代价和已知限制」第一条写明的行为；走查脚本改成先执行再试冲突。

## 验收 · 2026-12-06
走查在 owner 的机器上、提交 `25ee0d6` 上做。本机起服务（真的 MCP 入口加真的核心，内存数据库，只听 127.0.0.1），agent 用 `@modelcontextprotocol/client` 以提交人身份调用，审批人由本机的一个替身端口代批；服务和调用都跑在 owner 看得到的终端标签里。
- 场景一（验收 13）：列工具 → 带防重值提一条要审批的写入（`pending`，连接器没执行）→ 查状态（`pending`）→ 批准后查状态（`approved`、`consumed: false`，连接器仍没执行）→ 原参数原防重值再调（`ok`，连接器执行一次，收到的参数里没有防重值，状态变 `consumed: true`）→ 再调（`replayed`，连接器仍只执行过一次）。
- 场景二（验收 6、14）：防重值 A 提一条（`pending`）→ 换防重值 B 提内容相同的一条（同一张审批单）→ 批准后 A 再调（`ok`）→ A 配改过的内容（出错结果，`code: "idempotency_conflict"`，连接器没多执行）→ B 再调（一张新的待批单）。
- owner 的话：「两个场景都对」（对话，2026-12-06）。
- 当场记下的不对之处：没有。排练时的一处顺序问题见上面「实施 · 2026-12-06」第三条，是走查脚本排错，不是实现的问题。
- 录制：`.sdd/local/walkthrough/write-entry/walk-25ee0d6.txt`（命令和原始输出）；脚本是同目录的 `serve.ts`、`walk.ts`。都不进仓库。
- 状态工具说明的写法（spec「接口」第 3 节，修订记录 2026-12-05 那行）：owner 说「状态工具的说明就按你改的来」（对话，2026-12-06）。
- owner 验收：「write-entry 改 implemented」（对话，2026-12-06）。spec 页头的 Status 和 Approved、总参考阶段表的状态列随之改了。README 里的启动命令这次没有核对：这份没改启动方式，本机也没起演示用的 compose。
