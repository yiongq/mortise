# 飞书多维表格（Bitable v1）记录读写接口调研

调研日期：2026-12-04。范围：open.feishu.cn（国内版飞书），bitable v1 的记录、字段接口。

## 0. 取数方式与来源

飞书文档页是前端渲染，直接抓 HTML 拿不到正文。每个文档页在 `<head>` 里带一个纯 Markdown 版本（`<link rel="alternate" type="text/markdown">`，网址后加 `.md`），本文引文都取自这些 `.md`，与网页同源。另核对了官方 SDK 仓库 `larksuite/oapi-sdk-go`（分支 `v3_main`，`service/bitable/v1/model.go` 最近一次提交 2026-07-31）。`larksuite/oapi-sdk-nodejs` 的 GitHub 默认分支停在 2022 年，没有 bitable 接口定义可查，Node SDK 未核对。

文中 `[X]` 是来源代号，链接如下。只有 [L]、[G] 两页带「历史接口，已不推荐」字样，其余接口页没有这类标注。

| 代号 | 页面 |
|---|---|
| C | [新增记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/create?lang=zh-CN) |
| BC | [新增多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_create?lang=zh-CN) |
| S | [查询记录](https://open.feishu.cn/document/docs/bitable-v1/app-table-record/search?lang=zh-CN) |
| BG | [批量获取记录](https://open.feishu.cn/document/docs/bitable-v1/app-table-record/batch_get?lang=zh-CN) |
| L | [列出记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/list?lang=zh-CN) |
| G | [检索记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/get?lang=zh-CN) |
| U | [更新记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/update?lang=zh-CN) |
| BU | [更新多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_update?lang=zh-CN) |
| F | [列出字段](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/list?lang=zh-CN) |
| T | [列出数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/list?lang=zh-CN) |
| FC | [新增字段](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/create?lang=zh-CN) |
| FG | [记录筛选参数填写说明](https://open.feishu.cn/document/docs/bitable-v1/app-table-record/record-filter-guide?lang=zh-CN) |
| DS | [多维表格记录数据结构](https://open.feishu.cn/document/docs/bitable-v1/app-table-record/bitable-record-data-structure-overview?lang=zh-CN) |
| OV | [多维表格概述](https://open.feishu.cn/document/server-docs/docs/bitable-v1/bitable-overview?lang=zh-CN) |
| FAQ | [多维表格常见问题](https://open.feishu.cn/document/docs/bitable-v1/faq?lang=zh-CN) |
| ADV | [高级权限概述](https://open.feishu.cn/document/server-docs/docs/bitable-v1/advanced-permission/advanced-permission-guide?lang=zh-CN) |
| PERM | [如何为应用开通云文档相关资源的权限](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app?lang=zh-CN) |
| DOCFAQ | [云文档常见问题](https://open.feishu.cn/document/server-docs/docs/faq?lang=zh-CN) |
| TOK | [如何选择使用不同类型的 Token](https://open.feishu.cn/document/faq/trouble-shooting/how-to-choose-which-type-of-token-to-use?lang=zh-CN) |
| WIKI | [获取知识空间节点信息](https://open.feishu.cn/document/server-docs/docs/wiki-v2/space-node/get_node?lang=zh-CN) |
| FREQ | [频控策略](https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control?lang=zh-CN) |
| TASK | [任务概述（幂等调用一节，仅作对照）](https://open.feishu.cn/document/task-v2/overview) |
| SDK | [oapi-sdk-go bitable/v1/model.go](https://github.com/larksuite/oapi-sdk-go/blob/v3_main/service/bitable/v1/model.go) |
| CLI | [larksuite/cli issue 2758](https://github.com/larksuite/cli/issues/2758)、[record_ops.go](https://github.com/larksuite/cli/blob/main/shortcuts/base/record_ops.go) |

## 1. 接口一览

以下接口都写明「支持的应用类型：Custom App、Store App」，访问凭证都是 `tenant_access_token` 或 `user_access_token` 二选一。路径前缀统一为 `https://open.feishu.cn/open-apis/bitable/v1/apps/:app_token`。

| 用途 | 方法与路径（前缀之后） | 状态 | 单次上限 | 频率 | 权限（任一即可） |
|---|---|---|---|---|---|
| 新增记录 | POST `/tables/:table_id/records` | 现行 | 1 条 | 50 次/秒 | `base:record:create`、`bitable:app` |
| 新增多条 | POST `/tables/:table_id/records/batch_create` | 现行 | 1,000 条 | 50 次/秒 | `base:record:create`、`bitable:app` |
| 查询记录 | POST `/tables/:table_id/records/search` | 现行，推荐 | `page_size` ≤ 500 | 20 次/秒 | `base:record:retrieve`、`bitable:app`、`bitable:app:readonly` |
| 批量获取 | POST `/tables/:table_id/records/batch_get` | 现行，替代检索记录 | 100 条 | 20 次/秒 | `base:record:read`、`bitable:app`、`bitable:app:readonly` |
| 列出记录 | GET `/tables/:table_id/records` | 历史，不推荐 | `page_size` ≤ 500 | 20 次/秒 | `bitable:app`、`bitable:app:readonly` |
| 检索记录 | GET `/tables/:table_id/records/:record_id` | 历史，不推荐 | 1 条 | 20 次/秒 | `bitable:app`、`bitable:app:readonly` |
| 更新记录 | PUT `/tables/:table_id/records/:record_id` | 现行 | 1 条 | 50 次/秒 | `base:record:update`、`bitable:app` |
| 更新多条 | POST `/tables/:table_id/records/batch_update` | 现行 | 1,000 条 | 50 次/秒 | `base:record:update`、`bitable:app` |
| 列出字段 | GET `/tables/:table_id/fields` | 现行 | `page_size` ≤ 100 | 20 次/秒 | `base:field:read`、`bitable:app`、`bitable:app:readonly` |
| 列出数据表 | GET `/tables` | 现行 | `page_size` ≤ 100 | 20 次/秒 | `base:table:read`、`bitable:app`、`bitable:app:readonly` |

来源：各页「请求」表。原话示例：新增记录页「接口频率限制 | 50 次/秒」「权限要求…开启任一权限即可 | 新增记录(base:record:create)、查看、评论、编辑和管理多维表格(bitable:app)」[C]。请求头：`Authorization: Bearer <access_token>`，带请求体的接口还要 `Content-Type: application/json; charset=utf-8`（「固定值」）[C]。

## 2. 新增记录

### 2.1 请求

- `POST https://open.feishu.cn/open-apis/bitable/v1/apps/:app_token/tables/:table_id/records`，来源 [C]。
- 前提：调用身份已有多维表格的编辑等文档权限。原话「否则接口将返回 HTTP 403 或 400 状态码」[C]。
- 限制：原话「从其它数据源同步的数据表，不支持对记录进行增加、删除、和修改操作」[C]。

### 2.2 路径参数与 app_token 来源

- `table_id`：长度 0～50 字符。可从多维表格 URL 取，也可调「列出数据表」`GET /apps/:app_token/tables` 取 [C][T]。
- `app_token` 因多维表格形态而异 [C]：
  - URL 以 `feishu.cn/base` 开头：取 URL 里的 token。
  - URL 以 `feishu.cn/wiki` 开头（放在知识库里）：原话「你需调用知识库相关获取知识空间节点信息接口获取多维表格的 app_token。当 `obj_type` 的值为 `bitable` 时，`obj_token` 字段的值才是多维表格的 `app_token`」。
- 获取知识空间节点信息：`GET https://open.feishu.cn/open-apis/wiki/v2/spaces/get_node?token=<wiki 节点 token>`，权限 `wiki:node:read`、`wiki:wiki`、`wiki:wiki:readonly` 任一，频率「100 次/分钟」，要求调用身份有节点阅读权限 [WIKI]。`obj_type` 不传时默认按 `wiki` 查询 [WIKI]。
- 文档内嵌的多维表格：`app_token` 与 `table_id` 用 `_` 连在一起（`bitable.token` 字段，或电子表格 `blockToken` 字段）[OV]。

### 2.3 查询参数

| 参数 | 说明与原话 | 来源 |
|---|---|---|
| `user_id_type` | 可选 `open_id`（默认）、`union_id`、`user_id`。取 `user_id` 时需 `contact:user.employee_id:readonly`。作用于人员字段写入和返回里的 `id` 类型：「类型需要与 user_id_type 指定的类型一致」 | [C] |
| `client_token` | 见 2.3.1 | [C][BC] |
| `ignore_consistency_check` | boolean，默认 false。原话「默认为 false，即在进行读写操作时，系统将确保读取到的数据和写入的数据是一致的」；true 时「提高性能，但可能会导致某些节点的数据不同步，出现暂时不一致」 | [C] |

#### 2.3.1 client_token（幂等）

文档写明的部分：

- 位置是查询参数，非必填。原话「格式为标准的 uuidv4，操作的唯一标识，用于幂等的进行更新操作。此值为空表示将发起一次新的请求，此值非空表示幂等的进行更新操作」，示例值 `fe599b60-450f-46ff-b2ef-9f6675625b97` [C]。
- 格式不合法：HTTP 400，错误码 1254037，原话「幂等键格式错误，需要传入 uuidv4 格式」[C]。
- 冲突：HTTP 400，错误码 1255006，原话「Client token conflict, please generate a new client token and try again」，排查建议「幂等键冲突，需要重新随机生成一个幂等键」[C]。
- 重复提交：HTTP 403，错误码 1254608，原话「基于同一个多维表格版本重复提交了更新请求，常见于并发或时间间隔极短的请求」，建议「稍后重试」[C]。新增多条记录页和新增字段页的同一错误码多了括号说明「（传入了相同的 client_token）」[BC][FC]。
- 新增多条记录同样有这个 `client_token` 查询参数，措辞一字不差 [BC]。

文档没写的部分（均标未核实，见第 10 节）：

- 有效时间窗：查了 [C][BC][BU][U][FC]、[OV]、[FAQ]、[FREQ]，没有任何时长描述。
- 同一 `client_token` 重复请求时的返回：是回放第一次的 `record_id`，还是报 1255006，还是 1254608，文档没有写明各自的触发条件。
- 同一 `client_token` 配不同请求体的行为，以及第一次请求失败后该 token 是否被占用，均未写。
- 对照（不得外推到 Bitable）：飞书任务 v2 的 `client_token` 有完整说明，含「如果接口实际成功了，幂等行为会保持5分钟」和「如果接口实际失败了，同一个client_token立刻会被视作全新的token」[TASK]。Bitable 的页面没有这类说明。
- 旁证：官方仓库 `larksuite/cli` 的 issue 2758 里，一位仓库协作者在 2026-09-20 回复「Base 单条记录创建接口目前确实没有提供可供 CLI 使用的幂等 key / client token」。该 issue 讨论的是 CLI 调用的 `base/v3` 路径，不是 v1，见 9.4 [CLI]。

### 2.4 请求体

- `{"fields": {<字段名>: <值>}}`，`fields` 必填，键是字段名（不是 field_id）[C]。字段名对不上返回 1254045，原话「请检查接口中字段名称和多维表格中的字段名称是否完全匹配」，并建议用「列出字段」取名字，因为「根据表格页面的 UI 名称可能会忽略空格、换行或特殊符号等差异」[C]。
- 各类型写入形态 [C]：

| 字段类型 | 写入值 | 原话要点 |
|---|---|---|
| 文本 | string | 「填写字符串格式的值」 |
| 数字 | number | 「填写数字格式的值」 |
| 单选 | 选项名 string | 「对于新的选项值，将会创建一个新的选项」 |
| 多选 | string 数组 | 「对于新的选项值，将会创建一个新的选项」，重复的新选项值会建出多个相同选项 |
| 日期 | number | 「填写毫秒级时间戳」 |
| 复选框 | boolean | 「填写 true 或 false」 |
| 人员 | `[{"id": "ou_xxx"}]` | id 类型须与 `user_id_type` 一致；[DS] 写明「对于记录的写接口，仅支持传入 id 参数」 |
| 超链接 | `{"text": "...", "link": "..."}` | |
| 附件 | `[{"file_token": "..."}]` | 须先用「上传素材」把附件传到该多维表格 |
| 单向/双向关联 | 被关联表的记录 ID 数组，如 `["recHTLvO7x"]` | 「填写被关联表的记录 ID」 |
| 地理位置 | `"116.397755,39.903179"` | 「填写经纬度坐标」 |

### 2.5 返回体

- `data.record.fields`（成功写入的字段）和 `data.record.record_id`；示例里还有一个同值的 `id` 字段 [C]。
- 不带可打开的链接。原话「record_url … 本接口不返回该参数」「shared_url … 本接口不返回该参数」[C]；`created_by`、`created_time`、`last_modified_by`、`last_modified_time` 同样标注「本接口不返回该参数」[C]。
- 拿链接的途径：检索记录（GET）加查询参数 `with_shared_url=true`，原话「控制是否返回该记录的链接，即 record_url 参数」，示例返回 `"record_url": "https://example.feishu.cn/record/..."` [G]。批量获取记录加请求体 `with_shared_url: true` 返回 `shared_url` [BG]。各页对「哪个接口返回哪个链接」的描述互相矛盾，见 3.5。

### 2.6 与实现相关的错误码（新增记录页）

多数业务错误是 **HTTP 200 + 非 0 的 `code`**，调用方必须检查响应体里的 `code`，不能只看 HTTP 状态码 [C]。

| HTTP | code | 含义 |
|---|---|---|
| 200 | 1254003 / 1254040 | `app_token` 错误 / 不存在 |
| 200 | 1254004 / 1254041 | `table_id` 错误 / 不存在 |
| 200 | 1254045 | 字段名称不存在 |
| 400 | 1254015 | 字段类型和值不匹配 |
| 200 | 1254060–1254069、1254072 | 各字段类型转换失败（文本、数字、单选、多选、日期、复选框、人员、关联、超链接、附件、电话） |
| 200 | 1254130 | 格子内容过大 |
| 400 | 1254036 | 多维表格复制中，需等复制完成 |
| 400 / 400 / 403 | 1254037 / 1255006 / 1254608 | 幂等键格式错 / 冲突 / 同版本重复提交 |
| 200 | 1254290 | 请求过快，稍后重试 |
| 200 | 1254291 | 同一数据表并发写冲突，见第 6 节 |
| 400 | 1254607 | 数据未就绪，稍后重试，见第 6 节 |
| 403 | 1254302 / 1254304 | 缺高级权限，见第 7 节 |
| 504 | 1255040 | 请求超时，「进行重试」 |

## 3. 读记录

### 3.1 现行推荐

- 列表类读取：推荐「查询记录」（search，POST）。列出记录（list，GET）页首写「该接口为历史接口，已不推荐使用。你可使用查询记录替代」[L]。
- 单条或按 ID 读取：推荐「批量获取记录」（batch_get，POST）。检索记录（GET `/records/:record_id`）页首写「该接口为历史版本接口，已不推荐使用。你可使用新版批量获取记录接口」[G]。
- 本文所有「现行」判断仅依据这两条页首文字；search、batch_get 页没有任何弃用说明 [S][BG]。

### 3.2 查询记录（search）

- `POST /apps/:app_token/tables/:table_id/records/search`，20 次/秒 [S]。
- 查询参数：`user_id_type`、`page_token`（首次不填）、`page_size`（默认 20，原话「最大值为 500」）[S]。
- 请求体 [S]：
  - `view_id`：可选。原话「当 filter 参数 或 sort 参数不为空时，请求视为对数据表中的全部数据做条件过滤，指定的 view_id 会被忽略」。
  - `field_names`：string 数组，长度 0～200，限定返回哪些字段。
  - `sort`：数组，长度 0～100，元素 `{"field_name": "...", "desc": true|false}`，`desc` 默认 false。
  - `filter`：`{"conjunction": "and"|"or", "conditions": [{"field_name", "operator", "value": [...]}]}`，`conditions` 长度 0～50，`value` 长度 0～10，`field_name` ≤ 1000 字符。
  - `automatic_fields`：默认 false，为 true 时才返回 `created_time`、`last_modified_time`、`created_by`、`last_modified_by`。
- 返回 `data`：`items`（记录数组）、`has_more`、`page_token`（原话「当 has_more 为 true 时，会同时返回新的 page_token，否则不返回 page_token」）、`total`（记录总数）[S]。
- 单页上限：500 行。页首原话「单次最多查询 500 行记录，支持分页获取」[S]。

### 3.3 过滤与排序怎么写

- `operator` 取值 [S][FG]：`is`、`isNot`、`contains`、`doesNotContain`、`isEmpty`、`isNotEmpty`、`isGreater`、`isGreaterEqual`、`isLess`、`isLessEqual`；`like`、`in` 原话「暂未支持」。
- 日期字段 [FG]：原话「日期筛选时，operator 仅支持 is、isEmpty、isNotEmpty、isGreater、isLess 五个值」。值写成 `["ExactDate","1702449755000"]`（毫秒时间戳）或 `["Today"]`、`["Yesterday"]` 等关键字；`ExactDate` 原话「实际筛选时，会被转为文档时区当天的零点」。
- 数值类字段（数字、货币、进度、评分）的 `value` 是数字的字符串形式，如 `["23.4"]`；复选框写 `["true"]`；单选多选写选项名；人员写用户 ID，类型与 `user_id_type` 一致；关联字段写记录 ID；`isEmpty`、`isNotEmpty` 须传 `"value":[]` [FG]。
- 不能过滤的类型：原话「目前暂不支持公式或查找引用的字段类型作为筛选条件」[FG]。
- 嵌套：原话「目前仅支持使用一层 children 参数，不支持再次嵌套使用」，示例是 `{"conjunction":"and","children":[{"conjunction":"or","conditions":[...]}, ...]}` [FG]。search 页的参数表没列 `children`，SDK 的 `FilterInfo` 结构有 `Children` 字段 [S][SDK]。
- 示例（来自 [S]）：

```json
{
  "field_names": ["字段1", "字段2"],
  "sort": [{"field_name": "多行文本", "desc": true}],
  "filter": {"conjunction": "and", "conditions": [
    {"field_name": "职位", "operator": "is", "value": ["初级销售员"]},
    {"field_name": "销售额", "operator": "isGreater", "value": ["10000.0"]}
  ]},
  "automatic_fields": false
}
```

- 统计总数：FAQ 给的办法是 search 不传条件，读返回的 `total` [FAQ]。
- list（历史接口）的 `filter` 是公式字符串（≤ 2000 字符），`sort` 是字符串数组如 `["字段1 DESC","字段2 ASC"]`（≤ 1000 字符），且原话「不支持对带"公式"和"关联字段"的表的使用」，`page_size` 默认 20、最大 500，另有 `text_field_as_array`、`display_formula_ref`、`automatic_fields` [L]。新代码不建议用。

### 3.4 批量获取记录（batch_get）

- `POST /apps/:app_token/tables/:table_id/records/batch_get`，20 次/秒，权限 `base:record:read`、`bitable:app`、`bitable:app:readonly` 任一 [BG]。
- 请求体：`record_ids`（必填，长度 1～100）、`user_id_type`（在请求体里，不是查询参数）、`with_shared_url`（默认 false）、`automatic_fields`（默认 false）[BG]。
- 返回：`records`、`forbidden_record_ids`（原话「禁止访问的记录列表（针对开启了高级权限的多维表格）」）、`absent_record_ids`（不存在的记录）[BG]。

### 3.5 链接字段在各页的描述互相矛盾

| 页面 | 原话 |
|---|---|
| 新增记录 [C] | `record_url`「本接口不返回该参数，查询记录接口将返回该参数」 |
| 新增多条 [BC] | `record_url`「本接口不返回该参数，查询记录接口将返回该参数」，`shared_url`「批量获取记录接口将返回该字段」 |
| 查询记录 [S] | `record_url`「检索记录接口将返回该字段」；`shared_url`「批量获取记录接口将返回该字段」；页内响应示例两个都没出现 |
| 批量获取 [BG] | `shared_url`「记录分享链接」；`record_url`「检索记录接口将返回该字段，本接口不返回」 |
| 检索记录 [G] | 请求参数 `with_shared_url`；响应示例含 `record_url` |

文档里唯一同时有「参数 + 响应示例」的是检索记录（GET，历史接口）的 `record_url`。search 是否真的返回 `record_url`，未核实。

### 3.6 返回里各字段类型的值

下表综合 [DS]（数据结构页）与 [S]、[L]、[G] 的响应示例。「日期是不是毫秒时间戳」：是，[DS] 原话「Unix 时间戳，单位是毫秒」，创建时间、最后更新时间同样。

| 字段 | 读返回的值 | 备注 |
|---|---|---|
| 文本（type 1，`ui_type` Text） | 数组 `[{"text":"...","type":"text"}]`，段类型还有 `mention`（`mentionType` 为 User/Docx/Sheet/Bitable）、`url`（带 `link`） | [DS] 原话「写入时为 string，返回时为 list of object」。search 示例就是数组。list、get 有参数 `text_field_as_array`（默认 false），其示例里多行文本是字符串；search 没有该参数 |
| 条码（type 1，`ui_type` Barcode） | search/[DS] 示例为 `[{"text":"123","type":"text"}]` | list 示例为字符串 `"123"` |
| 数字、进度、货币、评分（type 2） | number，如 `2323.2323`、`0.66`、`3` | [DS] 写 number。list 示例里这几个却是字符串（`"100"`、`"0.66"`），与 search 示例不一致 |
| 单选（3） | 选项名 string | |
| 多选（4） | string 数组 | |
| 日期（5） | number，毫秒时间戳 | 示例 `1690992000000` 折成 UTC+8 恰为当日 0 点，这是推断，文档未明说日期字段的时区 |
| 复选框（7） | boolean | 空值不返回，见 9.3 |
| 人员（11） | 对象数组 `{id, name, en_name, email, avatar_url}` | `id` 类型随 `user_id_type`；`name`、`avatar_url` 等不能通过写接口传入 |
| 群组（23） | 对象数组 `{id, name, avatar_url}` | |
| 电话（13） | string | |
| 超链接（15） | `{"text","link"}` | |
| 附件（17） | 对象数组 `{file_token, name, size, type, url, tmp_url}` | `url`、`tmp_url` 需 access token 鉴权 |
| 单向关联（18）、双向关联（21） | [DS] 与 [S] 示例：`{"link_record_ids": ["rec..."]}` | [L]、[G] 示例却是 `[{"record_ids":[...],"table_id":"...","text":"...","text_arr":[...],"type":"text"}]`，三个页面的形态不一致 |
| 公式（20）、查找引用（19） | [DS]：`{"type": <数据类型编号>, "value": [...]}` | [L] 示例为 `[{"text":"false","type":"text"}]`；list/get 有 `display_formula_ref` 参数改变返回格式 |
| 创建时间、最后更新时间（1001、1002） | number，毫秒时间戳 | |
| 创建人、修改人（1003、1004） | 对象数组（同人员） | |
| 自动编号（1005） | string，如 `"17"` | |
| 地理位置（22） | 对象 `{location, pname, cityname, adname, address, name, full_address}` | |

单元格大小上限：文本类型「单个单元格内容最多 10 万个字符」[DS]。

## 4. 更新记录与批量新增（只报事实）

- 更新记录：`PUT /apps/:app_token/tables/:table_id/records/:record_id`，50 次/秒，权限 `base:record:update`、`bitable:app` 任一 [U]。查询参数只有 `user_id_type`、`ignore_consistency_check`；请求体 `{"fields": {...}}`。原话「更新记录为增量更新，仅更新传入的字段」，置空写 `null` [U]。页面没有 `client_token` 参数 [U]。
- 更新多条记录：`POST /apps/:app_token/tables/:table_id/records/batch_update`，页首原话「单次调用最多更新 1,000 条记录」，请求体 `records` 数组，元素带 `record_id`（原话「该参数必填」）和 `fields` [BU]。查询参数 `user_id_type`、`ignore_consistency_check`，参数表没有 `client_token`；`client_token` 只出现在错误码 1254608 的说明里 [BU]。
- 新增多条记录：`POST /apps/:app_token/tables/:table_id/records/batch_create`，页首原话「单次调用最多新增 1,000 条记录」，请求体 `{"records": [{"fields": {...}}]}`，**有** `client_token` 查询参数（措辞同 2.3.1）和 `ignore_consistency_check`，返回 `data.records[]`（含 `record_id`、`fields`）[BC]。
- 批量原子性：多维表格概述原话「对于接口的批量操作，单次最高为 1,000 条记录，且响应状态是全部成功或者失败，不存在部分成功或失败的结果」[OV]。
- SDK 与文档页不一致：`oapi-sdk-go` 里 `UpdateAppTableRecordReqBuilder` 和 `BatchUpdateAppTableRecordReqBuilder` 都有 `ClientToken(...)` 方法，写入查询参数 `client_token`，注释只有「示例值：」，没有语义说明；新增、批量新增的 `ClientToken` 带有与文档页相同的说明 [SDK]。更新类接口是否真的支持幂等，未核实。
- 新增记录页的错误码 1254104 写「单次添加记录数量超限, 限制500条」，批量新增页同一错误码写「单次调用最多更新 1,000 条记录」，单条页的 500 可能是沿用的旧文字（推断，文档未说明）；批量新增页和概述写的都是 1,000，实现以此为准 [C][BC][OV]。

## 5. 身份与权限

### 5.1 凭证类型与权限范围

- 第 1 节表里所有记录接口、字段接口、数据表接口都写「`tenant_access_token` 或 `user_access_token`」，自建应用（Custom App）和商店应用（Store App）都支持 [C][BC][S][BG][L][G][U][BU][F][T]。
- 权限范围名见第 1 节表。只读连接器用 `bitable:app:readonly` 即可覆盖 search、batch_get、list、get、fields list、tables list；写入需 `base:record:create`（新增）或 `bitable:app`（读写全部）[各页「权限要求」]。
- 响应里的人员等敏感字段需另加通讯录权限，原话「该接口返回体中存在下列敏感字段，仅当开启对应的权限后才会返回」，涉及 `contact:user.base:readonly`、`contact:user.employee_id:readonly`、`contact:contact:access_as_app`、`contact:contact:readonly`、`contact:contact:readonly_as_app` [C][S]。
- 应用权限还要管理员审批。原话「应用权限指企业自建应用或应用商店应用享有调用云文档 API 接口的权限，需要企业管理员审批」[DOCFAQ]。

### 5.2 用应用身份（tenant_access_token）：还要不要把应用加为协作者

要。多维表格概述「鉴权说明」原话「使用 tenant_access_token 访问多维表格资源之前，请确保你的应用已经是多维表格的所有者或者协作者，否则会调用失败」[OV]。另一条路：「通过应用身份创建一篇多维表格，再使用 tenant_access_token 来调用接口」[OV]。

加应用的办法 [PERM][DOCFAQ]：

1. 方式一，直接加：在云文档页面右上方「**...**」→「**...更多**」→「**添加文档应用**」。操作者须是文档所有者、拥有文档「管理」权限的协作者，或知识库管理员。
2. 两个前提，否则搜不到应用：目标应用至少开通一个云文档 API 权限；应用发布版本的可用范围包含该云文档的所有者。
3. 方式二：在开发者后台给应用加「机器人」能力并发布，建一个群并把应用作为机器人拉进去，再在文档的「分享」里邀请该群并设置权限。原话提醒「此处要添加应用作为机器人，而不是添加"自定义机器人"」。
4. 方式三：用用户身份调「增加协作者权限」接口，传应用的 open_id。

知识库里的多维表格：授权方式见 [PERM]「开通知识库权限」一节，写了两层办法。知识库层面，把含机器人的群加为知识库管理员或成员；单个页面层面，把应用或含应用的群加为该节点的协作者（同样有「添加文档应用」入口）。PERM 没有明说知识库里的多维表格只做节点授权是否足够，未核实。

权限不足时的错误：原话「如果你在调用接口时接口返回 91403 错误码，则表示当前调用身份没有云文档的阅读或编辑等权限」[PERM]。

### 5.3 用用户身份（user_access_token）：权限是否跟随该用户

是，文档原话：「user_access_token 代表使用应用的使用者的身份操作 OpenAPI，API 所能操作的数据资源范围受限于用户的身份所能操作的资源范围」[TOK]。新增记录页「前提条件」也要求「当前调用身份（tenant_access_token 或 user_access_token）已有多维表格的编辑等文档权限」[C]。应用权限（5.1）对用户身份同样要申请 [DOCFAQ]。

## 6. 一致性与并发

### 6.1 写后立刻读

未在文档里找到专门的「写后读」章节或保证语句，标未核实（查了 [C][BC][U][BU][S][BG][L][G][F]、[OV]、[FAQ]）。最接近的原话：

- 写接口的 `ignore_consistency_check` 默认 false 时「系统将确保读取到的数据和写入的数据是一致的」；设 true 则「可能会导致某些节点的数据不同步，出现暂时不一致」[C][BC][U][BU]。读接口（search、batch_get、list、get、fields list）没有这个参数 [S][BG][L][G][F]。
- FAQ 第 3 条（针对 NotFound 类错误码）：「如果 ID 对应的资源刚创建完成后出现此类报错，可能是遇到了服务器的主从延迟问题。你可尝试等待几秒之后重试」[FAQ]。文中说的是各类 ID 对应的资源，没有专门说记录。

### 6.2 同一张表并发写

文档有明确说法，错误码 1254291：

- 新增记录页，HTTP 200：「同一个数据表(table) 不支持并发调用写接口，请检查是否存在并发调用写接口。写接口包括：新增、修改、删除记录；新增、修改、删除字段；修改表单；修改视图等」[C]。
- search、批量新增、批量更新、字段列表页的措辞更宽：「在同一个数据表中，并发调用了读写接口或请求过快，出现冲突」，建议「确保没有并发调用多维表格读写相关接口」「在接口与接口之间增加 0.5 或 1 秒的延迟」「在报错中增加重试逻辑」[S][BC][BU][F]。批量获取页把同一错误码名写作 `LockNotObtainedError`，HTTP 400 [BG]。
- 概述：「为保证稳定性，建议对单一多维表格同时只请求一次 API 写操作」[OV]。
- 1254607（HTTP 400，Data not ready）的说明：「多维表格底层对数据表的处理基于版本维度的串行方式，不支持并发」「不建议开发者对单个数据表进行并发请求」；另说资源分配「基于单文档维度」，「并发读取一个文档下的多个数据表也可能导致该文档阻塞」[C][S]。

## 7. 高级权限（行列权限）对接口的影响

文档原话汇总：

- 读：search 与 batch_get 页「注意事项」：「若多维表格开启了高级权限，你需确保调用身份拥有多维表格的可管理权限，否则可能出现调用成功但返回数据为空的情况」[S][BG]。FAQ 第 4 条把「查询记录接口成功，数据返回为空，但实际多维表格存在数据」归因于此：「一般是由于多维表格开通了高级权限，导致调用身份权限不足」[FAQ]。
- 写：新增记录页 403 / 1254302「调用身份缺少多维表格的高级权限」、403 / 1254304「调用身份缺少高级权限。调用身份需拥有多维表格的可管理权限」[C]。
- 字段：1254045「表格是否开启了高级权限但调用身份缺少对应字段的权限」可导致「字段名称不存在」[S]。
- batch_get 返回 `forbidden_record_ids`（禁止访问的记录）[BG]。
- 授权办法：对应用，在多维表格页「...」→「...更多」→「添加文档应用」添加「可管理」权限；或「在多维表格高级权限设置中添加用户或一个包含应用的群组, 给予这个群自定义的读写等权限」[C][S][FAQ]。加应用前须保证应用至少开通一个多维表格 API 权限，否则搜不到 [C]。云文档常见问题补充「如果多维表格开启了高级权限，你需为应用添加多维表格的 可管理 权限，否则仍无法操作多维表格」[DOCFAQ][PERM]。
- 使用限制：原话「在线文档和电子表格中嵌入的多维表格、知识库中的多维表格不支持开启高级权限」[ADV]。
- 开启有延迟：开启高级权限后立即调高级权限接口遇到 `OperationTypeError` 需稍后重试 [ADV]。

文档没有写清的：给调用身份授「自定义角色」（非可管理）后，search 的行列过滤具体按什么规则生效、返回哪些行哪些列，未核实。

## 8. 列出字段（启动时核对列名与类型）

- `GET /apps/:app_token/tables/:table_id/fields`，20 次/秒，权限 `base:field:read`、`bitable:app`、`bitable:app:readonly` 任一 [F]。
- 查询参数：`view_id`、`text_field_as_array`（控制 `description` 返回数组还是字符串）、`page_token`、`page_size`（默认 20，最大 100）[F]。
- 返回 `data`：`items`、`has_more`、`page_token`、`total`。每个 `items[]` 含 `field_id`、`field_name`、`type`、`ui_type`、`is_primary`、`is_hidden`、`description`、`property` [F]。
- `field_name` 原话「名称中的首尾空格将会被去除」[F]。
- `type` 数值：1 文本、2 数字、3 单选、4 多选、5 日期、7 复选框、11 人员、13 电话号码、15 超链接、17 附件、18 单向关联、20 公式、21 双向关联、22 地理位置、23 群组、1001 创建时间、1002 最后更新时间、1003 创建人、1004 修改人、1005 自动编号 [F]。
- `ui_type` 用于区分同一 `type` 下的展示形态：Text、Barcode、Number、Progress、Currency、Rating、SingleSelect、MultiSelect、DateTime、Checkbox、User、GroupChat、Phone、Url、Attachment、SingleLink、Formula、DuplexLink、Location、CreatedTime、ModifiedTime、CreatedUser、ModifiedUser、AutoNumber [F]。例如数字（type 2）下含数字、进度、货币、评分四种。
- `property`：单选多选的 `options[{id,name,color}]`；关联字段的 `table_id`、`table_name`、`multiple`、`back_field_name`；人员的 `multiple`；数字的 `formatter`；日期的 `date_formatter`、`auto_fill` 等 [F]。
- 单表字段上限：概述「字段 | 300，对于公式类型的字段，最多支持 100 个」[OV]。
- 开启高级权限且调用身份无权限时，该接口会返回 403 / 1254302，见 [F] 错误码表。字段列表是否按字段权限裁剪返回，未核实。

## 9. 其他对实现有影响的事实

### 9.1 频控

超限时返回 HTTP 429（部分旧接口为 400），响应体 `code: 99991400`，响应头 `x-ogw-ratelimit-reset`（恢复周期，秒）、`x-ogw-ratelimit-limit`，原话建议「等待 x-ogw-ratelimit-reset 中指定的秒数」再重试 [FREQ]。多维表格另有 1254290（请求过快，HTTP 200）[C]。原话「消息、群组、多维表格暂时不支持提频」[FREQ]。

### 9.2 HTTP 状态与业务错误码

新增记录、列出记录等页的错误码表里，大多数业务错误的 HTTP 状态是 200 [C][L]；同一错误码在不同页的 HTTP 状态可能不同（如 1254291 在 [C] 是 200，在 [BG] 是 400）。解析时以响应体 `code` 为准。

### 9.3 空值字段不返回

FAQ 第 5 条：「如果字段为空值，则查询记录接口不返回数据」，复选框未勾选过时同样不返回，原话「开发者需自行兼容该空值场景」[FAQ]。

### 9.4 另一套 `base/v3` 接口

官方仓库 `larksuite/cli`（飞书官方 CLI）的多维表格命令调用的是 `/open-apis/base/v3/bases/:base_token/tables/:table_id/records`（及 `/records/search`、`/records/batch_create` 等），不是 bitable v1 [CLI]。我在 open.feishu.cn 探测了 `base-v3` 文档路径，均 404，网页搜索也没有找到对应的官方参考页。该套接口是否对企业自建应用开放、是否稳定、有没有 `client_token`，未核实。本文只覆盖 v1。

### 9.5 记录数上限描述不一致

概述写「记录 | 不同租户的最大支持数量不同，开放平台没有额外限制」[OV]；新增记录页错误码 1254103 写「记录数量超限, 限制20,000条」[C]。

## 10. 未核实清单

| 项 | 查了哪些页面 | 现状 |
|---|---|---|
| `client_token` 有效时间窗 | [C][BC][BU][U][FC][OV][FAQ][FREQ]、SDK 注释 | 无任何时长描述 |
| 同 `client_token` 重复请求的返回（回放首次 `record_id` / 1255006 / 1254608） | 同上 | 只有错误码名称，没有触发条件 |
| 同 `client_token` 不同请求体、首次失败后 token 是否占用 | 同上 | 未写 |
| 更新记录、批量更新的 `client_token` 是否生效 | [U][BU]、SDK | 文档参数表没有；SDK 有该方法但无说明 |
| 写后立刻读是否保证读到 | [C][BC][U][BU][S][BG][L][G][F][OV][FAQ] | 无专门说明，只有 `ignore_consistency_check` 的描述和 FAQ 的「主从延迟」 |
| search 是否真的返回 `record_url` | [C][BC][S][BG][G] | 各页描述互相矛盾，search 响应示例里没有 |
| 批量新增响应里记录顺序是否与请求顺序一致 | [BC] | 未写 |
| 关联字段、多行文本、数字在各读接口的实际返回形态 | [DS][S][L][G] | 文档示例互相不一致，未做 live 调用 |
| 日期字段的时区 | [DS][FG] | 只写「文档时区」，未说明具体时区 |
| 授予「自定义角色」后 search 的行列过滤规则；字段列表是否按字段权限裁剪 | [S][BG][ADV][FAQ] | 只写了「可管理」权限能避免返回为空 |
| 知识库里的多维表格，应用只加到节点协作者是否足够（不加知识库成员） | [PERM][WIKI][DOCFAQ] | 只列了授权办法，没写充要条件 |
| `base/v3` 接口的开放范围、稳定性、幂等能力 | open.feishu.cn 探测、网页搜索、`larksuite/cli` 源码与 issue | 开放平台文档站未找到 |
| Node 官方 SDK 的类型定义 | `larksuite/oapi-sdk-nodejs` | GitHub 默认分支停在 2022 年，没有 bitable 定义 |

本次没有任何 live 调用（没有可用的应用凭证），以上均为文档与 SDK 源码层面的结论。
