# 飞书多维表格（Bitable v1）建表、建列、容量与权限调研

调研日期：2026-12-06。范围：open.feishu.cn（国内版），用应用身份（`tenant_access_token`）在已有多维表格里建数据表和列、再写行。只读公开文档，没有任何 live 调用，没有用任何凭证。记录读写接口的结论不重复，见 `docs/features/feishu-connector/research/bitable-records.md` 和 `docs/features/feishu-connector/evidence.md`（下文简称 EV，是仓库内的实测记录，不算一手来源，只在对照时引用）。

## 0. 取数方式与来源

文档页是前端渲染的，在网址后加 `.md` 拿纯 Markdown，本文引文都取自这些 `.md`（全部返回 HTTP 200）。另核对了官方 Go SDK `larksuite/oapi-sdk-go`（分支 `v3_main`）的 `service/bitable/v1/model.go`。飞书帮助中心（HC1、HC2）两页没有 `.md` 版，正文是从页面内嵌的 JSON 里取出的，表格被压平成一串单元格，列与值的对应是按表头顺序推断的，已在用到处标明。

| 代号 | 页面 |
|---|---|
| TC | [新增一个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/create) |
| TB | [新增多个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/batch_create) |
| TL | [列出数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/list) |
| TD | [删除一个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/delete) |
| TBD | [删除多个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/batch_delete) |
| FC | [新增字段](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/create) |
| FL | [列出字段](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/list) |
| FG | [字段编辑指南](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/guide) |
| AC | [创建多维表格](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app/create) |
| AG | [获取多维表格元数据](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app/get) |
| OV | [多维表格概述](https://open.feishu.cn/document/server-docs/docs/bitable-v1/bitable-overview) |
| RC | [新增记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/create) |
| RBD | [删除多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_delete) |
| DS | [多维表格记录数据结构](https://open.feishu.cn/document/docs/bitable-v1/app-table-record/bitable-record-data-structure-overview) |
| FAQ | [多维表格常见问题](https://open.feishu.cn/document/docs/bitable-v1/faq) |
| WIKI | [获取知识空间节点信息](https://open.feishu.cn/document/server-docs/docs/wiki-v2/space-node/get_node) |
| PERM | [如何为应用开通云文档相关资源的权限](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app) |
| DOCFAQ | [云文档常见问题](https://open.feishu.cn/document/server-docs/docs/faq) |
| PMC | [增加协作者权限](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/create) |
| PMT | [转移云文档所有者](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/transfer_owner) |
| ROOT | [获取我的空间（根文件夹）元数据](https://open.feishu.cn/document/ukTMukTMukTM/ugTNzUjL4UzM14CO1MTN/get-root-folder-meta) |
| FREQ | [频控策略](https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control) |
| HC1 | [多维表格付费权益说明](https://www.feishu.cn/hc/zh-CN/articles/487931070605)（帮助中心） |
| HC2 | [多维表格行数扩容](https://www.feishu.cn/hc/zh-CN/articles/389918352455)（帮助中心） |
| SDK | [oapi-sdk-go bitable/v1/model.go](https://github.com/larksuite/oapi-sdk-go/blob/v3_main/service/bitable/v1/model.go) |

所有表格接口都写「支持的应用类型：Custom App、Store App」，凭证 `tenant_access_token` 或 `user_access_token` 二选一 [TC][FC]。路径前缀统一为 `https://open.feishu.cn/open-apis/bitable/v1/apps/:app_token`。

## 1. 新增数据表（POST /tables）

### 1.1 一次能带全部字段：能

- 页首原话「新增一个数据表，支持传入数据表名称、视图名称和字段。」[TC]
- 请求体 `{"table": {"name", "default_view_name", "fields": [...]}}`。`fields` 的元素含 `field_name`（必填）、`type`（必填）、`ui_type`、`property`（`options`、`formatter`、`date_formatter`、`auto_fill` 等）、`description`（含 `disable_sync`、`text`）[TC]。SDK 的 `AppTableCreateHeader` 与此一致：`field_name`、`type`、`ui_type`、`field_id`、`property`、`description`（`field_id` 文档没写，建表时别传）[SDK]。
- `fields` 数组长度：「长度范围：`1` ～ `300`」[TC]。
- 请求体示例里 `fields` 的第一项是 `{"field_name": "索引字段", "type": 1}`，第二项是带 `options` 的单选 [TC]。

### 1.2 第一列（索引列）

- 原话「数据表的第一个字段为索引字段。索引字段仅支持以下类型」：1 多行文本、2 数字、5 日期、13 电话号码、15 超链接、20 公式、22 地理位置 [TC]。单选、多选、复选框、人员等都不能当索引列。
- 所以 `fields[0]` 就是第一列；传了不支持的类型，错误码 1254012，原话「不支持的字段或视图。注意数据表的初始索引字段仅支持以下类型」[TC]。
- 字段编辑指南补充：「索引不能被删除、移动或隐藏」[FG]。
- 不传 `fields` 时索引列叫什么、什么类型：文档没写（见末节）。

### 1.3 default_view_name：可选，但有联动

- 原话「如果传入了 `default_view_name` 字段，则必须传入 `fields` 字段」「如果不传 `default_view_name` 字段，则 `fields` 字段为可选字段」「若 `default_view_name` 字段和 `fields` 字段都不传，将会创建一个仅包含索引字段的空数据表。」[TC]
- 视图名限制：「名称中的首尾空格将会被去除」「名称中不允许包含 [ ] 两个字符」[TC]。
- 视图名为空错误 1254021，无效 1254022 [TC]。

### 1.4 返回

| 字段 | 说明与原话 |
|---|---|
| `table_id` | 「多维表格数据表的 ID」 |
| `default_view_id` | 「该字段仅在请求参数中填写了`default_view_name` 或 `fields` 字段才会返回」 |
| `field_id_list` | 「数据表初始字段的 ID 列表，该字段仅在请求参数中填写了 `fields` 才会返回」 |

来源 [TC]。`field_id_list` 与请求里 `fields` 的顺序是否一一对应，文档没写。响应示例只有 `{"code":0,"msg":"success","data":{"table_id","default_view_id","field_id_list":["fldhr2hBEA"]}}` [TC]。

### 1.5 权限、频控、防重

- 权限，开一项即可：「新增数据表(base:table:create)」「查看、评论、编辑和管理多维表格(bitable:app)」[TC]。
- 频控：「10 次/秒」[TC]。频控口径是「每个 API、每个应用、每个租户」，且「多维表格暂时不支持提频」[FREQ]。
- 防重：没有 `client_token`。[TC] 没有「查询参数」一节，请求只有路径参数 `app_token` 和请求体；SDK 的 `CreateAppTableReqBuilder` 只有 `AppToken`、`Body` 两个方法，没有 `ClientToken` [SDK]。对照：「新增字段」有 `client_token`，原话「格式为标准的 uuidv4，操作的唯一标识，用于幂等的进行更新操作」[FC]，SDK 的 `CreateAppTableFieldReqBuilder` 也有 `ClientToken` [SDK]。

### 1.6 表名

- 长度「`1` ～ `100` 字符」；「名称中的首尾空格将会被默认去除」；「数据表名称不可以包含 `/ \ ? * :  [ ]` 等特殊字符」[TC][TB]。
- `name` 在参数表里必填列写「否」，描述里却写「该字段必填」[TC]，按必填处理。
- 同名表不允许：错误码 1254013，名称 `TableNameDuplicated`，说明「表名重复」[TC][TB]。同名比较是否区分大小写、是否在去空格之后比较，文档没写。
- 该错误码的 HTTP 状态在 [TC] 里是 200，在 [TB] 里是 400，以响应体 `code` 为准（与 EV E9 一致）。

### 1.7 数量上限与相关错误

- 「每个多维表格中，数据表与仪表盘的总数量上限为 100。」[TC][TB]，超限错误码 1254100 `TableExceedLimit` [TC]。
- 字段重名 1254014、字段名无效 1254029、字段名为空 1254028、选项名为空 1254026（后两项见 [FC]）；字段数超限 1254105 `ColumnExceedLimit` [FC]。
- 同一数据表并发写 1254291：「同一个数据表(table) 不支持并发调用写接口」[TC]。建表本身是按表发生的，顺序建表即可。

### 1.8 新增多个数据表（POST /tables/batch_create）：不能带字段

- 页首原话「新增多个数据表，仅可指定数据表名称。」请求体 `{"tables": [{"name": "..."}]}`，返回 `data.table_ids`（只有 id 数组）[TB]。
- 权限、频控与 [TC] 相同：`base:table:create` 或 `bitable:app`，10 次/秒 [TB]。查询参数只有 `user_id_type`，没有 `client_token` [TB]。
- 一次最多建几张：文档没写。
- SDK 的 `BatchCreateAppTableReqBody.Tables` 用的是和单表接口同一个 `ReqTable` 类型，类型上带 `fields`、`default_view_name` [SDK]，但文档写的是「仅可指定数据表名称」。批量接口收到 `fields` 会不会生效，未核实，不要依赖。

## 2. 接口建的新表有没有默认空行或默认列

- 默认列：文档对「带 `fields` 建表」的描述是「数据表的初始字段」，不传 `fields` 时是「仅包含索引字段的空数据表」[TC]。没有任何一句提到会多出别的默认列。可以读作「只有你给的列」，但这是对措辞的推断，不是明说。
- 默认行：[TC] 写的「空数据表」没有说行数；[AC]（创建多维表格）写「包含一个空白的数据表」，并返回 `default_table_id`，同样没有说这张表有几行、几列 [AC]。
- 结论：文档没写接口建的表会不会带空行，要实测。判断办法：建表后用查询记录读 `total`。EV P4 已确认「一格都没填的行返回 `fields: {}`，照样算一条记录、计入 `total`」，所以全空行会被读出来，也占行数。若有，删除用「删除多条记录」，权限 `base:record:delete` 或 `bitable:app`，50 次/秒，单次最多 500 条 [RBD]。

## 3. 字段类型与 property

### 3.1 通用

- `type` 取值：1 文本、2 数字、3 单选、4 多选、5 日期、7 复选框 等；新增时「不支持新增 19 查找引用字段类型」[TC]。
- 同一 `type` 下用 `ui_type` 区分，例如数字（`Number`）、进度、货币、评分都是 `type` 2；文本默认 `Text` [FG]。
- 字段名：「名称中的首尾空格将会被去除」[FC]。字段名长度上限文档没写。
- 单个文本单元格上限：「单个单元格内容最多 10 万个字符」；文本写入为 string，读出为对象数组 [DS]。

### 3.2 文本（type 1）

- `property` 为 `null`，「1：文本（默认值）、邮箱」没有其他功能属性 [FG]。建列写 `{"field_name": "x", "type": 1}` 即可 [TC][FC]。
- 写记录时值是 string [DS][RC]。

### 3.3 数字（type 2）

- `property.formatter`，字段编辑指南原话「数字的格式，默认为 "0.0"」，枚举含：
  - 「"0"：整数」
  - 「"0.0"：保留 1 位小数」「"0.00"」「"0.000"」
  - 「"0.0000"：保留 4 位小数」
  - 另有千分位、百分比、人民币、美元等 [FG]。
- 所以整数用 `"0"`，四位小数用 `"0.0000"`，都在枚举里。不写 `formatter` 时默认是一位小数 [FG]。
- `formatter` 是显示格式。它会不会截断或四舍五入存储的值，文档没写。记录里数字的写入和读出都是 JSON number，示例 `0.5` [DS]。

### 3.4 单选（type 3）

- 建列：`"type": 3, "property": {"options": [{"name": "选项 A"}, ...]}`；选项可带 `color`（0～54，「默认从上一个选项的 color 开始依次递增」）；「选项 ID，创建时不可指定 ID」[TC][FG]。
- 顺序：文档没有明说保序。字段编辑指南的新增示例里，请求 A、B、C(color 5)、D，响应 `options` 也是 A、B、C、D，color 依次是 0、1、5、6 [FG]。这只是示例，不是保证。
- 写记录时「对于新的选项值，将会创建一个新的选项」[RC]（EV P3 实测：不拒绝，直接加进表里）。单选字段的选项总数上限「不能超过 20,000 个」[DS]。

### 3.5 日期（type 5）

- `property.date_formatter`，字段编辑指南原话「日期格式，默认为 "yyyy/MM/dd"，枚举值如下所示」：
  - 「"yyyy/MM/dd"：格式如 2021/01/30」，只显示到天。
  - 「"yyyy-MM-dd HH:mm"：2021-01-30 14:00」，显示到分钟。
  - 「"MM-dd"」「"MM/dd/yyyy"」「"dd/MM/yyyy"」[FG][FC]。
- 没有显示到秒的格式，枚举里一共这五个。
- 一处文档自相矛盾：字段编辑指南日期一节的请求体示例写的是 `"date_formatter": "yyyy/MM/dd HH:mm"`（斜杠加时分），不在上面的枚举里 [FG]。取枚举里的 `"yyyy-MM-dd HH:mm"`，不要用示例里那个。
- `auto_fill`：「对于新记录，是否自动填写创建时间。默认为 false。」[FC][FG]。
- [TC]（建表）里 `date_formatter` 的描述只写「默认为 "yyyy/MM/dd"，详情参考字段编辑指南」，没有列枚举 [TC]；枚举见 [FC][FG]。
- 值：写入是毫秒时间戳，原话「日期：填写毫秒级时间戳」[RC]；数据结构页「Unix 时间戳，单位是毫秒」[DS]。
- 能不能保留到秒：文档没明说。线索：(a) [RC] 的请求示例用的是 `1674206443000`，折成 UTC 是 2023-01-20 09:20:43，带非零秒；(b) EV P3 实测，列格式是只到天的 `yyyy/MM/dd` 时，发 UTC 中午 12 点存的、读回的还是那个时刻，说明显示格式不会把时刻归零（这是小时级，秒没测）。显示格式没有到秒的选项，所以界面上看不到秒。
- 文档时区：[AG] 返回 `time_zone`（「多维表格的时区」，示例 `Asia/Beijing`），权限 `base:app:read`、`bitable:app`、`bitable:app:readonly` 任一，20 次/秒；[AC] 建多维表格时可传 `time_zone`（「文档时区」）。

### 3.6 字段描述 description

- 有。是字段级的对象，不是 `property` 里的：`"description": {"disable_sync": <bool>, "text": "<字符串>"}` [TC][FC]。字段编辑指南的群组字段示例就是这么写的 [FG]。
- `text`：建表页写「字段描述内容，支持换行\n」，新增字段页写「字段描述内容」；`disable_sync`：「是否禁止同步，如果为true，表示禁止同步该描述内容到表单的问题描述」，默认值 `true` [TC][FC]。
- 建表时可以在 `fields[]` 里直接带 `description`，SDK 的 `AppTableCreateHeader` 有该成员 [SDK]。
- 读出：列出字段的 `description` 默认是字符串，`text_field_as_array=true` 时是对象数组 [FL]。字段编辑指南顶部结构表把 `description` 写成 `string`，与其示例里的对象形态不一致 [FG]，写入以对象为准，这里文档自相矛盾。

### 3.7 「新增字段」「列出字段」的权限与频控

| 接口 | 路径 | 频控 | 权限（开一项即可） |
|---|---|---|---|
| 新增字段 | POST `/tables/:table_id/fields` | 10 次/秒 | 「新增字段(base:field:create)」「查看、评论、编辑和管理多维表格(bitable:app)」 |
| 列出字段 | GET `/tables/:table_id/fields` | 20 次/秒 | 「获取字段信息(base:field:read)」「bitable:app」「查看、评论和导出多维表格(bitable:app:readonly)」 |

来源 [FC][FL]。`page_size` 默认 20，最大 100 [FL]。列出字段每项含 `field_id`、`field_name`、`type`、`ui_type`、`is_primary`、`description`、`property` 等 [FL]。

## 4. 列出数据表与删除数据表

### 4.1 列出数据表（GET /tables）

- 返回 `data.items[]`，每项 `table_id`、`revision`、`name`；另有 `has_more`、`page_token`、`total` [TL]。页首原话「列出多维表格中的所有数据表，包括其 ID、版本号和名称。」
- 分页：`page_size` 默认 20，「最大值：`100`」；`page_token` 第一次不填 [TL]。
- 权限：「获取数据表信息(base:table:read)」「bitable:app」「bitable:app:readonly」，开一项即可；频控 20 次/秒 [TL]。
- 返回里是否包含仪表盘：文档没写。

### 4.2 删除一个数据表（DELETE /tables/:table_id）

- 权限：「删除数据表(base:table:delete)」或「bitable:app」；频控 10 次/秒 [TD]。
- 最后一张表不能删。注意事项原话「如果多维表格中只剩最后一张数据表，则不允许被删除。」错误码 403 / 1254034，说明「不能删除最后一张数据表」[TD]。
- 删多个：POST `/tables/batch_delete`，`table_ids`「当前一次操作最多支持 50 个数据表」，同样的权限和最后一张表限制 [TBD]。

## 5. 容量上限

| 项 | 数值 | 来源与原话 |
|---|---|---|
| 数据表加仪表盘 | 100 / 多维表格 | 「数据表+仪表盘 \| 100」[OV]；1254100 [TC] |
| 字段 | 300 / 数据表，公式字段最多 100 | 「字段 \| 300，对于公式类型的字段，最多支持 100 个」[OV] |
| 视图 | 200 | [OV] |
| 单次建表的初始字段 | 1～300 | [TC] |
| 单元格 | 文本 10 万字符 | [DS] |
| 行，基础版（免费） | 2,000 行 / 数据表 | [HC1] 「单数据表最大行数限制」一节的表，按表头顺序「基础版：免费；商业版：标准、专业、旗舰；企业版：标准、专业、旗舰」对应的值依次是 2,000 / 2,000 / 20,000 / 50,000 / 50,000 / 50,000 / 50,000（压平表格，对应关系是推断） |
| 行，扩容页的说法 | 基础版、商业标准版 2,000 行，可免费再领 1.8 万；商业旗舰版、企业版 5 万 | [HC2] 原话「使用基础版或商业标准版的用户，可以在原有 2,000 行基础上，免费额外领取 1.8 万行权益。」「使用商业旗舰版或任一企业版的用户，可以直接解锁 5 万行权益。」 |
| 行，硬上限 | 单表 200 万，单个多维表格文件 1,000 万 | [HC2] 「单张数据表行数不能超过 200 万行，单个多维表格文件的总行数不能超过 1,000 万行。」 |

要点：

- 接口写超限会自动领权益。[HC2] 原话「如果因为表单提交、查询页新增记录、自动化/工作流运行、调用接口等方式，行数超过了限制，系统会自动领取上述行数权益。多维表格所有者会收到相应通知。」
- 1.8 万行页面自称「限时免费」，没写截止日 [HC2]；基础版不能自助扩容，原话「基础版无法进行多维表格行数自助扩容操作」[HC2]。
- 开放平台侧：[OV] 写「记录 \| 不同租户的最大支持数量不同，开放平台没有额外限制」；各接口错误码表里的 1254103 却写「记录数量超限，限制 20,000 条」[AC]，和帮助中心的免费版 2,000 行对不上，以帮助中心为准。
- 本次数据：最大一张 208 行，合计 429 行，行数限制是按数据表算的，远低于 2,000。

## 6. 知识库（wiki）里的多维表格

- 文档的说法（建表、列字段等接口的路径参数 `app_token` 都是同一句话）：「如果多维表格的 URL 以 feishu.cn/wiki 开头，你需调用知识库相关获取知识空间节点信息接口获取多维表格的 app_token。当 obj_type 的值为 bitable 时，obj_token 字段的值才是多维表格的 app_token。」[TC][TB][TL][FC]
- 概述页同样写「需调用知识库相关获取知识空间节点信息接口获取该类多维表格的 app_token」，并给了返回示例，`obj_token` 注释为「多维表格的 app_token」[OV]。文档没有写「直接用 wiki 节点 token 当 app_token 会怎样」。
- 实测对照（EV P4）：把地址栏里的知识库节点编号直接当 `app_token` 做了查询，成功，和用 `obj_token` 结果一样。只测了查询，建表、建字段、写记录没测。
- 正规做法：`GET https://open.feishu.cn/open-apis/wiki/v2/spaces/get_node?token=<wiki 节点 token>`，`obj_type` 不传默认按 wiki 节点查；响应 `node.obj_token`、`node.obj_type`。原话「如果要获取或编辑节点内容，需要使用此 token 调用对应的接口。可根据 obj_type 判断属于哪种文档类型。」[WIKI]
- 要的权限：应用权限「查看知识空间节点信息(wiki:node:read)」「查看、编辑和管理知识库(wiki:wiki)」「查看知识库(wiki:wiki:readonly)」开一项即可；频控「100 次/分钟」；另外「知识库权限要求，当前使用的 access token 所代表的应用或用户拥有：节点阅读权限」[WIKI]。
- 应用要先被加进该节点或该知识库才有「节点阅读权限」，办法见 [PERM]「开通知识库权限」一节（加为知识库成员；或在节点上「添加文档应用」，或把含机器人的群加为节点协作者）。「添加文档应用」的前提：应用至少开通一个云文档 API 权限，且发布版本的可用范围包含云文档所有者 [PERM]。
- 另一条相关错误提示：新增字段页的 1254002 排查建议写「如果在知识库（wiki）中创建多维表格，请检查你是否使用了知识库创建知识空间节点接口创建多维表格。在此场景下不能使用创建多维表格接口」[FC]。

## 7. 用接口创建多维表格（POST /apps）

- 权限（开一项即可）：「创建多维表格(base:app:create)」「查看、评论、编辑和管理多维表格(bitable:app)」；频控「20 次/分钟」[AC]。
- 请求体：`name`（最长 255 字符）、`folder_token`、`time_zone`，都可选 [AC]。返回 `app.app_token`、`name`、`folder_token`、`url`、`default_table_id`、`time_zone` [AC]。
- 建在哪：`folder_token`「默认为空，表示多维表格将被创建在云空间根目录」；「若应用使用的是 `tenant_access_token` 权限，此处仅可指定应用创建的文件夹」[AC]。无权限的文件夹返回 1254701「对目标云空间节点没有权限」[AC]。
- 归谁：文档没有一句话直接写「应用身份建的多维表格归应用」。旁证：云文档常见问题把用应用身份「创建文档（…多维表格）」归在「访问应用自有资源」下，并说「管理『应用云空间』」[DOCFAQ]；同页「如何获取应用 open_id」的方式二是先用应用身份新建文件，再用元数据接口读该文档的 `owner_id` [DOCFAQ]，意味着所有者是应用。以上是推断。
- 人怎么看到：需要把人加成协作者。「增加协作者权限」POST `/drive/v1/permissions/:token/members`，支持 `tenant_access_token`，`type=bitable`，`perm` 取 `view`、`edit`、`full_access`；权限开一项：`docs:permission.member:create` 或 `bitable:app` 等；频控 100 次/分钟。前提原话「调用身份与被授权对象互相可见」，对用户要求「为联系人或同组织内可搜索，且互相未屏蔽」[PMC]。也可以用「转移云文档所有者」把所有权给某个用户，权限 `docs:permission.member:transfer` 或 `bitable:app`，100 次/分钟 [PMT]。应用建的表默认对其他人是否可见：文档没写。
- 本次用不上：目标是「在已有的多维表格里建数据表」，应用要先是该表的所有者或协作者 [OV]（鉴权说明：「使用 tenant_access_token 访问多维表格资源之前，请确保你的应用已经是多维表格的所有者或者协作者，否则会调用失败」）。

## 8. 这次脚本涉及的权限汇总（由上文整理）

按接口各自的细粒度权限，开 `bitable:app` 一项可以覆盖下面所有多维表格接口（它是「查看、评论、编辑和管理多维表格」）；要最小化就逐项开：

| 用途 | 细粒度权限 |
|---|---|
| 列出数据表 | `base:table:read` |
| 建数据表（带字段） | `base:table:create` |
| 单独加字段（若不在建表时带） | `base:field:create` |
| 列出字段（核对） | `base:field:read` |
| 写记录 | `base:record:create` |
| 读记录（核对行数） | `base:record:retrieve` |
| 删除多余空行（若有） | `base:record:delete` |
| 重跑前删表 | `base:table:delete` |
| 读文档时区 | `base:app:read` |
| 知识库节点换 `app_token` | `wiki:node:read` |

对照 EV P2：Mortise 应用目前只开了 `base:record:retrieve`、`base:record:create`、`base:field:read` 三项，建表要补 `base:table:create`，列表补 `base:table:read`。

## 9. 文档没写、要实测的

1. 接口建出来的新表有没有默认空行。建完用查询记录读 `total`，非 0 就要删（见第 2 节）。
2. 不传 `fields` 建出来的索引列叫什么、什么类型。带 `fields` 建表就不用管。
3. `field_id_list` 的顺序是否与请求里 `fields` 的顺序一一对应。
4. 单选 `options` 建列后是否保序（只有示例一致，没有明说）。
5. 日期 `date_formatter` 取 `"yyyy-MM-dd HH:mm"`，在「建表时带 `fields`」里是否同样生效；指南示例里的 `"yyyy/MM/dd HH:mm"` 会被接受还是报错。
6. 日期值的秒能不能原样存回读出（EV P3 只测到小时级时刻保留）。
7. 数字列 `formatter` 是 `"0"`（整数）或 `"0.0000"` 时，会不会改变存储的值（例如 12.5 写进整数列读回 12.5 还是 13）。
8. 同名表的判定（大小写、去首尾空格后）；建表接口没有 `client_token`，请求超时（HTTP 504 / 1255040）后表有没有已经建出来。稳妥做法是重试前先列数据表按名字查，这是推断，不是文档建议。
9. 批量建表 `tables/batch_create` 收到 `fields` 会怎样，一次最多几张。
10. 列出数据表是否包含仪表盘。
11. wiki 节点 token 直接当 `app_token` 用于建表、建字段、写记录（EV P4 只测了查询）。
12. 应用身份建的多维表格默认其他人能不能看；加协作者要求的「互相可见」在 owner 的企业里是否满足。
13. 刚建好的表立刻列字段或写记录会不会报 NotFound。[FAQ] 第 3 条泛泛写过「如果 ID 对应的资源刚创建完成后出现此类报错，可能是遇到了服务器的主从延迟问题。你可尝试等待几秒之后重试」，没有专门针对建表。
14. 数据表重名等业务错误的 HTTP 状态不统一（1254013 在 [TC] 是 200，在 [TB] 是 400），解析以响应体 `code` 为准。
15. 1.8 万行「限时免费」何时结束；本次最大一张 208 行，不受影响。
