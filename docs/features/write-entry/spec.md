# write-entry

Status: implemented
Tier: heavy — 碰审批和防重（权限相关的机制），并且改了已有客户端在用的 MCP 接口
Phase: 1
Changes: 00-baseline（§接口）
Approved: ready · 2026-12-05 · 「write-entry 改 ready」 · 对话
Approved: implemented · 2026-12-06 · 「write-entry 改 implemented」 · 对话

## 给你看的一页
做什么：补上技能经 MCP 做写操作时缺的三处。不加通用的「提交写入」工具，每张表各自的写工具照旧。
你会看到：
- 工具列表里，每个写工具的输入多了一个可以不填的 `idempotency_key`（防重值）。同一次请求 24 小时内重试时填同一个值，不会重复执行；确实要再提一条内容相同的，换一个值就行。
- 工具列表里多了一个只读工具 `mortise_approval_status`：给审批单编号，回答这单是待批、已批准、已拒绝还是已过期，以及批准后是不是已经用掉了；批准了但过了有效期还没用的，也回答已过期。查它不会触发执行。
- 同一个防重值配了不同的内容时，结果里带 `code: "idempotency_conflict"`，技能能分出这是「编号用重了」，不是普通故障。
- 不填防重值的客户端，行为和现在完全一样。HTTP 接口和它的两份 OpenAPI 文档不变。
不做：
- 不加通用的「提交写入」工具；不改审批的规则；批准以后不自动执行，仍要发起人再调一次。
- 不提供「按防重值查投递状态」：用同一个防重值再调一次，返回的就是上次的结果和最新的投递状态，这是现有行为。
- 不给工具加 MCP 的只读、幂等标注（有的客户端会据此自动重放调用），记进「以后再说」。
- 读操作失败时透出具体原因，是另一件事，不在这份里。
代价和已知限制：
- 防重值由模型填。模型重试时换了值，就会多写一次。模型把旧值用在新请求上：旧请求已经执行过的，新请求被拒绝；旧请求还在待批的，新请求会另开一张待批单，等其中一条执行以后另一条才被拒绝。两种情形都不会写错数据。工具说明里会写明用法，但管不住模型。
- 防重值只管 24 小时（和现在核心记防重记录的期限一样）：过了 24 小时用同一个值重试，会再执行一次。
- 不填防重值时仍是现在的行为：同一个人 24 小时内两次内容完全相同的写入，第二次直接返回第一次的结果。
- 一次填了防重值、一次没填，算两次不同的请求，会各执行一次。
- 审批单认的是「谁、哪个工具、什么内容」，不认防重值：两条内容相同的请求共用一张待批单，批准后先来的那条用掉它，另一条要重新批。
- 不防拿到别人身份凭证的人：他本来就能以那个人的身份调用。不防配置作者和连接器作者写错。
- 审批单编号是按时间排的，猜得出大概范围；所以查状态时看不了的单子和不存在的单子回答完全一样。
要你定的：3 张卡都定了，都按推荐（其中 D1 选错难退：防重值放进写工具的参数，叫 `idempotency_key`）；agent 自定了 9 项，见 decisions.md，批 ready 时一并看。
怎么算做完：
1. 工具列表里写工具多了可选的防重值，读工具没变，多了查审批状态的工具（验收 1）
2. 带同一个防重值 24 小时内重试，只执行一次；换一个防重值，内容相同也会再执行一次（验收 2、13、14）
3. 不带防重值时和现在一样；防重值格式不对、读工具带了防重值，都按参数错误拒绝（验收 3、4、5、7）
4. 同一个防重值配不同内容，结果里能认出是防重冲突（验收 6）
5. HTTP 接口和它的两份文档没有变化（验收 8）
6. 连接器的工具占了保留的名字时，服务起不来并说出是哪个工具（验收 9）
7. 发起人和审批人能查到审批单的状态；别人的、别的租户的、不存在的，回答都一样（验收 10、11）
8. 查状态不改变任何东西（验收 12）
9. 和真的核心一起走完整流程：提交、待批、查状态、批准、再调执行、再调返回上次结果（验收 13）
10. 两条内容相同、防重值不同的请求共用一张待批单，批准只够执行一条（验收 14）

## 外部依据
见 evidence.md。用到的四条：
- MCP 规范没有防重机制，相关提案没被采纳（E1）。
- 模型驱动的客户端里，模型只能填工具的 `arguments`；请求头只能按连接配置，不能按调用配置（E2）。
- 业务失败用 `isError: true` 的结果表达；声明了 `outputSchema` 时结构化结果要符合它（E3）。
- 本仓库用的是 `@modelcontextprotocol/server` 2.4.0（E4）。

## 接口
改的是 00-baseline「接口」第 7 节「MCP 端点」：写调用可以带防重值，多一个内置工具，防重冲突的结果能认出来。只写新增和改动的部分。没写到的（HTTP 路由、两份 OpenAPI 文档、`packages/core` 的全部代码、数据库表）都不变。

### 1. 写工具的防重值
实现位置：`packages/server/src/http.ts` → `createHttpApp`

MCP 的 `tools/list` 里，`effect` 是 `write` 的工具：

```text
inputSchema.properties 多一项（不进 required）：
  "idempotency_key": { "type": "string", "minLength": 1, "maxLength": 128, "pattern": "^[\\x21-\\x2b\\x2d-\\x7e]+$" }
description 在连接器给的说明后面接一个换行和这句固定的话：
  "idempotency_key（可选）：防重值，24 小时内有效。同一次请求重试时填同一个值；要再提交一条新的请求时换一个新值，比如新的 UUID。"
```

这份输入格式只在 `tools/list` 里拼出来。`compileToolInput` 和它产出的结果不动，HTTP 的请求体格式和 OpenAPI 文档用的还是原来那份。

字符范围和 HTTP 的 `Idempotency-Key` 请求头一样：可见的 ASCII 字符，不含逗号和空格，1 到 128 个。

MCP 的 `tools/call` 调写工具时：
1. `idempotency_key` 在但不合上面的格式：结果是 `{ kind: "error", message: "参数错误", traceId }`，不调核心。`arguments` 不是对象时照旧由 MCP 库回协议错误，这份不改。
2. 把 `idempotency_key` 从 `arguments` 里拿掉，剩下的照现在的办法校验。
3. 调核心：`governance.invoke(connector, principal, { tool, args, traceId, idempotencyKey })`。没给 `idempotency_key` 时不传 `idempotencyKey`，核心照旧自己派生。

`args` 里从不出现 `idempotency_key`，所以审批单、请求摘要、审计记录里的参数摘要（`args_hash`）、连接器收到的 `args` 都和不带它时一样。审计记录里的 `idempotency_key_hash` 是所填防重值的哈希，不带时是核心派生的键的哈希；HTTP 带 `Idempotency-Key` 时现在就是这样。防重值的原文不进审计。读工具的 `inputSchema` 和校验不变，带了 `idempotency_key` 按多余的键拒绝。

### 2. 防重冲突的结果
实现位置：`packages/server/src/tool-results.ts` → `toMcpToolResult`

核心抛 `IdempotencyConflictError` 时，MCP 的结果是：

```text
isError: true
structuredContent: { "kind": "error", "message": "工具执行失败", "traceId": "<trace>", "code": "idempotency_conflict" }
content: [{ "type": "text", "text": <structuredContent 的 JSON 文本> }]
```

`TOOL_RESULT_SCHEMA` 不动，因为 OpenAPI 文档是照它生成的。`tool-results.ts` 另导出一份只给 MCP 用的 `MCP_TOOL_RESULT_SCHEMA`：和 `TOOL_RESULT_SCHEMA` 一样是 `oneOf` 五种结果，只是 `kind` 为 `error` 的那一种多一个不进 `required` 的属性 `code: { "const": "idempotency_conflict" }`。认这个错靠 `instanceof IdempotencyConflictError`（从 `@mortise/core` 导入，和 HTTP 入口现在的写法一样）。`tools/list` 里每个工具的 `outputSchema` 都改用它。别的出错结果不带 `code`。

### 3. 查审批状态的内置工具
实现位置：`packages/server/src/http.ts` → `createHttpApp`、`HttpServiceOptions`

`tools/list` 对每个验明了身份的调用者都多列一个工具，排在最后：

```text
name: "mortise_approval_status"
description: "查一张审批单的状态。只读，不会执行任何写入。写工具返回 pending 时给的 approvalId 填在这里。状态是 approved 且 consumed 为 false 时，由提交这条请求的人本人（不是审批人）用原来的参数和原来的 idempotency_key 再调一次那个写工具，才会执行；再调时如果得到 idempotency_conflict，换一个新的 idempotency_key 重新提交。状态是 expired 或 denied 时，要重新提交。"
inputSchema: { "type": "object", "properties": { "approval_id": { "type": "string", "minLength": 1, "maxLength": 64 } }, "required": ["approval_id"], "additionalProperties": false }
outputSchema: MCP_TOOL_RESULT_SCHEMA
```

`tools/call`：
1. `arguments` 不合 `inputSchema`：`{ kind: "error", message: "参数错误", traceId }`。
2. 调 `options.approvals.getApproval(principal, approval_id)`（和 HTTP 的 `GET /api/v1/approvals/{id}` 用的是同一个函数，只调用、不修改；谁看得见由它定：这个系统的审批人，或发起人本人）。
3. 返回 `null`：结果是 `{ kind: "ok", data: { status: "not_found" }, maskedFields: [] }`。
4. 否则结果是 `{ kind: "ok", data: { status, tool, expiresAt, consumed }, maskedFields: [] }`，再加 `decidedAt`（审批单上有才带）。`consumed` 是布尔值，审批单上有 `consumedAt` 时为 `true`。`status` 是 `pending`、`approved`、`denied`、`expired` 之一，照审批单上的写，只有一种情形改写：审批单是 `approved`、没有 `consumedAt`、`expiresAt` 不晚于现在时，回答 `expired`（这种单再调也执行不了，核心会另开一张待批单）。「现在」取 `options.now()`；`HttpServiceOptions` 多一个可选的 `now?: () => Date`，不给时用系统时间，只有这一处用它。
5. `getApproval` 抛错：`{ kind: "error", message: "工具执行失败", traceId }`。

结果里不带审批单的参数、发起人、审批人。这个工具不经过 `governance.invoke`，不看权限配置里的 `tools` 清单，不写审计记录（和 HTTP 查审批单一样）。HTTP 不加对应的新接口。

### 4. 保留的名字
实现位置：`packages/server/src/http.ts` → `createHttpApp`

建服务（`createHttpApp`）时，下面两种情形抛错，服务起不来，报错是 `reserved_name <工具名>`：
- 有连接器的工具叫 `mortise_approval_status`；
- 有 `effect` 是 `write` 的工具，输入的顶层属性里已经有 `idempotency_key`（嵌在里层的不算）。

`createHttpApp` 是同步抛的，报错的 `message` 整条就是上面那句。

### 迁移和回退
只扩不改：不动数据库，不加配置项和环境变量。旧客户端不填 `idempotency_key`、不调新工具，行为不变。回滚就是换回旧版本；回滚后带 `idempotency_key` 的调用会被按多余的键拒绝，已经用防重值写下的记录仍然有效（HTTP 一直能带防重值，库里的格式没变）。上线不算这份的完成条件。

## 一直要成立的规矩
- 核心和连接器收到的 `args` 里没有 `idempotency_key` 这个键。
- 带不带 `idempotency_key`，同样的其余参数算出的请求摘要、审计记录里的 `args_hash`、审批单匹配的内容相同。由验收 13 的 `args_hash` 比对和验收 14 的共用待批单守着，不另写测试。
- 审批单表和审计记录表里没有防重值的原文。
- 调 `mortise_approval_status` 之后，审批单、防重记录、发件箱、审计记录的行数和内容都不变，连接器的 `execute` 没被调。
- `mortise_approval_status` 的结果里没有审批单的参数、发起人编号、审批人编号。
- 调用者看不见的审批单和不存在的审批单，`mortise_approval_status` 的结果相同：`structuredContent` 深度相等，`content[0].text` 是同一串字符。
- HTTP 的工具调用接口，和 `/api/openapi-3.1.json`、`/api/openapi-3.0.json` 两份文档的内容，和这份 spec 之前相同。测试就是验收 8 的那几条断言，不做快照；仓库里现有的 HTTP 和 OpenAPI 测试一条不改、照样通过。
- 这份 spec 写到的出错结果（验收 4、5、6、7、11），`structuredContent` 的键只有 `kind`、`message`、`traceId` 和可选的 `code`，`message` 只会是 `"参数错误"` 或 `"工具执行失败"`；`content[0].text` 里没有防重值、参数或内部报错的文字。
- 不改 `packages/core` 下的任何文件。这一条不写测试，靠评审看改动清单。

## 防谁和怎么定级
- 保护什么：写操作不多做也不被悄悄吞掉；审批单的内容和是否存在；审计记录的完整。
- 边界：`/mcp` 收到的 `tools/call`。身份已由现有的令牌验证定下，这份不改。
- 防谁：验明了身份的调用者，包括被提示词注入带偏的模型，它可以任意填 `arguments`；想打听别人审批单的同租户用户和别的租户。
- 不防什么：拿到别人凭证的人；配置作者、连接器作者写错（只查两个保留的名字）；模型重试时换了防重值造成的重复写入；靠响应快慢猜审批单存不存在。
- 资源预算：`mortise_approval_status` 每次调用一条只读查询，不新增限流，和 HTTP 查审批单一样；`idempotency_key` 最长 128 个字符，请求体的上限不变。
- 定级表：
  - blocker：防重值进了 `args` 或审批单，或它的原文进了审计；带防重值能绕过审批或权限检查；查状态泄露别人的审批单内容或存在与否；查状态触发了执行或消费了审批。
  - major：带同一个防重值 24 小时内重试执行了两次；查状态说能执行、照说明再调却执行不了；不同防重值的请求被吞掉；防重冲突认不出来；不填防重值时的行为变了；HTTP 接口或文档变了；保留名字冲突时服务照样起来。
  - 建议：工具说明的文字；结果里字段的先后；没有后果的测试缺口。

## 验收标准
用例名带「write-entry 验收 N」。除验收 13、14 用真的核心（内存数据库）外，都用假的核心和假的连接器，经 `/mcp` 发真的 MCP 请求。「写工具 W」指一个名叫 `w`、`effect` 是 `write`、输入是 `{ note: string }` 的工具，「读工具 R」指一个名叫 `r`、`effect` 是 `read`、输入是 `{ q?: string }` 的工具，连接器给的说明分别是 `"写一条"`、`"查一下"`；调用者对两个工具都有权限。

几件对所有验收都一样的事：
- 怎么起服务、怎么造验明了身份的请求、假核心和假连接器怎么写，照 `tests/server/http.test.ts` 现有的夹具，这里不重抄；真的核心照 `tests/connectors/feishu.core.test.ts` 的搭法（内存数据库是 `packages/core/test/pglite.ts` → `createTestDatabase`），批准直接调核心的 `decide`。验收 13、14 各起一个新的核心和数据库。
- 结果都看 MCP 响应的 `structuredContent`。`pending`、`ok`、`replayed`、`error` 说的是它的 `kind`；`approvalId` 在 `structuredContent.approvalId`。
- `traceId` 只断言是非空的字符串；假核心被调了的，还要等于假核心收到的 `traceId`。
- `content[0].text` 都全等于 `JSON.stringify(structuredContent)`。
- 时间都是 ISO 字符串。说审批单「没有」某个字段，指那个键不存在。

1. `tools/list` 返回三个工具，顺序是连接器给的顺序再接 `mortise_approval_status`。W 的 `inputSchema.properties` 有 `note` 和「接口」第 1 节写的 `idempotency_key`，`required` 里没有 `idempotency_key`，`description` 是 `"写一条\n"` 接那句固定的话。R 的 `description` 是 `"查一下"`，`inputSchema` 深度等于 `compileToolInput(R 的输入).jsonSchema`，没有 `idempotency_key`。三个工具的 `outputSchema` 都深度等于导出的 `MCP_TOOL_RESULT_SCHEMA`；它里面 `kind` 为 `error` 的那一种，属性正好是 `kind`、`message`、`traceId`、`code`，别的四种和 `TOOL_RESULT_SCHEMA` 里对应的那种深度相等。`mortise_approval_status` 的 `name`、`description`、`inputSchema` 与「接口」第 3 节逐字相同。
2. 调 W，`arguments` 是 `{ note: "a", idempotency_key: "k-1" }`：假核心收到的调用里 `args` 深度等于 `{ note: "a" }`，`idempotencyKey` 是 `"k-1"`。
3. 调 W，`arguments` 是 `{ note: "a" }`：假核心收到的调用里没有 `idempotencyKey` 这个键，`args` 深度等于 `{ note: "a" }`。
4. `idempotency_key` 取 `"k,1"`、`"k 1"`、`""`、129 个 `a`、`"键"`、数字 `1`、`null` 时，各调一次 W：结果都是 `isError` 为 `true`、`structuredContent` 是 `{ kind: "error", message: "参数错误", traceId }`，假核心一次都没被调。取 128 个 `a` 和 `"!~"` 时假核心被调，收到的 `idempotencyKey` 原样。
5. 调 W，`arguments` 是 `{ note: 1, idempotency_key: "k-1" }`：结果是参数错误，假核心没被调。
6. 假核心抛 `new IdempotencyConflictError()`（从 `@mortise/core` 导入）时调 W：结果 `isError` 为 `true`，`structuredContent` 深度等于 `{ kind: "error", message: "工具执行失败", traceId, code: "idempotency_conflict" }`，用 `@modelcontextprotocol/client` 和 `@modelcontextprotocol/sdk` 两个库的客户端（仓库已有的依赖，版本见 evidence.md E4）各用 `callTool` 调一次，都不抛错，拿到的 `isError` 和 `structuredContent` 如上。假核心抛别的错时，`structuredContent` 没有 `code` 这个键。
7. 调 R，`arguments` 是 `{ q: "x", idempotency_key: "k-1" }`：结果是参数错误，假核心没被调。
8. HTTP：`POST` 调 W，请求体是 `{ note: "a", idempotency_key: "k-1" }`，返回 400，响应体的 `code` 是 `invalid_request`；请求体 `{ note: "a" }` 加请求头 `Idempotency-Key: k-1`，假核心收到 `idempotencyKey` 是 `"k-1"`。`GET /api/openapi-3.1.json` 和 `GET /api/openapi-3.0.json` 都返回 200；两份文档的文本里都没有 `idempotency_key`、`mortise_approval_status` 这两个词，两份文档的 `components.schemas` 里没有 `idempotency_conflict`（文档里 HTTP 的 409 响应一直带这个词，不算）；两份文档的 `components.schemas.ToolResultError` 的属性都正好是 `kind`、`message`、`traceId` 三个。
9. 连接器有一个工具叫 `mortise_approval_status` 时，`createHttpApp` 抛错，报错的 `message` 全等于 `reserved_name mortise_approval_status`。连接器有一个写工具 `w2`、输入里有 `idempotency_key` 时，报错信息是 `reserved_name w2`。读工具的输入里有 `idempotency_key` 时不抛错。
10. 假的审批台对某个编号返回一张单 A 时调 `mortise_approval_status`。A 是 `{ status: "approved", tool: "w", expiresAt: "2031-01-06T00:00:00.000Z", decidedAt: "2031-01-05T01:00:00.000Z", consumedAt: "2031-01-05T02:00:00.000Z", args: { note: "SENTINEL-arg" }, initiatorId: "SENTINEL-user", approverId: "SENTINEL-boss" }`，再加 `ApprovalView` 其余必填的字段（`id`、`system`、`createdAt`，值任取）。`now` 给的是 `2031-01-05T03:00:00.000Z`。
    - `structuredContent` 深度等于 `{ kind: "ok", data: { status: "approved", tool: "w", expiresAt: "2031-01-06T00:00:00.000Z", decidedAt: "2031-01-05T01:00:00.000Z", consumed: true }, maskedFields: [] }`，整个响应里没有 `SENTINEL`。
    - 审批单没有 `decidedAt`、`consumedAt` 时，`data` 里没有 `decidedAt`，`consumed` 是 `false`。
    - 把 A 的 `consumedAt` 去掉：`expiresAt` 是 `2031-01-06T00:00:00.000Z` 时 `status` 是 `approved`；是 `2031-01-05T03:00:00.000Z` 或更早时 `status` 是 `expired`，`consumed` 是 `false`。
    - 有 `consumedAt` 的单不管 `expiresAt` 多早都是 `approved`。`pending`、`denied`、`expired` 的单原样回答。
11. 假的审批台返回 `null` 时：`structuredContent` 深度等于 `{ kind: "ok", data: { status: "not_found" }, maskedFields: [] }`，`isError` 不为 `true`。`arguments` 是 `{}`、`{ approval_id: "" }`、`{ approval_id: 1 }`、`{ approval_id: "x", extra: 1 }`、`approval_id` 是 65 个字符时：参数错误，假审批台没被调。假审批台抛错时：`{ kind: "error", message: "工具执行失败", traceId }`。
12. 调 `mortise_approval_status` 时，假核心的 `invoke` 没被调；假审批台的 `getApproval` 被调了正好一次，`listPending`、`decide` 没被调；`getApproval` 收到的第一个参数深度等于同一个调用者调 W 时假核心收到的身份，第二个参数是 `approval_id` 原样。
13. 真的核心，角色 `requester` 调 W 要审批，`reviewer` 是审批人，另有同租户的 `stranger`（没有工具、不是审批人）和别的租户的 `outsider`。审批有效期设成 1 小时。按顺序：
    - `requester` 调 W，`{ note: "a", idempotency_key: "k-1" }`：`pending`，记下 `approvalId`；连接器的 `execute` 没被调。此刻把 `biz.approvals`、`biz.idempotency_records`、`biz.outbox`、`biz.audit_records` 四张表的全部行读出来存一份。
    - `requester` 查状态：`status` 是 `pending`、`consumed` 是 `false`。`reviewer` 查：同样。`stranger`、`outsider` 查，和查一个不存在的 UUID、查 `"not-a-uuid"`：`structuredContent` 都深度等于验收 11 的 `not_found` 结果。
    - `requester` 再连查 5 次状态。之后四张表的全部行（各按主键排好、逐行转成 JSON 文本）和上面存的那一份逐字相同，`execute` 仍没被调。
    - `reviewer` 批准；`requester` 查状态：`approved`、`consumed` 是 `false`。
    - `requester` 再调 W，同样的 `arguments`：`ok`，`execute` 被调了正好一次，收到的参数是 `{ note: "a" }`。查状态：`approved`、`consumed` 是 `true`。
    - `requester` 第三次调 W，同样的 `arguments`：`replayed`，`execute` 仍是一次。
    - `requester` 调 W，`{ note: "b", idempotency_key: "k-1" }`：验收 6 的防重冲突结果。
    - 最后 `requester` 不带防重值调一次 W，`{ note: "a" }`：`pending`。审计记录里，`idempotency_key_hash` 等于 `k-1` 的 SHA-256（十六进制小写）的事件至少有 4 条；它们的 `args_hash` 正好有两种取值，其中一种等于最后这次不带防重值的调用那条事件的 `args_hash`。把 `biz.approvals`、`biz.audit_records` 两张表的全部行转成 JSON 文本，里面没有 `k-1` 这个字符串。
14. 另起一个真的核心，角色和验收 13 一样，再加一个调 W 不要审批的角色 `free`。`requester` 调 W 两次，`{ note: "a", idempotency_key: "k-1" }` 和 `{ note: "a", idempotency_key: "k-2" }`：两次都是 `pending`，`approvalId` 相同。`reviewer` 批准后，`k-1` 再调：`ok`；`k-2` 再调：`pending`，`approvalId` 和前一张不同；`execute` 一共被调一次。`free` 调 W，`{ note: "c", idempotency_key: "k-3" }`、`{ note: "c", idempotency_key: "k-4" }`、`{ note: "c" }`、`{ note: "c" }` 各一次：结果依次是 `ok`、`ok`、`ok`、`replayed`，`execute` 多了三次。

## 开放问题
- 真实的模型会不会照说明用防重值（重试用旧值、新请求换新值）。evidence.md 的探针 P2 等防重值这一步实现完（plan 步骤 3）、本机有能连的服务以后，由 owner 在场用 Claude Code 试一次，owner 验收之前定。结果只影响工具说明那句话怎么写，不影响接口；要改那句话时在修订记录记一行。

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
- 2026-12-05 · 验收标准第 8 条 · 原文说文档全文没有 `idempotency_conflict`，不成立：HTTP 的 409 响应一直带这个词（`packages/server/src/openapi.ts` → `buildOpenApi`）。改成只查 `components.schemas`。owner 点名批准：「write-entry 验收 8 照建议改」（对话） · 实现在 9f1f2f2，这行在 0214f87
- 2026-12-05 · 「接口」第 3 节 `mortise_approval_status` 的 `description` · 澄清：把「用原来的参数……再调一次」写成「由提交这条请求的人本人（不是审批人）用原来的参数……再调一次」。审批人也查得到这张单，照原来的说法自己去调写工具，在审批人的角色调这个写工具不用审批时，会以审批人身份另写一次（评审 9f1f2f2 的安全视角）。行为不变，只改说明文字；实现和测试在 0214f87。
- 2026-12-05 · 验收标准第 10 条 · 澄清：例子里的日期从 2026-12 整体挪到 2031-01（各时刻之间的先后和间隔不变）。原来的日期贴着写测试的那天，测试分不出用的是传进来的 `now` 还是系统时钟（评审 9f1f2f2 的对照 spec 视角）。行为不变；测试在 0214f87，这行在它之后的提交。
