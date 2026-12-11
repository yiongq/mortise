# feishu-connector

Status: implemented
Tier: heavy — 碰凭据（飞书应用的密钥和访问令牌），并且要先实测飞书接口的真实行为
Phase: 1
Approved: ready · 2026-12-05 · 「connector-settings 改 ready，feishu-connector 改 ready」 · 对话
Approved: implemented · 2026-12-05 · 「feishu-connector 改 implemented」 · 对话
Changed by: write-row-check（§5. 写怎么执行）
Changed by: write-row-check（§一直要成立的规矩）

## 给你看的一页
做什么：加第一个真连企业系统的连接器，接飞书多维表格。在系统配置文件里写明接哪几张表、每张表有哪些列，Mortise 就为每张表生成一个「查这张表」的工具；标了可写的表再多一个「往这张表加一条」的工具。读和写都先过 Mortise 自己的权限判定；写操作照旧先审批，批了以后由后台用「Mortise」这个飞书应用的身份写进表格，重试不会写出两条。
你会看到：
- 系统配置文件里加一条 `feishu`，写上应用编号和表的清单，重启后工具列表里出现 `feishu_<表别名>_search`、`feishu_<表别名>_create`。
- 有权限的人调查询工具，拿到表里的行，列名是配置里起的英文名；权限表里的行规则和要抹掉的字段照常生效。
- 调新增工具先停在待审批；主管在 Mortise 审批页批准后，飞书表格里出现这一条，调用结果里带飞书的记录编号。
- 飞书限流、超时、一时写冲突，后台自己重试；飞书明确拒绝（没权限、列名不对、行数满了）就标成失败。失败的原因词记在投递记录里；调用方只看到「失败」，核心一向如此。
- 没设密钥环境变量，服务和后台进程不启动。
不做：
- 不做更新和删除记录，写操作只有新增。
- 只用应用身份调，不按每个用户的飞书身份；飞书表格自己的行列权限不起作用。
- 不做审批通知发到飞书（下一份 spec）。
- 只支持文本、数字、单选、日期四种列，不支持附件、人员、关联、公式。
- 不做翻页：一次查询最多 500 行。不用飞书官方 SDK。
代价和已知限制：
- 飞书的操作记录写的是应用，不是发起人；谁提谁批只在 Mortise 的审计链里。
- 一次查询匹配的行超过 500 时直接报错，不返回前 500 行。
- 读不做缓存，每次读占一次飞书的月调用量（免费版文档写每月 1 万次）。超了以后读直接报错，写标成失败、不重试。
- 读的时候占着一条数据库连接等飞书，最长 10 秒。
- 日期条件按天算，以表格自己的时区为准。Mortise 发的是那一天 UTC 中午 12 点，表格时区在 UTC+12 及更东时会被归到后一天，按天过滤偏一天；其余时区不受影响。
- 查询出错时调用方只看到「工具执行失败」，分不出是超上限还是飞书故障；要透出原因得改核心，这份不做。
- 一个部署里飞书数据只归一个租户。别的租户也看得到这些工具，查询直接失败，新增要批了以后再调才失败。
- 排队只管本进程发出的请求。前一条在时限上被中止后飞书可能还在处理，下一条照发；服务和后台进程也各排各的队。撞上并发冲突时靠重试兜住。
- 查询条件是原样发给飞书的，行规则和抹字段在结果回来后才做，所以只有设置里标了「能当条件」的列才能写进查询条件；要抹掉的列不要标，否则能用条件猜出来。另外「超过上限就报错」会让只能看部分行的人知道整张表大概多少行，这点不防。
- 只核对列名，不核对类型：飞书里改了列的类型，要到读出的值翻不成配置的类型时才报错。
- 放在知识库里的多维表格也能接：`appToken` 填地址栏里 `/wiki/` 后面那一串。这是实测能用，文档没写；飞书哪天改了，要换成多维表格自己的编号。同一个表格的几张表要写同一个 `appToken`，不然写的排队会当成两个表格。
- 表里全空的行飞书也当一行返回，每列都是 `null`，也占 500 行的额度。
- 单选列的选项要在设置里列出来，不在清单里的值 Mortise 直接拒绝：实测飞书遇到没有的选项会自动给表格加一个。飞书里加选项要改设置。
- 密钥在环境变量里，令牌只在内存里；能读到这两处的人不防。
- 飞书的防重参数实测有效，但重发的应答有两种：头 3 分钟内重发，飞书返回原来那条记录；7 分钟以后重发，飞书报「重复提交」（1254608），不带记录编号。两种都没写出第二行。Mortise 把「重复提交」也算已投递，没有记录编号；万一飞书没写进去也报这个码（没见过），会被当成写成了。它一共管多久文档没写，实测到 1 小时还有效。所以一条写入箱超过 1 小时还没投成就不再重发，标成失败、原因「结果不明」，要人去核对；飞书故障超过 1 小时时都会这样。
要你定的：12 张卡，前 11 张你选了推荐项，最后一张你选了按 1 小时加时限。其中 2 张选错难退（设置写在哪、工具做成什么样），你已各点名；日期条件的键名也有点难退。后 6 张是探针和挑刺评审后出的：知识库里的表格放开、单选选项在设置里列出、日期条件用 `from` 和 `before`、哪些列能当查询条件在设置里标出、飞书报「重复提交」算已投递、入箱超过 1 小时不再重发。agent 另自定了 19 项，见决策卡文件，可推翻。其中一项和卡上写的不一样：列名不在启动时核对，改成每次查询都带上列名，飞书里没有就报错。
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
飞书的事实都在 `evidence.md`，下面只列用到了哪条。

- 换应用令牌的接口和有效期：E1、E2。
- 权限、发版、应用要是表格的协作者：E3、E6、E7。
- 新增记录接口和防重参数：E4。查询记录接口、一页上限、日期是毫秒时间戳：E5。
- 同一张表不能并发写：E8。判成败看响应体的 `code`：E9。
- 月调用量和频控：E10、E11。哪些错误码文档建议重试：E12。令牌和权限的通用错误码：E13。行数上限：E14。不用官方 SDK：E15。
- 本仓库的现状：`packages/core/src/types.ts` 的 `Connector`、`OutboxDelivery`、`DeliveryOutcome`；发件箱给每次投递生成的 `idempotencyKey` 是 UUIDv4（`packages/core/src/governance.ts` 入发件箱处）。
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
Field     = { name, column, type, options?, required?, filterable? }
name      = 列在工具里的名字，匹配 ^[a-z][a-z0-9_]{0,31}$，不能叫 record_id
column    = 飞书里的列名，1 到 100 个字符
type      = "text" | "number" | "select" | "date"
options   = 允许的选项名，1 到 100 项，不重复，每项 1 到 100 个字符；type 是 select 时必填，别的类型不许写
required  = 布尔，默认 false；只影响新增工具
filterable = 布尔，默认 false；true 的列才能写进查询的 where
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
  now?: () => number; // 毫秒，管令牌到期和入箱时间；时限用计时器。不给就用 Date.now
}): Connector;
```

```ts
// packages/server/src/systems.ts → builtinConnectorTypes 多一项
{ name: "feishu", checkSettings: checkFeishuSettings, requiredEnv: ["FEISHU_APP_SECRET"], create: createFeishuConnector }
```

实现位置：`packages/connectors/src/feishu.ts` → `createFeishuConnector`、`checkFeishuSettings`

- 连接器的 `system` 是 `feishu`。`packages/connectors/src/index.ts` 的导出不变，和演示连接器一样按文件路径引入。
- `checkFeishuSettings` 的规则：不是对象，`path` 为空、`invalid_shape`；任何一层多出的键，`unknown_key` 带键名，`path` 到那一层；某个键缺了或格式不对，`invalid_shape`，`path` 到那个键；别名或列名重复，`invalid_shape`，`path` 到后出现那一项的 `name`（飞书列名重复时到 `column`）。所有问题一次返回。
- `createFeishuConnector` 不发任何网络请求，`env` 里没有密钥也不抛错。`checkFeishuSettings` 对任何 JSON 值都不抛错；设置过了检查，`createFeishuConnector` 和 `tools()` 也不抛错。

### 3. 工具
对设置里每张表（别名记作 T）：

`feishu_T_search`，读：

```text
输入 = { where?, limit? }                      不认识的键拒绝
where = Condition[]，最多 8 条，条与条之间是「并且」
Condition = { field, equals?, on?, from?, before? }   一个严格对象，四个值都是字符串；field 是标了 filterable 的列名之一
  field 是 text、number、select 列：只许写 equals。number 列写十进制数字的字符串，比如 "30"；select 列的值要在 options 里
  field 是 date 列：只写 on，或者写 from、before 中的一个或两个；都是 YYYY-MM-DD。from 含当天，before 不含当天
limit = 1 到 500 的整数，默认 100
输出 = Row[]
Row = { record_id: string, <每个配置的列名>: 值或 null }
```

`feishu_T_create`，写，只在 `writable` 为 true 时有：

```text
输入 = { <列名>: 值 }                           不认识的键拒绝；required 的列必须给；至少给一列；不收 null，不写的列就是空
输出 = { <每个配置的列名>: 值或 null }          就是将要写进去的这一行，没给的列是 null
```

各类型的值，新增的输入和两个工具的输出相同：`text` 是字符串，输入时 1 到 10,000 个字符；`number` 是有限的数字；`select` 是选项名的字符串，输入时必须是设置里 `options` 列出的之一；`date` 是 `YYYY-MM-DDTHH:mm:ss.sssZ` 这种 UTC 时刻的字符串。飞书里是空的格子，输出 `null`。

工具的 `input` 只用服务端认得的写法（`packages/server/src/tool-schema.ts` → `compileToolInput`），不用「几种形状选一」和「可为 null」，否则服务启动时编不过。键怎么组合、日期格式对不对，由连接器在 `execute` 里校验。

工具的 `description` 用中文写明：这是飞书的哪张表（别名）、有哪些列和类型；查询工具另写哪些列能当条件，以及「最多返回 500 行，超过会报错，请加条件」。

### 4. 读怎么执行
`execute` 收到查询工具时：

1. `principal.tenantId` 不等于设置的 `tenantId`：抛错 `feishu_wrong_tenant`，不发请求。
2. 校验输入；不合上面的格式抛错 `feishu_invalid_input`，不发请求。
3. 取令牌（见第 6 节），调查询记录接口一次，请求的写法见下面「查询请求」。
4. 飞书返回还有下一页，或返回的行比 `limit` 多：抛错 `feishu_too_many_rows`。
5. 把每条记录翻成 `Row`：文本格子飞书返回分段的数组，把各段的 `text` 按顺序接起来；数字是数字；单选是选项名；日期是毫秒数，翻成 UTC 时刻的字符串；飞书没返回的键是 `null`（evidence.md P4）。某一格的值翻不成配置的类型，抛错 `feishu_bad_value`；单选格子里的值不在 `options` 里时照样返回，不报错。
6. 返回 `{ data: Row[] }`。行规则和抹字段由 Mortise 核心在这之后做，连接器不管。

查询请求：

```text
POST https://open.feishu.cn/open-apis/bitable/v1/apps/<appToken>/tables/<tableId>/records/search?page_size=<limit>
请求体 = { field_names: [每个配置的列的飞书列名，按设置里的顺序], filter? }    没有 where 时不带 filter
filter = { conjunction: "and", conditions: [...], children? }
equals  → { field_name, operator: "is", value: [字符串] }                数字列也是字符串，比如 ["30"]
on      → { field_name, operator: "is", value: ["ExactDate", "<毫秒数>"] }
before  → { field_name, operator: "isLess", value: ["ExactDate", "<毫秒数>"] }
from    → 不进 conditions，进 children：{ conjunction: "or", conditions: [同一天的 is, 同一天的 isGreater] }
```

- `page_size` 在地址里，不在请求体里；放错了飞书按默认 20 行一页。
- 毫秒数是那一天 UTC 中午 12 点的时刻，写成字符串。飞书按表格时区把它归到当天零点。
- `conditions` 和 `children` 里的顺序都跟 `where`；每个 `from` 一组，没有 `from` 就不带 `children`。
- 飞书的 `isGreater` 严格晚于那天零点，单用会漏掉零点整的行，所以 `from` 是两个条件的「或」（evidence.md P3）。

整个 `execute` 的时限是 10 秒，换令牌和重发都算在里面。出错时抛的 `Error`，`message` 就是上面或第 7 节的原因词，后面可以接一个空格和飞书的错误码数字，不带别的内容，也就是匹配 `^feishu_[a-z_]+( \d+)?$`。

### 5. 写怎么执行
`execute` 收到新增工具时：前两步同上；然后调 `tx.enqueue({ system: "feishu", operation: "bitable.create", payload: { table: T, fields: 输入里给了的列, enqueued_at: now() 的毫秒数 } })`，返回 `{ data: 输出 }`。这一步不调飞书。

`deliver` 收到发件箱消息时：

1. `message.tenantId` 不等于设置的 `tenantId`，或 `operation` 不是 `bitable.create`，或 `payload.table` 不是现在配置里标了可写的表，或 `payload.fields` 不合现在的配置（`enqueued_at` 不是数字也算）：结果 `rejected`，原因依次是 `feishu_wrong_tenant`、`feishu_unknown_operation`、`feishu_unknown_table`、`feishu_invalid_input`，不发请求。`now()` 减 `enqueued_at` 超过 1 小时：结果 `rejected`、原因 `feishu_outcome_unknown`，不发请求。飞书的防重只实测到 1 小时（evidence.md P3，决策卡 D12）。
2. 取令牌，调新增记录接口：`POST https://open.feishu.cn/open-apis/bitable/v1/apps/<appToken>/tables/<tableId>/records?client_token=<值>`，请求体 `{ fields: { <飞书列名>: 值 } }`。`client_token` 是 `message.idempotencyKey`，原样传。文本和单选发字符串，数字发数字，日期翻成毫秒时间戳的数字（飞书不收日期字符串，evidence.md P3）。
3. 请求体里的列按设置里 `fields` 的顺序排，不按 `payload.fields` 的键序。原因：同一条消息在服务里投递和后台从数据库读出来投递，`payload` 的键序不一样（research/jsonb-key-order.mjs）。
4. 从请求发出起算，时限取 15 秒和 `o.deadline` 里更早的那个；`o.signal` 中止时请求跟着中止。
5. 按第 7 节把飞书的应答翻成结果。成功时 `{ kind: "delivered", response: { record_id, log_id } }`，`log_id` 是响应头 `x-tt-logid` 的值，没有就不带这个键；失败和重复提交时的 `log_id` 也取这个响应头，不取响应体里的。

同一个进程里，对同一个 `appToken` 的新增请求一次只发一个，后来的排队等前一个结束；不同 `appToken` 之间不排队。排队时只受 `o.deadline` 和 `o.signal` 管：到了 `o.deadline` 或 `o.signal` 中止，这一条离队、不发请求，结果 `retryable`、原因 `feishu_unreachable`。

连接器发的每个请求都带 `redirect: "error"`：Node 的 `fetch` 默认跟着重定向重发请求体，密钥会跟着出去。

### 6. 令牌
- 换令牌：`POST https://accounts.feishu.cn/oauth/v3/token`，请求体用表单格式，带应用编号、密钥和 `grant_type=client_credentials`；时限 5 秒。实测能换到（evidence.md P1）。业务接口都发到 `https://open.feishu.cn`。两个地址写死。
- 令牌和它的到期时刻存在内存里，每个进程自己一份。到期时刻按应答里的有效期算；离到期不到 5 分钟、或还没有令牌时，下次用之前重新换。同一时刻最多只有一个换令牌的请求在路上，别的调用等它的结果。飞书每次换都发一个新令牌（evidence.md P1），所以换到新令牌后，已经带着旧令牌发出去的请求不取消、不重发，只有飞书明说令牌无效时才按下一条处理。
- 业务请求被飞书告知令牌无效（99991663）：缓存里还是这个请求用的那个令牌时才丢掉它（别的请求已经换过就不丢），取一次令牌，把这个业务请求重发一次；再不行就按第 7 节处理，不再重发。
- 换令牌失败：读抛错 `feishu_auth_failed`；写的结果是 `retryable`，原因 `feishu_auth_failed`。失败的结果不留着：下一次调用重新换。

### 7. 飞书的应答怎么分
先看能不能读出响应体里的 `code`，读得出就只看 `code`，不看 HTTP 状态码。

| 情形 | 读 | 写 |
|---|---|---|
| `code` 是 0 | 成功 | `delivered` |
| 新增时 1254608（重复提交） | 不会出现，归「其它」 | `delivered`，`response` 是 `{ duplicate: true, log_id? }`，没有 `record_id` |
| 频控 99991400；1254290、1254291、1254607；1255040；读不出 `code` 且 HTTP 是 429 或 5xx | 抛错 `feishu_busy` | `retryable`，原因 `feishu_busy` |
| 请求超时、连接失败、被中止 | 抛错 `feishu_unreachable` | `retryable`，原因 `feishu_unreachable` |
| 月调用量用完 99991403 | 抛错 `feishu_quota_exceeded` | `rejected`，原因 `feishu_quota_exceeded` |
| 令牌或应用权限 99991663（已重换过一次）、99991672；表格权限 1254302、1254304 | 抛错 `feishu_forbidden` | `rejected`，原因 `feishu_forbidden` |
| 其它 `code`，或读不出 `code` 的其它情形 | 抛错 `feishu_rejected` | `rejected`，原因 `feishu_rejected` |

写失败时 `response` 是 `{ reason, code?, log_id? }`，只有这三个键，`reason` 是原因词；`message` 也写原因词。核心只把 `response` 存进投递记录，不存 `message`（`packages/core/src/delivery.ts` → `attemptDelivery`）。飞书应答里的 `msg`、`error.message` 和别的内容不放进结果。读的时候不自己重试；写的重试由 Mortise 的发件箱按它现有的间隔和次数做，每次重试的 `client_token` 都是同一个值。

1254608 算已投递是决策卡 D11：实测里收到它时表里都已有这一行（evidence.md P3、P5）。1255006（文档写的是防重值冲突）没实测到过，归「其它 `code`」。

### 迁移和回退
只加不改：不写 `feishu` 这一条的部署不受影响，不用设 `FEISHU_APP_SECRET`。没有数据库迁移，没有存盘格式。回退就是从系统配置文件里删掉 `feishu` 这一条、换回旧版本。回不去的点：发件箱里还有没投递完的飞书消息时删掉这一条，那些消息会一直留着不发（systems-config「代价和已知限制」写过的情形）；先等它们投完或失败再删。改可写表的设置（列的 `column`、`options`、`required`，删列）也一样，先等这张表的消息投完再改：不然重试的请求体和上一次不同，飞书会拒绝，而表里可能已有上一次写的那一行。

## 一直要成立的规矩
- `FEISHU_APP_SECRET` 的值只出现在发往 `https://accounts.feishu.cn/oauth/v3/token` 的请求里；令牌只出现在发往 `https://open.feishu.cn` 的请求的 `Authorization` 头里。两者都不出现在工具结果、投递结果、抛出的错误、日志里。
- 连接器发出的每个请求，地址要么正好是 `https://accounts.feishu.cn/oauth/v3/token`，要么以 `https://open.feishu.cn/open-apis/bitable/v1/apps/` 开头。
- `principal.tenantId` 或 `message.tenantId` 不等于设置的 `tenantId` 时，连接器不发任何请求。
- 同一条发件箱消息的每一次投递，`client_token` 都等于它的 `idempotencyKey`。
- 查询工具返回的行数不超过 `limit`；飞书里匹配的行比返回的多时，结果是报错，不是少返回。
- 飞书应答里的 `msg` 和 `error.message` 不出现在任何工具结果、投递结果和抛出的错误里。
- 同一条发件箱消息、设置没变时，每一次投递发给飞书的请求体字节相同。
- `createFeishuConnector` 和 `checkFeishuSettings` 不发网络请求。
- `packages/core` 的公开导出不变，`packages/connectors/src/index.ts` 的导出不变；connectors 仍然只依赖 core。这一条不写测试，靠现有的分层检查和评审。
- 更新和删除做之前，必须先让连接器提供写之前的那一行（`Connector.preimage`）：没有它时核心不做行归属预检就执行（总参考「以后再说」）。新增碰不到这个缺口。这一条不写测试，评审核对没有加更新或删除工具。

## 防谁和怎么定级
- 保护什么：飞书应用的密钥和令牌，怕泄漏；表格里的数据，怕被没权限的人或别的租户读到；表格，怕被写进重复或没经审批的行。
- 边界：工具的调用方到连接器（输入不可信，包括经 AI 转述的内容）；连接器到飞书（应答当作不可信的数据处理）。权限、审批、防重放在 Mortise 核心；连接器守租户、输入格式、请求发到哪、结果里放什么。
- 防谁：拿着合法身份、想读写权限外的表或别的租户数据的调用者；调用内容里夹带的、想让请求发到别处或把密钥带出来的输入；飞书应答里的内容被原样带给调用方。
- 不防什么：能读进程环境变量或内存的人；有权改系统配置文件的人把别人的表配进来；飞书应用的令牌在飞书那边泄漏；飞书表格的协作者直接在飞书里改数据；飞书返回了格式正确但内容是假的数据；只能看部分行的人从「超过上限报错」和「返回空」推出行规则之外大概有多少行。
- 资源预算：一次读整个 10 秒、一个写请求 15 秒、换令牌 5 秒的时限；一次查询最多 500 行；同一个多维表格的写一次一个。读不重试。
- 定级表：
  - blocker：密钥或令牌出现在结果、报错或日志里；请求发到了写死的两个地址之外；别的租户读到或写进了数据；没经审批的写到了飞书；同一条消息的重试用了不同的防重值；匹配的行超过上限时悄悄少返回。
  - major：该重试的判成失败或反过来；飞书的 `msg` 被带进结果；令牌失效后不会自动换；同一个多维表格并发发了写请求；请求没有时限；设置写错时加载成功或读不出位置；验收写得测不出它要守的行为。
  - 建议：报错词的措辞；工具说明的文字。

## 验收标准
除验收 18、19 外，都用一个假的飞书（传给 `createFeishuConnector` 的 `fetch`）跑，它记下收到的每个请求，按测试的安排应答。下面说的「标准设置」是：

```json
{ "appId": "cli_a1b2c3d4e5f6", "tenantId": "t1", "tables": [
  { "name": "downtime", "appToken": "bascnAAAA1111", "tableId": "tblAAAA1111", "fields": [
    { "name": "asset_id", "column": "设备编号", "type": "text", "filterable": true },
    { "name": "minutes", "column": "停机分钟", "type": "number", "filterable": true },
    { "name": "reason", "column": "原因", "type": "select", "options": ["设备故障", "换型", "待料"] },
    { "name": "started_at", "column": "开始时间", "type": "date", "filterable": true } ] },
  { "name": "work_orders", "appToken": "bascnBBBB2222", "tableId": "tblBBBB2222", "writable": true, "fields": [
    { "name": "asset_id", "column": "设备编号", "type": "text", "required": true },
    { "name": "summary", "column": "工单内容", "type": "text", "required": true },
    { "name": "due", "column": "计划日期", "type": "date" } ] } ] }
```

密钥用 `SENTINEL-secret-9f3a`，假飞书发的令牌用 `t-SENTINEL-token-7c2e`、有效期 7200 秒。「调用者」默认是 `{ tenantId: "t1", userId: "u1", role: "r", via: "test" }`。假飞书里各种列的值照探针 P4 记下的真实形态造：文本是分段的数组 `[{ "text": "…", "type": "text" }]`，数字是数字，单选是选项名的字符串，日期是毫秒数，没值的格子不带键；失败的应答是 `{ code, msg, error: { message, log_id } }`。查询成功是 `{ code: 0, data: { items: [{ record_id, fields }], has_more, total } }`，还有下一页就是 `has_more` 为真；新增成功是 `{ code: 0, data: { record: { record_id, fields } } }`；换令牌成功是 `{ code: 0, access_token, expires_in, token_type: "Bearer" }`。验收里写的原因词，后面都允许接一个空格和飞书的错误码。测试用例名带「feishu-connector 验收 N」。

1. `checkFeishuSettings(标准设置)` 返回空数组；`createFeishuConnector` 用它建出的连接器 `system` 是 `feishu`，`tools()` 的名字（不看顺序）正好是 `feishu_downtime_search`、`feishu_work_orders_search`、`feishu_work_orders_create`，前两个 `effect` 是 `read`，最后一个是 `write`。
   - 建连接器的过程中假飞书没收到请求，换成会记录的全局 `fetch` 也没被调用；`env` 传空对象也不抛错。
   - `packages/server/src/http.ts` → `compileToolRegistry([这个连接器])` 不抛错（工具的 `input` 服务端编得过）。
2. 在标准设置上各做一处改动，`checkFeishuSettings` 都返回至少一个问题，`reason` 和 `path` 如下。同时做「顶层加键 `appSecret`」和「`appId` 改成 `abc`」，两个问题都在返回里。
   - 传 `undefined` 或字符串：`invalid_shape`、空路径。顶层加键 `appSecret`：`unknown_key`、`key` 是 `appSecret`。第 0 张表加键 `baseUrl`：`unknown_key`、路径 `["tables", 0]`。
   - 去掉 `tenantId`：`invalid_shape`、路径 `["tenantId"]`。`appId` 改成 `abc`：`invalid_shape`、`["appId"]`。`tables` 改成空数组：`invalid_shape`、`["tables"]`。
   - 第 1 张表的 `name` 改成 `downtime`（和第 0 张重复）：`invalid_shape`、`["tables", 1, "name"]`。第 0 张表第 1 列的 `name` 改成 `record_id`：`invalid_shape`、`["tables", 0, "fields", 1, "name"]`。第 0 张表第 2 列的 `type` 改成 `user`：`invalid_shape`、`["tables", 0, "fields", 2, "type"]`。
   - 第 0 张表第 2 列去掉 `options`，或把它改成 `["换型", "换型"]`：`invalid_shape`、`["tables", 0, "fields", 2, "options"]`。第 0 张表第 0 列（文本列）加 `options: ["a"]`：`invalid_shape`、`["tables", 0, "fields", 0, "options"]`。第 0 张表第 0 列的 `filterable` 改成 `"yes"`：`invalid_shape`、`["tables", 0, "fields", 0, "filterable"]`。
3. 用内置连接器清单加载一份系统配置文件，里面一条 `{ connector: "feishu", settings: 标准设置, rbac: { roles: { r: { tools: ["feishu_downtime_search"] } } } }`：`loadSystemsConfig` 成功。把角色的 `tools` 改成 `["feishu_nosuch_search"]`，抛错，`message` 里有 `unknown_tool`。`createRuntimeSystems` 带这份文件、`env` 是空对象时抛错，`message` 里有 `missing_env`、`FEISHU_APP_SECRET`。
4. 假飞书对查询应答两条记录：第一条四列都有值，其中「设备编号」是两段 `BG-` 和 `01`；第二条只有「设备编号」有值。调 `feishu_downtime_search`、参数 `{}`，返回 `{ data }`，`data` 是两个对象的数组。
   - 第一个是 `{ record_id, asset_id, minutes, reason, started_at }`，其中 `asset_id` 是 `BG-01`，`started_at` 是 `YYYY-MM-DDTHH:mm:ss.sssZ` 的字符串且等于那个毫秒时间戳对应的时刻；第二个除 `record_id`、`asset_id` 外三列都是 `null`。
   - 假飞书收到的查询请求：方法 POST，地址正好是 `https://open.feishu.cn/open-apis/bitable/v1/apps/bascnAAAA1111/tables/tblAAAA1111/records/search?page_size=100`；请求体深度等于 `{ "field_names": ["设备编号", "停机分钟", "原因", "开始时间"] }`，没有 `filter`、没有 `page_size`。
   - 「原因」那一格假飞书返回 `不在清单里` 时，照样返回这个字符串，不报错。
5. 调查询、参数 `{ where: [{ field: "asset_id", equals: "BG-01" }, { field: "minutes", equals: "30" }, { field: "started_at", from: "2026-11-30", before: "2026-12-02" }], limit: 20 }`：假飞书收到的请求地址以 `/records/search?page_size=20` 结尾，请求体的 `filter` 深度等于下面这个对象。

   ```json
   { "conjunction": "and",
     "conditions": [
       { "field_name": "设备编号", "operator": "is", "value": ["BG-01"] },
       { "field_name": "停机分钟", "operator": "is", "value": ["30"] },
       { "field_name": "开始时间", "operator": "isLess", "value": ["ExactDate", "1796212800000"] } ],
     "children": [
       { "conjunction": "or", "conditions": [
         { "field_name": "开始时间", "operator": "is", "value": ["ExactDate", "1796040000000"] },
         { "field_name": "开始时间", "operator": "isGreater", "value": ["ExactDate", "1796040000000"] } ] } ] }
   ```

   - 参数 `{ where: [{ field: "started_at", on: "2026-12-01" }] }`：`filter` 深度等于 `{ "conjunction": "and", "conditions": [{ "field_name": "开始时间", "operator": "is", "value": ["ExactDate", "1796126400000"] }] }`，没有 `children`。
   - 把标准设置里 `reason` 也标成 `filterable` 以后，参数 `{ where: [{ field: "reason", equals: "换型" }] }`：条件是 `{ "field_name": "原因", "operator": "is", "value": ["换型"] }`。
6. 下面每种查询参数都抛错，`message` 正好是 `feishu_invalid_input`，假飞书没收到查询请求。
   - 整体：多一个键 `page`；`limit` 是 0、501、1.5；`where` 有 9 条。
   - 条件：`field` 是没配置的列名；只有 `field` 没有别的键；多一个键 `after`；`field` 是没标 `filterable` 的 `reason`（`equals: "换型"`）；对 `minutes` 写 `equals: "x"`；对 `started_at` 写 `equals`；对 `asset_id` 写 `on`；对 `started_at` 同时写 `on` 和 `from`；日期写成 `2026/12/01`、`2026-02-30`。
   - 把 `reason` 也标成 `filterable` 以后，对它写 `equals: "没有这个选项"`，同样抛错、不发请求。
   - 另外，假飞书的应答说还有下一页时，抛错，`message` 正好是 `feishu_too_many_rows`；假飞书在「停机分钟」那一格返回字符串 `abc` 时，抛错，`message` 正好是 `feishu_bad_value`。
   - 假飞书对查询应答失败、`msg` 是 `SENTINEL-msg-4d1b`、`error.message` 是 `SENTINEL-detail-8e2c` 时：抛出的错误 `message` 匹配 `^feishu_[a-z_]+( \d+)?$`，两个哨兵都不在 `message` 和 `stack` 里。
7. 调用者的 `tenantId` 是 `t2` 时，调查询和调新增都抛错，`message` 是 `feishu_wrong_tenant`；`deliver` 一条 `tenantId` 是 `t2` 的消息，结果是 `rejected`、`message` 是 `feishu_wrong_tenant`。三种情形假飞书都没收到任何请求，换令牌的也没有。
8. 用真的核心（`packages/core/test/pglite.ts` 的做法）把这个连接器和下面的权限配置绑在一起：角色 `r` 能用 `feishu_downtime_search`，行规则是 `asset_id` 等于 `BG-01`，抹掉 `reason`。假飞书应答三行，`asset_id` 依次是 `BG-01`、`DA-02`、`BG-01`。经治理入口调查询，结果是 `ok`，`data` 有两行，都是 `BG-01`，两行都没有 `reason` 这个键。再经治理入口调查询、参数 `{ where: [{ field: "reason", equals: "设备故障" }] }`：结果不是 `ok`，假飞书没多收到查询请求（`reason` 没标 `filterable`，被抹的人不能拿它当条件）。
9. 调 `feishu_work_orders_create`、参数 `{ asset_id: "BG-01", summary: "更换劈刀" }`（`tx` 用一个记录 `enqueue` 的假事务）：`enqueue` 正好被调用一次，参数是 `{ system: "feishu", operation: "bitable.create", payload: { table: "work_orders", fields: { asset_id: "BG-01", summary: "更换劈刀" }, enqueued_at: T } }`，`T` 是传进去的 `now()` 的值；返回的 `data` 是 `{ asset_id: "BG-01", summary: "更换劈刀", due: null }`；假飞书没收到任何请求。
   - 下面每种参数都抛错 `feishu_invalid_input`，`enqueue` 没被调用：缺 `summary`；`summary` 是 `null`；`due` 是 `null`；`summary` 是空字符串；多一个键 `status`；`due` 写成 `2026-12-05`（不是完整的时刻）；`asset_id` 是数字。
   - `feishu_downtime_create` 这个工具不存在：调它抛错（什么错不限），`enqueue` 没被调用。
   - 把标准设置的 `downtime` 表也标成可写以后：调 `feishu_downtime_create`、`reason` 写 `没有这个选项`，抛错 `feishu_invalid_input`，`enqueue` 没被调用；`reason` 写 `换型`，`enqueue` 被调用一次。
10. `deliver` 一条消息 `{ outboxId: "o1", tenantId: "t1", system: "feishu", operation: "bitable.create", payload: { table: "work_orders", fields: { asset_id: "BG-01", summary: "更换劈刀", due: "2026-12-05T00:00:00.000Z" }, enqueued_at: T }, idempotencyKey: "3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b", attempt: 1 }`，假飞书应答成功、记录编号 `recXYZ`、响应头 `x-tt-logid: L1`：结果是 `{ kind: "delivered", response: { record_id: "recXYZ", log_id: "L1" } }`。
    - 假飞书收到的新增请求：方法 POST，地址正好是 `https://open.feishu.cn/open-apis/bitable/v1/apps/bascnBBBB2222/tables/tblBBBB2222/records?client_token=3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b`。
    - 请求体深度等于 `{ "fields": { "设备编号": "BG-01", "工单内容": "更换劈刀", "计划日期": 1796428800000 } }`。
11. 对验收 10 的消息，假飞书依次给下面每种应答（都带响应头 `x-tt-logid: L1`），`deliver` 的结果各是：
    - `code` 99991400（HTTP 429）、1254290、1254291、1254607、1255040（HTTP 504）、HTTP 502 且响应体不是 JSON：`retryable`、原因 `feishu_busy`。应答是 HTTP 200、`code` 1254290 时仍是 `retryable`（看 `code` 不看状态码）。
    - 假飞书不应答直到超时、或直接断开连接：`retryable`、`feishu_unreachable`。
    - `code` 99991403（HTTP 429）：`rejected`、`feishu_quota_exceeded`。`code` 99991672、1254302：`rejected`、`feishu_forbidden`。`code` 1254045、HTTP 200 且响应体是空对象：`rejected`、`feishu_rejected`。
    - `code` 1254608（HTTP 403）：结果正好是 `{ kind: "delivered", response: { duplicate: true, log_id: "L1" } }`。`code` 1255006（HTTP 400）：`rejected`、`feishu_rejected`、`response.code` 是 1255006。
    - 每种失败的结果里，`message` 和 `response.reason` 都正好是上面的原因词，`response` 只有 `reason`、`code`、`log_id` 三种键。假飞书应答的 `msg` 写成 `SENTINEL-msg-4d1b`、`error.message` 写成 `SENTINEL-detail-8e2c`，它们不出现在任何结果里。
    - 消息的 `operation` 改成 `bitable.update`、`payload.table` 改成 `downtime`、`payload.fields` 多一个没配置的列、去掉 `enqueued_at`，结果依次是 `rejected` 加 `feishu_unknown_operation`、`feishu_unknown_table`、`feishu_invalid_input`、`feishu_invalid_input`，假飞书都没收到新增请求。
    - `now()` 比 `enqueued_at` 晚 3,600,001 毫秒：`rejected`、`feishu_outcome_unknown`，假飞书没收到任何请求；正好晚 3,600,000 毫秒：照常发出。
12. 对同一条消息连续 `deliver` 三次（`attempt` 是 1、2、3），假飞书前两次应答 1254607、第三次成功：三次新增请求的地址和请求体字节完全相同，第三次的结果是 `delivered`。第 1 次的 `payload.fields` 键序是 `asset_id, due, summary`，后两次是 `due, summary, asset_id`（从数据库读回来的顺序）。
    - 读这一侧：查询时假飞书应答 1254607，抛错 `feishu_busy 1254607` 或 `feishu_busy`，假飞书只收到一次查询请求（读不重试）；应答 99991403 抛 `feishu_quota_exceeded`；应答 1254302 抛 `feishu_forbidden`；超时抛 `feishu_unreachable`。
13. 连续调两次查询：假飞书只收到一次换令牌的请求，地址是 `https://accounts.feishu.cn/oauth/v3/token`，请求体里有应用编号、密钥和 `client_credentials`；两次查询请求的 `Authorization` 头都是 `Bearer t-SENTINEL-token-7c2e`。把 `now` 往后拨 6,901 秒（离到期不到 5 分钟）再调一次查询，假飞书收到第二次换令牌的请求。同时发起 5 个查询、此前没有令牌时，假飞书只收到一次换令牌的请求。
14. 假飞书对第一次查询应答 99991663，之后发一个新令牌 `t-SENTINEL-token-new`，对带新令牌的查询应答成功：这次调用成功，假飞书共收到两次换令牌、两次查询，第二次查询带的是新令牌。
    - 假飞书对新令牌的查询也应答 99991663 时：抛错 `feishu_forbidden`，查询请求总共两次，不再多发。
    - 两个查询同时在路上、都收到 99991663 时：换令牌的请求总共两次（第一次取 1 次，失效后 1 次），不是三次。
    - 换令牌的应答是失败（`code` 非 0 或 HTTP 500）时：查询抛 `feishu_auth_failed`；`deliver` 的结果是 `retryable`、`feishu_auth_failed`，假飞书没收到新增请求。之后假飞书恢复，再调一次查询：成功，假飞书又收到一次换令牌的请求。
15. 把验收 4、6、10、11、12、14 里每一次调用的返回值、抛出的错误（`message` 和 `stack`）、`deliver` 的结果序列化成文本，再加上这些调用期间写到标准输出和标准错误的全部内容：里面都没有 `SENTINEL-secret-9f3a`，没有 `t-SENTINEL-token`。
    - 假飞书收到的全部请求里：带密钥的只有发往 `https://accounts.feishu.cn/oauth/v3/token` 的；令牌只出现在 `Authorization` 头里，地址和请求体里没有；每个请求的地址都以 `https://accounts.feishu.cn/oauth/v3/token` 或 `https://open.feishu.cn/open-apis/bitable/v1/apps/` 开头；每个请求的 `redirect` 都是 `"error"`。
    - 查询条件的 `equals`、新增的列值写成 `https://evil.example/x` 或 `../../auth` 时，发出的请求地址和验收 4、10 的一样。
16. 假飞书对新增请求先不应答。同时 `deliver` 两条都写 `work_orders` 的消息：假飞书此刻只收到一个新增请求；放行第一个之后才收到第二个。
    - 把标准设置再加一张可写的表、`appToken` 也是 `bascnBBBB2222`、`tableId` 不同，同时 `deliver` 一条写 `work_orders`、一条写这张表的消息：同样一次只收到一个。
    - 再加一张可写的表、`appToken` 不同，同时 `deliver` 一条写 `work_orders`、一条写它的消息：假飞书同时收到两个新增请求。
17. 假飞书对查询一直不应答：调用在 10 秒时限到了以后抛错 `feishu_unreachable`（用假计时器）。换令牌拖 4 秒才应答、查询一直不应答时，也是从调用起 10 秒抛错，不是 14 秒。
    - 假飞书对新增一直不应答、`o.deadline` 是 3 秒后：`deliver` 在 3 秒时得到 `retryable`；`o.signal` 在 1 秒时中止：`deliver` 在那时得到 `retryable`，假飞书那边的请求收到了中止。
    - 排队中的消息：前一条占着 4 秒、后一条的 `o.deadline` 是 3 秒后，后一条在 3 秒时得到 `retryable`，假飞书没收到它的新增请求。后一条的 `o.signal` 在 1 秒时中止：它在那时得到 `retryable`，前一条结束后假飞书也没收到它的请求。
    - 排队不吃掉请求自己的 15 秒：前一条占着 14 秒、后一条的 `o.deadline` 是 60 秒后，后一条发出去以后假飞书不应答，它在发出后 15 秒（总共 29 秒）得到 `retryable`。
18. 用真的核心走完整的一轮：角色 `requester` 能用 `feishu_work_orders_create` 且这个工具要审批，角色 `reviewer` 是审批人。
    - `requester` 调新增，结果是 `pending`，此刻假飞书没收到新增请求；`requester` 自己去批，被拒绝。
    - `reviewer` 批准后，假飞书仍然没收到新增请求（批准只改审批单）。`requester` 用同样的参数再调一次：结果是 `ok`，返回的 `writes[0]` 状态是 `delivered`、带飞书的记录编号，假飞书正好收到一个新增请求。
    - `reviewer` 拒绝的那一单：`requester` 再调一次，结果是拒绝、原因 `approval_denied`，假飞书始终没收到新增请求。
19. （live）用 owner 的飞书应用和「Mortise 试验」多维表格（表和列见 evidence.md 探针一节）真跑一遍，查询直接调连接器。
    - 查停机记录表拿到行。`limit` 设成比表里行数少 1，报错；设成等于行数，成功（验证 `page_size` 放对了位置）。
    - 带条件各查一次、结果和表里对得上：`from` 加 `before`、数字列的 `equals`、单选列的 `equals`。
    - 提一条保养工单、批准、再调一次，飞书表格里出现正好一行；拿同一条消息直接再调一次 `deliver`，表格里还是一行。
    - 应用没有删除权限，测试写的那一行由 owner 手删。

## 开放问题
- 月调用量上限未查

## 修订记录
- 2026-12-05 · 接口第 2 节 · 写明三个函数不抛错（收紧）；多处压缩措辞守字数上限，不改要求 · ee42be2
