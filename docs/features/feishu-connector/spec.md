# feishu-connector

Status: draft
Tier: heavy — 碰凭据（飞书应用的密钥和访问令牌），并且要先实测飞书接口的真实行为
Phase: 1

## 给你看的一页
做什么：加第一个真连企业系统的连接器，接飞书多维表格。在系统配置文件里写明接哪几张表、每张表有哪些列，Mortise 就为每张表生成一个「查这张表」的工具；标了可写的表再多一个「往这张表加一条」的工具。读和写都先过 Mortise 自己的权限判定；写操作照旧先审批，批了以后由后台用「Mortise」这个飞书应用的身份写进表格，重试不会写出两条。
你会看到：
- 系统配置文件里加一条 `feishu`，写上应用编号和表的清单，重启后工具列表里出现 `feishu_<表别名>_search`、`feishu_<表别名>_create`。
- 有权限的人调查询工具，拿到表里的行，列名是配置里起的英文名；权限表里的行规则和要抹掉的字段照常生效。
- 调新增工具先停在待审批；主管在 Mortise 审批页批准后，飞书表格里出现这一条，调用结果里带飞书的记录编号。
- 飞书限流、超时、一时写冲突，后台自己重试；飞书明确拒绝（没权限、列名不对、行数满了）就标成失败，结果里有原因。
- 没设密钥的环境变量，服务和后台进程都不启动。
不做：
- 不做更新和删除记录，第一版写操作只有新增。
- 不按每个用户自己的飞书身份调，只用应用身份；飞书表格自己的行列权限不起作用。
- 不做审批通知发到飞书，那是紧接着的另一份 spec。
- 不支持附件、人员、关联、公式这些列，只支持文本、数字、单选、日期四种。
- 不做翻页：一次查询最多 500 行。
- 不引入飞书官方的 SDK。
代价和已知限制：
- 飞书那边的操作记录写的是应用，不是发起人；谁提的、谁批的只在 Mortise 的审计链里。
- 一次查询匹配的行超过 500 时直接报错，不返回前 500 行，要调用方加条件缩小范围。这样不会悄悄漏数据，但大表必须带条件查。
- 读不做缓存，每次读占一次飞书的月调用量。免费版的月上限文档写的是 1 万次，这个月实际是多少要看管理后台。超了以后读直接报错，写标成失败、不重试。
- 读的时候 Mortise 会占着一条数据库连接等飞书返回，最长 10 秒。
- 日期条件按天算，以表格自己的时区为准；表格时区和北京时间差 12 小时以上时，按天过滤会偏一天。
- 放在知识库里的多维表格也能接：`appToken` 填地址栏里 `/wiki/` 后面那一串。这是实测能用，飞书文档没写；飞书哪天改了，这种表会调不通，要换成多维表格自己的编号。
- 表里一格都没填的空行，飞书也当一行返回，查询结果里它每一列都是 `null`，也占 500 行的额度。
- 单选列的选项要在设置里列出来，不在清单里的值 Mortise 直接拒绝。原因是飞书遇到没有的选项不报错，会自动给表格加一个新选项，这是实测的结果。飞书里加了新选项，要同步改设置。
- 密钥在环境变量里，令牌只在内存里。能读到进程环境变量或内存的人不防。
- 飞书的防重参数实测有效：同一个防重值重发，飞书返回原来那条记录，表里只有一行。它管多久文档没写，实测的时长记在探针记录里。
要你定的：9 张卡，你都选了推荐项。其中 2 张选错难退（设置写在哪、工具做成什么样），你已各补一句点名。后 3 张是探针跑完后出的：知识库里的表格放开、单选列的选项在设置里列出、日期条件用 `from`（含当天）和 `before`（不含当天）。agent 另外自定了 11 项，见决策卡文件，你可以推翻。其中一项和卡上写的不一样：列名不在「启动时」核对，改成每次查询都带上列名，飞书里没有这一列就报错（实测报 1254045）。原因是启动时去连飞书，飞书一出故障服务就重启不了。
怎么算做完：
1. 配置对了，工具按表生成；配置错了说得出位置和原因（验收 1、2、3）
2. 查询返回的行是配置里的列名和约定的值格式，条件和上限照约定来（验收 4、5、6）
3. 别的租户调不了，行规则和抹字段照常生效（验收 7、8）
4. 新增先入发件箱，投递时带防重值，成功后结果里有记录编号（验收 9、10）
5. 飞书的各种失败分得清重试还是失败，重试用同一个防重值（验收 11、12）
6. 令牌按有效期缓存，失效了自动换一次；密钥和令牌不出现在结果、报错和日志里（验收 13、14、15）
7. 同一个多维表格的写一次只发一个；每个请求都有时限（验收 16、17）
8. 审批通过才写进飞书，真调飞书走通一遍（验收 18、19）

## 外部依据
飞书的事实都在 `evidence.md`，下面只列这份 spec 用到了哪条。

- 换应用令牌的接口和有效期：E1、E2。
- 权限、发版、应用要是表格的协作者：E3、E6、E7。
- 新增记录接口和防重参数：E4。查询记录接口、一页上限、日期是毫秒时间戳：E5。
- 同一张表不能并发写：E8。判成败看响应体的 `code`：E9。
- 月调用量和频控：E10、E11。哪些错误码文档建议重试：E12。令牌和权限的通用错误码：E13。行数上限：E14。
- 不用官方 SDK 的依据：E15。
- 本仓库的现状：`packages/core/src/types.ts` 的 `Connector`、`OutboxDelivery`、`DeliveryOutcome`；发件箱给每次投递生成的 `idempotencyKey` 是 UUIDv4（`packages/core/src/governance.ts` 入发件箱处）；行规则只对「行的数组」或「单个对象」生效（`packages/core/src/guard.ts` → `applyRowRules`）。
- 配置文件里 `settings` 这个位置和必需环境变量的机制，来自 connector-settings「接口」。

## 接口

### 1. 设置
写在系统配置文件 `connector` 为 `feishu` 的那一条的 `settings` 里：

```text
FeishuSettings = { appId, tenantId, tables }       只有这三个键，都必填
appId     = 飞书应用编号，匹配 ^cli_[a-z0-9]{8,32}$
tenantId  = 这份飞书数据属于 Mortise 的哪个租户，1 到 128 个字符
tables    = Table[]，1 到 32 张，name 不重复
Table     = { name, appToken, tableId, fields, writable? }
name      = 表别名，匹配 ^[a-z][a-z0-9_]{0,23}$
appToken  = 多维表格编号，或知识库地址里 /wiki/ 后面的节点编号；匹配 ^[A-Za-z0-9]{8,64}$
tableId   = 数据表编号，匹配 ^tbl[A-Za-z0-9]{8,32}$
fields    = Field[]，1 到 64 列，name 不重复，column 不重复
Field     = { name, column, type, options?, required? }
name      = 列在工具里的名字，匹配 ^[a-z][a-z0-9_]{0,31}$，不能叫 record_id
column    = 飞书里的列名，1 到 100 个字符
type      = "text" | "number" | "select" | "date"
options   = 允许的选项名，1 到 100 项，不重复，每项 1 到 100 个字符；type 是 select 时必填，别的类型不许写
required  = 布尔，默认 false；只影响新增工具
writable  = 布尔，默认 false；true 才生成新增工具
```

密钥不在设置里：环境变量 `FEISHU_APP_SECRET`，服务和后台进程都要设。

### 2. 连接器种类和导出

```ts
// packages/connectors/src/feishu.ts
import type { Connector } from "../../core/src/types.js";
export interface FeishuSettingsProblem {
  path: readonly (string | number)[];
  reason: "unknown_key" | "invalid_shape";
  key?: string;
}
export function checkFeishuSettings(settings: unknown): FeishuSettingsProblem[];
export function createFeishuConnector(options: {
  settings: unknown; // 已经过 checkFeishuSettings
  env: NodeJS.ProcessEnv; // 只取 FEISHU_APP_SECRET
  fetch?: typeof fetch; // 不给就用全局的；测试用它换成假的飞书
  now?: () => number; // 毫秒；不给就用 Date.now
}): Connector;
```

```ts
// packages/server/src/systems.ts → builtinConnectorTypes 多一项
{ name: "feishu", checkSettings: checkFeishuSettings, requiredEnv: ["FEISHU_APP_SECRET"], create: createFeishuConnector }
```

实现位置：`packages/connectors/src/feishu.ts` → `createFeishuConnector`、`checkFeishuSettings`

- 连接器的 `system` 是 `feishu`。`packages/connectors/src/index.ts` 的导出不变，和演示连接器一样按文件路径引入。
- `checkFeishuSettings` 的规则：不是对象，`path` 为空、`invalid_shape`；任何一层多出的键，`unknown_key` 带键名，`path` 到那一层；某个键缺了或不合上面的格式，`invalid_shape`，`path` 到那个键；别名或列名重复，`invalid_shape`，`path` 到后出现的那一项的 `name`（飞书列名重复时到 `column`）。所有问题一次返回。
- `createFeishuConnector` 不发任何网络请求，`env` 里没有密钥也不抛错。

### 3. 工具
对设置里每张表（别名记作 T）：

`feishu_T_search`，读：

```text
输入 = { where?, limit? }                      不认识的键拒绝
where = Condition[]，最多 8 条，条与条之间是「并且」
Condition = { field, equals }                  field 是 text、number、select 列；equals 是字符串或数字，类型要和列对上；select 列的值要在 options 里
          | { field, on }                      field 是 date 列；on、from、before 都是 YYYY-MM-DD
          | { field, from?, before? }          至少写一个；from 含当天，before 不含当天
limit = 1 到 500 的整数，默认 100
输出 = Row[]
Row = { record_id: string, <每个配置的列名>: 值或 null }
```

`feishu_T_create`，写，只在 `writable` 为 true 时有：

```text
输入 = { <列名>: 值 }                           不认识的键拒绝；required 的列必须给且不是 null；至少给一列
输出 = { <每个配置的列名>: 值或 null }          就是将要写进去的这一行，没给的列是 null
```

各类型的值，输入和输出相同：`text` 是字符串，输入时 1 到 10,000 个字符；`number` 是有限的数字；`select` 是设置里 `options` 列出的选项名之一；`date` 是 `YYYY-MM-DDTHH:mm:ss.sssZ` 这种 UTC 时刻的字符串。飞书里是空的格子，输出 `null`。

工具的 `description` 用中文写明：这是飞书的哪张表（别名）、有哪些列和类型；查询工具另写「最多返回 500 行，超过会报错，请加条件」。

### 4. 读怎么执行
`execute` 收到查询工具时：

1. `principal.tenantId` 不等于设置的 `tenantId`：抛错 `feishu_wrong_tenant`，不发请求。
2. 校验输入；不合上面的格式抛错 `feishu_invalid_input`，不发请求。
3. 取令牌（见第 6 节），调查询记录接口一次：只要配置的那些列（请求里带上每列的飞书列名），条件翻成飞书的筛选，页大小是 `limit`。日期条件里的某一天，换成那一天 UTC 中午 12 点的毫秒时间戳发给飞书，飞书按表格时区把它归到当天零点。`on` 翻成「等于那天」；`before` 翻成「早于那天」，飞书的早于是严格早于那天零点；`from` 翻成一组「或」：「等于那天」或「晚于那天」，因为飞书的晚于是严格晚于那天零点，单用它会漏掉正好在零点的行（evidence.md P3）。
4. 飞书返回还有下一页：抛错 `feishu_too_many_rows`。
5. 把每条记录翻成 `Row`：文本格子飞书返回分段的数组，把各段的 `text` 按顺序接起来；数字是数字；单选是选项名；日期是毫秒数，翻成 UTC 时刻的字符串；飞书没返回的键是 `null`（evidence.md P4）。某一格的值翻不成配置的类型，抛错 `feishu_bad_value`；单选格子里的值不在 `options` 里时照样返回，不报错。
6. 返回 `{ data: Row[] }`。行规则和抹字段由 Mortise 核心在这之后做，连接器不管。

这一步的请求时限 10 秒。出错时抛的 `Error`，`message` 就是上面或第 7 节的原因词，后面可以接一个空格和飞书的错误码数字，不带别的内容。

### 5. 写怎么执行
`execute` 收到新增工具时：前两步同上；然后调 `tx.enqueue({ system: "feishu", operation: "bitable.create", payload: { table: T, fields: 输入里给了的列 } })`，返回 `{ data: 输出 }`。这一步不调飞书。

`deliver` 收到发件箱消息时：

1. `message.tenantId` 不等于设置的 `tenantId`，或 `operation` 不是 `bitable.create`，或 `payload.table` 不是现在配置里标了可写的表，或 `payload.fields` 不合现在的配置：结果 `rejected`，原因依次是 `feishu_wrong_tenant`、`feishu_unknown_operation`、`feishu_unknown_table`、`feishu_invalid_input`，不发请求。
2. 取令牌，调新增记录接口：`client_token` 是 `message.idempotencyKey`，原样传；列名翻成飞书列名，文本和单选发字符串，数字发数字，日期翻成毫秒时间戳（飞书不收日期字符串，evidence.md P3）。
3. 请求的时限取 15 秒和 `o.deadline` 里更早的那个；`o.signal` 中止时请求跟着中止。
4. 按第 7 节把飞书的应答翻成结果。成功时 `{ kind: "delivered", response: { record_id, log_id } }`，`log_id` 是响应头 `x-tt-logid` 的值，没有就不带这个键。

同一个进程里，对同一个 `appToken` 的新增请求一次只发一个，后来的排队等前一个结束；不同 `appToken` 之间不排队。排队等的时间算在时限里。

### 6. 令牌
- 换令牌：`POST https://accounts.feishu.cn/oauth/v3/token`，请求体用表单格式，带应用编号、密钥和 `grant_type=client_credentials`；时限 5 秒。探针 P1 实测能换到（evidence.md P1）。业务接口都发到 `https://open.feishu.cn`。这两个地址写死，设置里改不了。
- 令牌和它的到期时刻存在内存里，每个进程自己一份。到期时刻按应答里的有效期算；离到期不到 5 分钟、或还没有令牌时，下次用之前重新换。同一时刻最多只有一个换令牌的请求在路上，别的调用等它的结果。飞书每次换都发一个新令牌（evidence.md P1），所以换到新令牌后，已经带着旧令牌发出去的请求不取消、不重发，只有飞书明说令牌无效时才按下一条处理。
- 业务请求被飞书告知令牌无效（99991663）：丢掉缓存的令牌，重新换一次，把这个业务请求重发一次；再不行就按第 7 节处理，不再重发。
- 换令牌失败：读抛错 `feishu_auth_failed`；写的结果是 `retryable`，原因 `feishu_auth_failed`。

### 7. 飞书的应答怎么分
先看能不能读出响应体里的 `code`，读得出就只看 `code`，不看 HTTP 状态码。

| 情形 | 读 | 写 |
|---|---|---|
| `code` 是 0 | 成功 | `delivered` |
| 频控 99991400；1254290、1254291、1254607；1255040；读不出 `code` 且 HTTP 是 429 或 5xx | 抛错 `feishu_busy` | `retryable`，原因 `feishu_busy` |
| 请求超时、连接失败、被中止 | 抛错 `feishu_unreachable` | `retryable`，原因 `feishu_unreachable` |
| 月调用量用完 99991403 | 抛错 `feishu_quota_exceeded` | `rejected`，原因 `feishu_quota_exceeded` |
| 令牌或应用权限 99991663（已重换过一次）、99991672；表格权限 1254302、1254304 | 抛错 `feishu_forbidden` | `rejected`，原因 `feishu_forbidden` |
| 其它 `code`，或读不出 `code` 的其它情形 | 抛错 `feishu_rejected` | `rejected`，原因 `feishu_rejected` |

写的结果里 `message` 是原因词；失败时 `response` 是 `{ code?, log_id? }`，只有这两个键。飞书应答里的 `msg` 和别的内容不放进结果。读的时候不自己重试；写的重试由 Mortise 的发件箱按它现有的间隔和次数做，每次重试的 `client_token` 都是同一个值。

防重相关的两个错误码 1254608、1255006 先归在「其它 `code`」里，探针 P3 跑完后再定，见「开放问题」。

### 迁移和回退
只加不改：不写 `feishu` 这一条的部署不受影响，不用设 `FEISHU_APP_SECRET`。没有数据库迁移，没有存盘格式。回退就是从系统配置文件里删掉 `feishu` 这一条、换回旧版本。回不去的点：发件箱里还有没投递完的飞书消息时删掉这一条，那些消息会一直留着不发（systems-config「代价和已知限制」写过的情形）；先等它们投完或失败再删。上线不算这份 spec 的完成条件。

## 一直要成立的规矩
- `FEISHU_APP_SECRET` 的值只出现在发往 `https://accounts.feishu.cn/oauth/v3/token` 的请求里；令牌只出现在发往 `https://open.feishu.cn` 的请求的 `Authorization` 头里。两者都不出现在工具结果、投递结果、抛出的错误、日志里。
- 连接器发出的每个请求，地址都以上面两个写死的地址之一开头。
- `principal.tenantId` 或 `message.tenantId` 不等于设置的 `tenantId` 时，连接器不发任何请求。
- 同一条发件箱消息的每一次投递，`client_token` 都等于它的 `idempotencyKey`。
- 查询工具返回的行数不超过 `limit`；飞书里匹配的行比返回的多时，结果是报错，不是少返回。
- 飞书应答里的 `msg` 不出现在任何工具结果、投递结果和抛出的错误里。
- `createFeishuConnector` 和 `checkFeishuSettings` 不发网络请求。
- `packages/core` 的公开导出不变，`packages/connectors/src/index.ts` 的导出不变；connectors 仍然只依赖 core。
- 更新和删除做之前，必须先让连接器提供写之前的那一行（`Connector.preimage`）：没有它时核心不做行归属预检就执行（总参考「以后再说」里的那一条）。新增没有「之前的那一行」，碰不到这个缺口。这一条不写测试，评审核对这份 spec 没有加更新或删除工具。

## 防谁和怎么定级
- 保护什么：飞书应用的密钥和令牌，怕泄漏；表格里的数据，怕被没权限的人或别的租户读到；表格，怕被写进重复的或没经审批的行。
- 边界：工具的调用方到连接器（输入不可信，包括经 AI 转述的内容）；连接器到飞书（应答当作不可信的数据处理）。权限、审批、防重放在 Mortise 核心；连接器守租户、输入格式、请求发到哪、结果里放什么。
- 防谁：防拿着合法身份、想读写自己权限外的表或别的租户数据的调用者；防调用内容里夹带的、想让请求发到别处或把密钥带出来的输入；防飞书应答里的内容被原样带给调用方。
- 不防什么：能读进程环境变量或内存的人；有权改系统配置文件的人把别人的表配进来；飞书应用的令牌在飞书那边泄漏；飞书表格的协作者直接在飞书里改数据；飞书返回了格式正确但内容是假的数据。
- 资源预算：读 10 秒、写 15 秒、换令牌 5 秒的时限；一次查询最多 500 行；`where` 最多 8 条；文本一格最多 10,000 个字符；同一个多维表格的写一次一个。读不重试。
- 定级表：
  - blocker：密钥或令牌出现在结果、报错或日志里；请求发到了写死的两个地址之外；别的租户读到或写进了数据；没经审批的写到了飞书；同一条消息的重试用了不同的防重值；匹配的行超过上限时悄悄少返回。
  - major：该重试的判成失败或反过来；飞书的 `msg` 被带进结果；令牌失效后不会自动换；同一个多维表格并发发了写请求；请求没有时限；设置写错时加载成功或读不出位置；验收写得测不出它要守的行为。
  - 建议：报错词的措辞；工具说明的文字；只有假飞书才造得出的应答组合。

## 验收标准
除验收 18、19 外，都用一个假的飞书（传给 `createFeishuConnector` 的 `fetch`）跑，它记下收到的每个请求，按测试的安排应答。下面说的「标准设置」是：

```json
{ "appId": "cli_a1b2c3d4e5f6", "tenantId": "t1", "tables": [
  { "name": "downtime", "appToken": "bascnAAAA1111", "tableId": "tblAAAA1111", "fields": [
    { "name": "asset_id", "column": "设备编号", "type": "text" },
    { "name": "minutes", "column": "停机分钟", "type": "number" },
    { "name": "reason", "column": "原因", "type": "select", "options": ["设备故障", "换型", "待料"] },
    { "name": "started_at", "column": "开始时间", "type": "date" } ] },
  { "name": "work_orders", "appToken": "bascnBBBB2222", "tableId": "tblBBBB2222", "writable": true, "fields": [
    { "name": "asset_id", "column": "设备编号", "type": "text", "required": true },
    { "name": "summary", "column": "工单内容", "type": "text", "required": true },
    { "name": "due", "column": "计划日期", "type": "date" } ] } ] }
```

密钥用 `SENTINEL-secret-9f3a`，假飞书发的令牌用 `t-SENTINEL-token-7c2e`、有效期 7200 秒。「调用者」默认是 `{ tenantId: "t1", userId: "u1", role: "r", via: "test" }`。假飞书里各种列的值照探针 P4 记下的真实形态造：文本是分段的数组 `[{ "text": "…", "type": "text" }]`，数字是数字，单选是选项名的字符串，日期是毫秒数，没值的格子不带键；失败的应答是 `{ code, msg, error: { message, log_id } }`。测试用例名带「feishu-connector 验收 N」。

1. `checkFeishuSettings(标准设置)` 返回空数组；`createFeishuConnector` 用它建出的连接器 `system` 是 `feishu`，`tools()` 的名字正好是 `feishu_downtime_search`、`feishu_work_orders_search`、`feishu_work_orders_create`，前两个 `effect` 是 `read`，最后一个是 `write`。建连接器的过程中假飞书没收到请求；`env` 传空对象也不抛错。
2. 在标准设置上各做一处改动，`checkFeishuSettings` 都返回至少一个问题，`reason` 和 `path` 如下：传 `undefined` 或字符串，`invalid_shape`、空路径；顶层加键 `appSecret`，`unknown_key`、`key` 是 `appSecret`；去掉 `tenantId`，`invalid_shape`、路径 `["tenantId"]`；`appId` 改成 `abc`，`invalid_shape`、`["appId"]`；`tables` 改成空数组，`invalid_shape`、`["tables"]`；第 1 张表的 `name` 改成 `downtime`（和第 0 张重复），`invalid_shape`、`["tables", 1, "name"]`；第 0 张表第 2 列的 `type` 改成 `user`，`invalid_shape`、`["tables", 0, "fields", 2, "type"]`；第 0 张表第 1 列的 `name` 改成 `record_id`，`invalid_shape`、`["tables", 0, "fields", 1, "name"]`；第 0 张表加键 `baseUrl`，`unknown_key`、路径 `["tables", 0]`；第 0 张表第 2 列去掉 `options`，`invalid_shape`、`["tables", 0, "fields", 2, "options"]`；第 0 张表第 2 列的 `options` 改成 `["换型", "换型"]`，同上；第 0 张表第 0 列（文本列）加 `options: ["a"]`，`invalid_shape`、`["tables", 0, "fields", 0, "options"]`。同时做其中两处改动，两个问题都在返回里。
3. 用内置连接器清单加载一份系统配置文件，里面一条 `{ connector: "feishu", settings: 标准设置, rbac: { roles: { r: { tools: ["feishu_downtime_search"] } } } }`：`loadSystemsConfig` 成功。把角色的 `tools` 改成 `["feishu_nosuch_search"]`，抛错，`message` 里有 `unknown_tool`。`createRuntimeSystems` 带这份文件、`env` 是空对象时抛错，`message` 里有 `missing_env`、`FEISHU_APP_SECRET`。
4. 假飞书对查询应答两条记录：第一条四列都有值，其中「设备编号」是两段 `BG-` 和 `01`；第二条只有「设备编号」有值。调 `feishu_downtime_search`、参数 `{}`，返回 `{ data }`，`data` 是两个对象的数组：第一个是 `{ record_id, asset_id, minutes, reason, started_at }`，其中 `asset_id` 是 `BG-01`，`started_at` 是 `YYYY-MM-DDTHH:mm:ss.sssZ` 的字符串且等于那个毫秒时间戳对应的时刻；第二个除 `record_id`、`asset_id` 外三列都是 `null`。假飞书收到的查询请求：地址以 `https://open.feishu.cn/open-apis/bitable/v1/apps/bascnAAAA1111/tables/tblAAAA1111/records/search` 开头，请求体里要的列正好是四个飞书列名，页大小是 100。
5. 调查询、参数 `{ where: [{ field: "asset_id", equals: "BG-01" }, { field: "minutes", equals: 30 }, { field: "started_at", from: "2026-11-30", before: "2026-12-02" }], limit: 20 }`：假飞书收到的请求体里，最外层是「并且」，直接的条件有三个，依次是「设备编号」等于 `BG-01`、「停机分钟」等于 30、「开始时间」早于，带的毫秒时间戳等于 `2026-12-02T12:00:00.000Z`；另有一组「或」，里面两个条件都落在「开始时间」上，一个是等于、一个是晚于，带的毫秒时间戳都等于 `2026-11-30T12:00:00.000Z`；页大小是 20。`{ field: "started_at", on: "2026-12-01" }` 发出的是一个「等于」条件，带的毫秒时间戳等于 `2026-12-01T12:00:00.000Z`，请求体里没有「或」的那一组。
6. 下面每种查询参数都抛错，`message` 是 `feishu_invalid_input`，假飞书没收到查询请求：多一个键 `page`；`limit` 是 0、501、1.5；`where` 有 9 条；`field` 是没配置的列名；对 `minutes` 写 `equals: "x"`；对 `started_at` 写 `equals`；日期写成 `2026/12/01`；日期条件 `from`、`before`、`on` 都没写；日期条件写了 `after`；对 `reason` 写 `equals: "没有这个选项"`。另外，假飞书的应答说还有下一页时，抛错，`message` 是 `feishu_too_many_rows`；假飞书在「停机分钟」那一格返回字符串 `abc` 时，抛错，`message` 是 `feishu_bad_value`。
7. 调用者的 `tenantId` 是 `t2` 时，调查询和调新增都抛错，`message` 是 `feishu_wrong_tenant`；`deliver` 一条 `tenantId` 是 `t2` 的消息，结果是 `rejected`、`message` 是 `feishu_wrong_tenant`。三种情形假飞书都没收到任何请求，换令牌的也没有。
8. 用真的核心（`packages/core/test/pglite.ts` 的做法）把这个连接器和下面的权限配置绑在一起：角色 `r` 能用 `feishu_downtime_search`，行规则是 `asset_id` 等于 `BG-01`，抹掉 `reason`。假飞书应答三行，`asset_id` 依次是 `BG-01`、`DA-02`、`BG-01`。经治理入口调查询，结果是 `ok`，`data` 有两行，都是 `BG-01`，两行都没有 `reason` 这个键。
9. 调 `feishu_work_orders_create`、参数 `{ asset_id: "BG-01", summary: "更换劈刀" }`（`tx` 用一个记录 `enqueue` 的假事务）：`enqueue` 正好被调用一次，参数是 `{ system: "feishu", operation: "bitable.create", payload: { table: "work_orders", fields: { asset_id: "BG-01", summary: "更换劈刀" } } }`；返回的 `data` 是 `{ asset_id: "BG-01", summary: "更换劈刀", due: null }`；假飞书没收到任何请求。下面每种参数都抛错 `feishu_invalid_input`，`enqueue` 没被调用：缺 `summary`；`summary` 是 `null`；`summary` 是空字符串；多一个键 `status`；`due` 写成 `2026-12-05`（不是完整的时刻）；`asset_id` 是数字。`feishu_downtime_create` 这个工具不存在：调它抛错，`enqueue` 没被调用。把标准设置的 `downtime` 表也标成可写以后：调 `feishu_downtime_create`、`reason` 写 `没有这个选项`，抛错 `feishu_invalid_input`，`enqueue` 没被调用；`reason` 写 `换型`，`enqueue` 被调用一次。
10. `deliver` 一条消息 `{ outboxId: "o1", tenantId: "t1", system: "feishu", operation: "bitable.create", payload: { table: "work_orders", fields: { asset_id: "BG-01", summary: "更换劈刀", due: "2026-12-05T00:00:00.000Z" } }, idempotencyKey: "3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b", attempt: 1 }`，假飞书应答成功、记录编号 `recXYZ`、响应头 `x-tt-logid: L1`：结果是 `{ kind: "delivered", response: { record_id: "recXYZ", log_id: "L1" } }`。假飞书收到的新增请求：方法 POST，地址以 `https://open.feishu.cn/open-apis/bitable/v1/apps/bascnBBBB2222/tables/tblBBBB2222/records` 开头，查询参数 `client_token` 等于那个 `idempotencyKey`；请求体的列是「设备编号」「工单内容」「计划日期」，「计划日期」的值是数字 1796428800000。
11. 对验收 10 的消息，假飞书依次给下面每种应答，`deliver` 的结果各是：`code` 99991400（HTTP 429）、1254290、1254291、1254607、1255040（HTTP 504）、HTTP 502 且响应体不是 JSON，都是 `retryable`、`message` 是 `feishu_busy`；假飞书不应答直到超时、或直接断开连接，`retryable`、`feishu_unreachable`；`code` 99991403（HTTP 429），`rejected`、`feishu_quota_exceeded`；`code` 99991672、1254302，`rejected`、`feishu_forbidden`；`code` 1254045、HTTP 200 且响应体是空对象，`rejected`、`feishu_rejected`。应答是 HTTP 200、`code` 1254290 时仍是 `retryable`（看 `code` 不看状态码）。每种失败的结果里 `response` 只有 `code`、`log_id` 两种键；假飞书应答的 `msg` 写成 `SENTINEL-msg-4d1b`，它不出现在任何结果里。消息的 `operation` 改成 `bitable.update`、`payload.table` 改成 `downtime`、`payload.fields` 多一个没配置的列，结果依次是 `rejected` 加 `feishu_unknown_operation`、`feishu_unknown_table`、`feishu_invalid_input`，假飞书都没收到新增请求。
12. 对同一条消息连续 `deliver` 三次（`attempt` 是 1、2、3），假飞书前两次应答 1254607、第三次成功：三次新增请求的 `client_token` 完全相同，第三次的结果是 `delivered`。读这一侧：查询时假飞书应答 1254607，抛错 `feishu_busy`，假飞书只收到一次查询请求（读不重试）；应答 99991403 抛 `feishu_quota_exceeded`；应答 1254302 抛 `feishu_forbidden`；超时抛 `feishu_unreachable`。
13. 连续调两次查询：假飞书只收到一次换令牌的请求，地址是 `https://accounts.feishu.cn/oauth/v3/token`，请求体里有应用编号、密钥和 `client_credentials`；两次查询请求的 `Authorization` 头都是 `Bearer t-SENTINEL-token-7c2e`。把 `now` 往后拨 6,901 秒（离到期不到 5 分钟）再调一次查询，假飞书收到第二次换令牌的请求。同时发起 5 个查询、此前没有令牌时，假飞书只收到一次换令牌的请求。
14. 假飞书对第一次查询应答 99991663，之后发一个新令牌 `t-SENTINEL-token-new`，对带新令牌的查询应答成功：这次调用成功，假飞书共收到两次换令牌、两次查询，第二次查询带的是新令牌。假飞书对新令牌的查询也应答 99991663 时：抛错 `feishu_forbidden`，查询请求总共两次，不再多发。换令牌的应答是失败（`code` 非 0 或 HTTP 500）时：查询抛 `feishu_auth_failed`；`deliver` 的结果是 `retryable`、`feishu_auth_failed`，假飞书没收到新增请求。
15. 把验收 4、6、10、11、12、14 里每一次调用的返回值、抛出的错误（`message` 和 `stack`）、`deliver` 的结果序列化成文本，再加上这些调用期间写到标准输出和标准错误的全部内容：里面都没有 `SENTINEL-secret-9f3a`，没有 `t-SENTINEL-token`。假飞书收到的全部请求里：带密钥的只有发往 `https://accounts.feishu.cn/oauth/v3/token` 的；每个请求的地址都以 `https://accounts.feishu.cn/oauth/v3/token` 或 `https://open.feishu.cn/open-apis/bitable/v1/apps/` 开头。调用参数里的列值写成 `https://evil.example/x` 或 `../../auth` 时，发出的请求地址不变。
16. 假飞书对新增请求先不应答。同时 `deliver` 两条都写 `work_orders` 的消息：假飞书此刻只收到一个新增请求；放行第一个之后才收到第二个。把标准设置再加一张可写的表、`appToken` 不同，同时 `deliver` 一条写 `work_orders`、一条写新表的消息：假飞书同时收到两个新增请求。
17. 假飞书对查询一直不应答：调用在 10 秒时限到了以后抛错 `feishu_unreachable`（测试用假的计时器，不真等）。假飞书对新增一直不应答、`o.deadline` 是 3 秒后：`deliver` 在 3 秒时得到 `retryable`；`o.signal` 在 1 秒时中止：`deliver` 在那时得到 `retryable`，假飞书那边的请求收到了中止。排在队里等的那条消息，等的时间算在它自己的时限里：前一条占着 4 秒、后一条的 `o.deadline` 是 3 秒后，后一条在 3 秒时得到 `retryable`，假飞书没收到它的新增请求。
18. 用真的核心走完整的一轮：角色 `requester` 能用 `feishu_work_orders_create` 且这个工具要审批，角色 `reviewer` 是审批人。`requester` 调新增，结果是 `pending`，此刻假飞书没收到新增请求；`requester` 自己去批，被拒绝；`reviewer` 批准后，假飞书收到正好一个新增请求，调用的最终结果里那一笔写的状态是 `delivered`、带飞书的记录编号。`reviewer` 拒绝的那一单，假飞书始终没收到新增请求。
19. （live）用 owner 的飞书应用和「Mortise 试验」多维表格真跑一遍：查停机记录表拿到行；提一条保养工单、批准，飞书表格里出现正好一行；同一条消息重投一次，表格里还是一行。跑完把这一行删掉。

## 开放问题
- 防重相关的两个错误码 1254608、1255006 归到哪一类，以及「超时后自动重试」能不能留：探针 P3 跑完时定。P3 显示重发会返回原记录或明确的重复错误，就把这两个码翻成 `delivered`（能拿到记录编号的话）或写明的失败词，并在「接口」第 7 节和验收 11 各补一行；P3 显示不防重，就把写的「超时、连接失败」从 `retryable` 改成 `rejected`、原因 `feishu_outcome_unknown`，并更新「代价和已知限制」。
- 日期条件：已定（决策卡 D9）。`from` 翻成「并且」里套一组「或」，这种一层嵌套文档有示例，但「直接条件」和「或的那一组」能不能同时出现在一个请求里没实测，写代码前用一次只读调用验证；不行就把直接条件也包成一组。
- 单选列的写入：已定（决策卡 D8），设置里列选项。
- 知识库里的多维表格：已定（决策卡 D7），放开。
- 筛选值飞书不认时怎么报：单选和数字的条件现在都在发请求前校验，正常情况下到不了飞书；设置和飞书对不上时飞书报 1254018，归在「其它 `code`」，不单列原因。
- 已定（evidence.md P4）：各种列的返回形态见「接口」第 4 节第 5 步。带列名查询时飞书里没有这一列报 1254045，不用启动时核对。
- 新接口换不换得到令牌：已定，换得到（evidence.md P1，2026-12-05）。新令牌发出后旧令牌照样能用（evidence.md P4）。
- 权限勾三项细粒度的够不够、发版要不要等审核：已定，够用、免审核（evidence.md P1、P2、P4）。月调用量上限还没在管理后台看。

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
