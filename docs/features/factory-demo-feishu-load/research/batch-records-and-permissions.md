# 飞书多维表格批量写入、权限与限额调研（演示数据装载脚本用）

调研日期：2026-12-06。范围：open.feishu.cn 国内版，Bitable v1，企业自建应用用应用身份（`tenant_access_token`）。只读公开文档，没调用任何飞书接口，没碰任何密钥。

## 0. 取数方式与来源

- 文档页：每个页面网址后加 `.md` 取纯 Markdown，引文都出自这些原文。
- 权限列表页（`scope-list`）正文是前端动态加载的，`.md` 里只有空标签。改取文档站自己的公开数据接口 `https://open.feishu.cn/api/tools/scope/list`（不带凭证的 GET，不是 OpenAPI）。「API 列表」页同理，用 `https://open.feishu.cn/api/tools/server-side-api/list`，上轮调研也用过。两者都是页面数据，不是正文文字。
- 帮助中心（www.feishu.cn/hc）页面的正文嵌在 HTML 里，抽出纯文本读。
- 官方 SDK：`larksuite/oapi-sdk-go`，分支 `v3_main`，`service/bitable/v1/model.go`，该文件最近一次提交 `daa093b300`（2026-07-31）。
- 上轮已有的结论不重复，只在用到处标「上轮」：`docs/features/feishu-connector/research/bitable-records.md`、`limits-and-errors.md`、`docs/features/feishu-connector/evidence.md`、`docs/reference/feishu.md`。上轮的实测（P1 到 P5）只测过**单条**新增记录，没测过批量接口。
- 状态标记：**已核实**（文档有明确写法）、**未核实**（查过没找到，写明查了哪里）、**推断**（我从文档文字推出来的，非原文）。

| 代号 | 页面 |
|---|---|
| BC | [新增多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_create) |
| C | [新增记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/create) |
| BD | [删除多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_delete) |
| D | [删除记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/delete) |
| BU | [更新多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_update) |
| U | [更新记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/update) |
| S | [查询记录](https://open.feishu.cn/document/docs/bitable-v1/app-table-record/search) |
| L | [列出记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/list) |
| OV | [多维表格概述](https://open.feishu.cn/document/server-docs/docs/bitable-v1/bitable-overview) |
| TC / TBC | [新增一个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/create) / [新增多个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/batch_create) |
| TD / TBD | [删除一个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/delete) / [删除多个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/batch_delete) |
| TL / FL | [列出数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/list) / [列出字段](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/list) |
| FC / FD | [新增字段](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/create) / [删除字段](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/delete) |
| AC / AU | [创建多维表格](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app/create) / [更新多维表格元数据](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app/update) |
| ADV | [高级权限概述](https://open.feishu.cn/document/server-docs/docs/bitable-v1/advanced-permission/advanced-permission-guide) |
| FAQ | [多维表格常见问题](https://open.feishu.cn/document/docs/bitable-v1/faq) |
| PERM | [如何为应用开通云文档相关资源的权限](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app) |
| DOCFAQ | [云文档常见问题](https://open.feishu.cn/document/server-docs/docs/faq) |
| PMC | [增加协作者权限](https://open.feishu.cn/document/server-docs/docs/permission/permission-member/create) |
| AS | [申请 API 权限](https://open.feishu.cn/document/ukTMukTMukTM/uQjN3QjL0YzN04CN2cDN) |
| NOAUD | [未发版自建应用能力变更](https://open.feishu.cn/document/uAjLw4CM/ugTN1YjL4UTN24CO1UjN/breaking-change/Call_OpenAPI_without_Auditing) |
| SCOPE | 权限列表数据 `https://open.feishu.cn/api/tools/scope/list`（页面 [scope-list](https://open.feishu.cn/document/server-docs/application-scope/scope-list)） |
| APILIST | API 列表数据 `https://open.feishu.cn/api/tools/server-side-api/list` |
| FREQ | [频控策略](https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control) |
| QUOTA | [自建应用 API 调用量上限调整说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit) |
| HC-PERM | 帮助中心 [快速上手云文档权限](https://www.feishu.cn/hc/zh-CN/articles/329948394104) |
| HC-ADV | 帮助中心 [使用多维表格高级权限](https://www.feishu.cn/hc/zh-CN/articles/962169212093) |
| HC-REVIEW | 帮助中心 [应用的权限介绍和审核规则推荐](https://www.feishu.cn/hc/zh-CN/articles/455824553396) |
| HC-PLAN | 帮助中心 [飞书商业版和企业版功能介绍](https://www.feishu.cn/hc/zh-CN/articles/255316448091)（2026-10-12 更新） |
| SDK | [oapi-sdk-go bitable/v1/model.go](https://github.com/larksuite/oapi-sdk-go/blob/v3_main/service/bitable/v1/model.go) |

## 1. 新增多条记录 batch_create

| 项 | 结论 | 来源与原话 |
|---|---|---|
| 上限 | 1,000 条/次。本次最大一张表 208 行，一张表一次请求装得下（我的算术） | [BC][OV]「单次调用最多新增 1,000 条记录」 |
| 请求 | `POST /open-apis/bitable/v1/apps/:app_token/tables/:table_id/records/batch_create`，体 `{"records":[{"fields":{字段名: 值}}, ...]}`，`records` 必填，键是字段名不是 field_id | [BC] 请求体示例 |
| 权限 | `base:record:create` 或 `bitable:app` 任一 | [BC]「新增记录(base:record:create)」「查看、评论、编辑和管理多维表格(bitable:app)」 |
| 频控 | 50 次/秒 | [BC]「接口频率限制 \| 50 次/秒」 |
| 全成或全败 | 文档说是。**本接口页自己没写**，写在概述页。「一条不合法整批失败吗」页面没有直接回答，见下 | [OV]「响应状态是全部成功或者失败，不存在部分成功或失败的结果」 |
| 返回顺序 | **未核实**。[BC] 全文没有提顺序。响应示例里每条记录带 `fields` 回显和 `record_id`，所以可以按回显的内容对账，不必依赖位置 | 查了 [BC]、[OV]、SDK 注释，都没写 |

### 1.1 一条不合法会不会整批失败（推断，要实测）

- [BC] 错误码表里的值转换错误（如 1254061「数字字段错误」、1254064「日期字段错误」）是请求级的错误码；响应体结构里没有「第几条失败」的字段，`records[]` 只有 `fields`、`record_id` 等。
- 加上 [OV] 的「不存在部分成功」，合理推断是**整批失败、整批不落库**。但 [BC] 没有一句话直接说「某条值不合法 → 整批报错」，错误里指不指出是第几条也没写。标：**推断，未核实**。

### 1.2 `client_token`

- 位置是查询参数，非必填。原话「格式为标准的 uuidv4，操作的唯一标识，用于幂等的进行更新操作。此值为空表示将发起一次新的请求，此值非空表示幂等的进行更新操作。」[BC]。示例值 `fe599b60-450f-46ff-b2ef-9f6675625b97`。SDK 里 `BatchCreateAppTableRecordReqBuilder.ClientToken` 注释同文 [SDK]。
- 相关错误码 [BC]：400 / 1254037「幂等键格式错误，需要传入 uuidv4 格式」；400 / 1255006「幂等键冲突，需要重新随机生成一个幂等键」；403 / 1254608 写作「基于同一个多维表格版本重复提交了更新请求（传入了相同的 client_token），常见于并发或时间间隔极短的请求」。
- 文档没写：有效时间窗、重发返回什么、同值配不同内容怎么办。**未核实**。
- 上轮对**单条**新增的实测（evidence P3、P5）：同值同内容 0 到 3 分钟内重发返回原 `record_id`，7 分钟到 1 小时返回 HTTP 403 / 1254608（不带 `record_id`），都没建出第二行。批量接口是否一样：**未核实**，没测过。
- 更新、删除类：[BU]、[U]、[BD]、[D] 的参数表都没有 `client_token`。SDK 里 `BatchUpdateAppTableRecordReqBuilder`、`UpdateAppTableRecordReqBuilder` 有 `ClientToken`，`BatchDeleteAppTableRecordReqBuilder` 没有 [SDK]。

### 1.3 各类型写入值（本次 CSV 会用到的四类）

| 类型 | 写入 | 原话与示例 [BC] |
|---|---|---|
| 文本 | string | 「文本：原值展示，不支持 markdown 语法」 |
| 数字 | number | 「数字：填写数字格式的值」；示例 `"数字": 100`、`"进度": 0.25` |
| 单选 | 选项名 string | 「单选：填写选项值，对于新的选项值，将会创建一个新的选项」；示例 `"单选": "选项1"` |
| 日期 | number，毫秒时间戳 | 「日期：填写毫秒级时间戳」；示例 `"日期": 1674206443000` |

另有上轮实测 [evidence P3]：日期列给字符串报 1254064，数字列给字符串报 1254061，单选写表里没有的选项会自动给表加选项。多选、复选框等不在本次 CSV 范围，见 [BC]。

### 1.4 `ignore_consistency_check`

- 查询参数，boolean，默认 false。原话「是否忽略一致性读写检查，默认为 false，即在进行读写操作时，系统将确保读取到的数据和写入的数据是一致的」；true 的含义「忽略读写一致性检查，提高性能，但可能会导致某些节点的数据不同步，出现暂时不一致」[BC]。[BC] 示例值写的是 `true`，默认值写的是 false，两处不矛盾。
- 同一个参数也在 [BD]、[D]、[BU]、[U]、[C] 上。读接口 `search` 没有 [S][SDK]：`SearchAppTableRecordReqBuilder` 的方法只有 `Limit`、`AppToken`、`TableId`、`UserIdType`、`PageToken`、`PageSize`、`Body`。
- 官方在 1254291 的建议里把它当作缓解手段：「对于写接口，可以将接口中的查询参数 `ignore_consistency_check` 设置为 true」[BC]（全文见第 7 节）。

## 2. 删除多条记录 batch_delete 与删除记录 delete

| 项 | 结论 | 来源与原话 |
|---|---|---|
| 批量上限 | 500 条/次。本次最大 208 行，一次删得完 | [BD]「单次调用中最多删除 500 条记录」 |
| 批量请求 | `POST .../tables/:table_id/records/batch_delete`，体 `{"records": ["recwNXzPQv", ...]}`。注意键是 `records`，元素是**record_id 字符串**，不是对象 | [BD] 请求体、请求体示例 |
| 单条请求 | `DELETE .../tables/:table_id/records/:record_id`，无请求体 | [D] |
| 权限 | `base:record:delete` 或 `bitable:app` 任一，两个接口一样 | [BD][D]「删除记录(base:record:delete)」 |
| 频控 | 都是 50 次/秒 | [BD][D] |
| 前提 | 调用身份要有「编辑等文档权限」；同步来的数据表不能删 | [BD]「已有多维表格的编辑等文档权限」「从其它数据源同步的数据表，不支持…删除」 |
| 防重 | **没有** `client_token` 参数 | [BD][D]、[SDK] |
| 一致性参数 | 有 `ignore_consistency_check` | [BD][D] |

### 2.1 响应与全成全败

- 批量响应 `data.records[]`，每项 `{deleted, record_id}`。`deleted` 的原话「是否成功删除：true：成功删除；false：未删除」[BD]。单条响应 `{deleted, record_id}` [D]。
- 文档说批量「全部成功或者失败，不存在部分成功」[OV]，但 [BD] 的响应结构给**每条**记录一个 `deleted` 布尔值，且定义了 `false` 的含义。两处并存，文档没解释 `deleted: false` 什么时候出现。**未核实**。
- 删除不存在的 record_id：[BD] 错误码表有 200 / 1254043「record_id 不存在」，没说是整批失败还是只标那一条 `deleted:false`。**未核实**。重复删同一个 ID 返回什么：**未核实**。
- 1254608 在两页措辞不同：[BD]「请求重复，请稍后再试」，[D]「请求重复，请检查本次请求的请求参数和上一次是否完全相同」。

## 3. 更新多条记录 batch_update（只报结论）

- 上限 1,000 条/次 [BU]「单次调用最多更新 1,000 条记录」。
- 权限 `base:record:update` 或 `bitable:app` 任一；频控 50 次/秒 [BU][U]。
- 请求体 `records[]`，每项必带 `record_id` 加 `fields`。原话「该参数必填，请忽略左侧必填列的"否"」[BU]。
- 页面参数表没有 `client_token`，SDK 有该方法（上轮结论，我核对了 SDK 同样如此）[BU][SDK]。

## 4. 查询记录 search 的翻页

| 项 | 结论 | 来源与原话 |
|---|---|---|
| 请求 | `POST .../tables/:table_id/records/search`，20 次/秒 | [S] |
| 权限 | `base:record:retrieve`、`bitable:app`、`bitable:app:readonly` 任一 | [S]「根据条件搜索记录(base:record:retrieve)」 |
| `page_size` | **查询参数**（不在请求体里）。默认 20，最大 500 | [S]「分页大小。最大值为 500」「默认值：20」；[SDK] `PageSize` 写入 `QueryParams` |
| `page_token` | **查询参数**。首次不传；有下一页时响应带新的，下次请求原样带上 | [S]「第一次请求不填，表示从头开始遍历；分页查询结果还有更多项时会同时返回新的 page_token，下次遍历可采用该 page_token 获取查询结果」 |
| `has_more` | boolean，是否还有更多 | [S]「是否还有更多项」 |
| `total` | int，记录总数 | [S]「记录总数」；上轮实测是匹配的总行数，全空行也计入 [evidence P4] |
| 结束 | `has_more` 为 false 时响应**不带** `page_token` | [S]「当 has_more 为 true 时，会同时返回新的 page_token，否则不返回 page_token」 |

### 4.1 读 429 行要几次

- 传 `page_size=500`：最大一张表 208 行 ≤ 500，**每张表 1 次**，9 张表共 9 次 search（我的算术）。即便 429 行都在一张表里，也是 1 次。
- 不传 `page_size` 就是默认 20：208 行那张要 11 次，且每页多等一次限频，别省。
- search 页没有「`page_size` 写进请求体」的说法，SDK 也只在查询参数里设 [SDK]。上轮 `docs/reference/feishu.md` 写的「写进请求体会不会被忽略还没实测」仍然有效，按查询参数传即可。

### 4.2 返回顺序

- **未核实**，文档没写。查了 [S]、[L]、[OV]、[FAQ]：
  - 带 `view_id` 且不带 `filter` / `sort`：文档只说取那个视图，没说顺序。[S]「当 filter 参数 或 sort 参数不为空时，请求视为对数据表中的全部数据做条件过滤，指定的 view_id 会被忽略」。
  - 不带 `view_id`：没有任何文字说是创建顺序还是别的顺序。
  - `sort` 可以指定排序（`{"field_name", "desc"}`，最多 100 条）[S]，但没说排序相同的行之间是否稳定。[L]（历史接口）的 `sort` 参数只写了「用于指定本次查询返回结果的顺序」。
- 翻页途中表被增删时，已发出的 `page_token` 是否还有效、会不会漏行重行：**未核实**，也没写 `page_token` 的有效期。

## 5. 应用身份对多维表格的文档级权限

### 5.1 档位

- 云文档协作者角色有三档。「增加协作者权限」接口的 `perm` 取值：「view：可阅读角色」「edit：可编辑角色」「full_access：可管理角色」[PMC]。帮助中心同样写「可阅读、可编辑或可管理权限」[HC-PERM]。
- 把应用加为「文档应用」的入口：文档右上角「...」→「...更多」→「添加文档应用」，操作者须是文档所有者或有「管理」权限的协作者 [PERM][DOCFAQ]。前提：应用至少开通一个云文档 API 权限，且发布版本的可用范围含该文档所有者 [PERM]。
- 弹窗里是不是**三档都有**：开放平台文档没逐档写。文档里明确出现的只有「可管理」（「添加并授予应用可管理权限」[BD] 1254302 一行）。上轮实测选的是「可编辑」，提示添加成功 [evidence P2]。「可阅读」档弹窗有没有：**未核实**。
- 另一条路：应用自己创建多维表格就是所有者，不用加协作者。[OV]「或通过应用身份创建一篇多维表格，再使用 tenant_access_token 来调用接口」；[AS]「以 tenant_access_token 调用，则多维表格的所有者是 "My bot"」。创建接口 `POST /open-apis/bitable/v1/apps` 要 `base:app:create` 或 `bitable:app`，20 次/分钟，可传 `time_zone`（文档时区）[AC]。用 `tenant_access_token` 时 `folder_token` 只能是应用自己创建的文件夹 [AC]。

### 5.2 各操作要哪一档

| 操作 | 文档写了什么 | 结论 |
|---|---|---|
| 新增记录（单条、批量）、更新记录、删除记录（单条、批量） | 「请确保当前调用身份…已有多维表格的编辑等文档权限，否则接口将返回 HTTP 403 或 400 状态码」[BC][C][BU][U][BD][D] | 文档写的是「编辑等」，即**可编辑起**。「等」字没展开，最低是不是恰好可编辑：要实测 |
| 新增数据表、新增多个数据表 | 同一句「编辑等文档权限」[TC][TBC] | 同上 |
| 新增字段 | 同一句 [FC] | 同上 |
| 删除数据表、删除多个数据表 | 页面**没有**「前提条件」一节，只有「如果多维表格中只剩最后一张数据表，则不允许被删除」[TD][TBD] | **要实测**，文档没写档位 |
| 删除字段 | 页面**没有**「前提条件」一节 [FD] | **要实测** |
| 列出数据表、列出字段、查询记录 | 页面没有「前提条件」一节 [TL][FL][S] | **要实测**（可编辑应当够，没文字证据） |

### 5.3 开了「高级权限」时对应用身份的影响

- 读：[S]「若多维表格开启了高级权限，你需确保调用身份拥有多维表格的可管理权限，否则可能出现调用成功但返回数据为空的情况」。[FAQ] 第 4 条同样，并写「需给予调用身份数据表的可管理权限或多维表格的可管理等权限」。
- 写：403 / 1254302「Permission denied」（缺高级权限）、403 / 1254304「如果开启高级权限，调用身份需要有多维表格的可管理权限」[BC]。字段权限不足会报 1254045「字段名称不存在」[BC]。
- 对应用：[PERM]「如果多维表格开启了高级权限，你需为应用添加多维表格的 可管理 权限，否则仍无法操作多维表格」。另一条路：在高级权限设置里添加一个含应用的群组，给群自定义的读写权限 [BD][FAQ]。
- 档位含义（帮助中心）：高级权限开启后，数据表上的「可管理」「意味着可以新增、编辑、删除这个数据表内的所有记录、字段和视图」[HC-ADV]；「可编辑」则还要按记录、字段细分设置 [HC-ADV]。
- 注意：高级权限的协作者和云文档协作者是两套。[ADV]「高级权限的协作者与云文档权限协作者为不同权限身份」。
- 限制：[ADV]「在线文档和电子表格中嵌入的多维表格、知识库中的多维表格不支持开启高级权限」。
- 新建的多维表格默认开没开：**未核实**，文档没写默认值。[ADV]「请先确保多维表格已开启高级权限。你可通过更新多维表格元数据接口开启」，[AU] 的 `is_advanced`「不传则不更新设置」，两处合起来推断默认关。要在目标表上看一眼右上角的「多维表格高级权限」。

## 6. 应用权限（scope）

### 6.1 细粒度权限是否存在、管什么

来源 [SCOPE]（权限列表数据，1,453 条）与各接口页的「权限要求」行。12 个你列的权限**都存在**，都支持企业自建应用（`custom`）和商店应用（`isv`），都同时支持两种身份。`level` 字段全部是 2。

| 权限 | 描述 | 覆盖的接口 |
|---|---|---|
| `base:app:create` | 创建多维表格 | 创建多维表格 |
| `base:table:create` | 新增数据表 | 新增一个数据表、新增多个数据表 |
| `base:table:read` | 获取数据表信息 | 列出数据表 |
| `base:table:delete` | 删除数据表 | 删除一个数据表、删除多个数据表 |
| `base:field:create` | 新增字段 | 新增字段 |
| `base:field:read` | 获取字段信息 | 列出字段（另含「字段变更」事件） |
| `base:record:create` | 新增记录 | 新增记录、新增多条记录 |
| `base:record:retrieve` | 根据条件搜索记录 | 列出记录、查询记录 |
| `base:record:delete` | 删除记录 | 删除记录、删除多条记录 |
| `base:record:update` | 更新记录 | 更新记录、更新多条记录 |
| `base:record:read`（你没列，一并记） | 检索特定记录 | 检索记录、批量获取记录 |
| `base:field:delete`（你没列，删字段要用） | 删除字段 | 删除字段 |

- `bitable:app`「查看、评论、编辑和管理多维表格」：[SCOPE] 里挂了 61 个接口，覆盖上表全部记录、字段、数据表、创建多维表格接口，另含视图、表单、仪表盘、高级权限角色和协作者、上传素材、云文档协作者与所有者等。
- `bitable:app:readonly`「查看、评论和导出多维表格」：17 个接口，全是读（列出、查询、批量获取、检索、下载素材、列出协作者等），**没有任何写接口** [SCOPE]。
- 所以只用 `bitable:app:readonly` 做不了装载；最小集合是上表里本脚本实际调用的那几项，或一个 `bitable:app`。
- 文档站内部不一致：[OV] 的「方法列表」权限列对新增记录、删除记录等只写 `bitable:app`，没列细粒度权限；各接口页和 [SCOPE] 列了。以接口页为准（上轮已有同类发现）。

### 6.2 要不要管理员审核

- 通用规则 [AS]：「免审权限…无需审核，申请后立即生效」「需审核权限…申请后，需要创建版本并提交审核，由应用管理员审核通过后才可生效」。哪些权限算免审由企业管理员配置 [AS][HC-REVIEW]。
- 平台推荐规则 [HC-REVIEW]：权限分「普通」「高级」两级；高级权限「访问的数据敏感程度较高…需要创建版本并提交审核」；推荐「应用身份调用」的高级权限需要审核。
- 上表每个权限属于普通还是高级：**未核实**。[SCOPE] 的 `level` 字段没有文档说明；这 12 个都是 2，与 `bitable:app` 同；但 `level` 为 2 也包含 `contact:contact:readonly`，为 1 也包含 `im:message`，不能据此判断审核与否。
- 已有的实测 [evidence P2]：owner 的企业里 `base:record:retrieve`、`base:record:create`、`base:field:read` 三项勾上立刻「已开通」，免审。**其余 `base:table:create`、`base:table:delete`、`base:field:create`、`base:field:delete`、`base:record:delete`、`base:record:update`、`base:app:create` 在那个企业是不是也免审：未核实，要实测**（企业管理员可配）。

### 6.3 加了新权限要不要重新发版

- 文档分两种情况 [AS]：免审权限申请后立即生效；需审核权限要「创建版本并提交审核」，「当应用通过审核后，所有的 API 权限才会正式生效」。
- 从未发过版的自建应用另有要求：[NOAUD]「则需要创建并发布新版本，以确保应用正常运行」。
- 综合：加的若是免审权限，文档说不用发版；若是需审核权限，要新版本加管理员审核。owner 的企业发 1.0.0 时「本次发布免审核」[evidence P2]。给**已发过 1.0.0 的应用**再加免审权限后，不发新版是否真的立刻对 `tenant_access_token` 生效：文档说立即生效，上轮只验证过首次发版前后，**未核实，要实测**。

## 7. 并发写（1254291）与写后读

### 7.1 适用范围

- 错误码 1254291 在 [BC]、[BD]、[D]、[C]、[BU]、[U]、[TC]、[TBC]、[TD]、[TBD]、[FC]、[FD]、[S] 的错误码表里**都有**，所以批量新增、批量删除、新增和删除数据表、新增和删除字段全部适用。
- 措辞有两版。
  - A 版（[BD]、[D]、[C]、[TC]、[TBC]、[TD]、[TBD]）：「同一个数据表(table) 不支持并发调用写接口，请检查是否存在并发调用写接口。写接口包括：新增、修改、删除记录；新增、修改、删除字段；修改表单；修改视图等。」列表里没点名新增或删除数据表，末尾有「等」，建表、删表页挂的是同一行，可视为适用。
  - B 版（[BC]、[BU]、[FC]、[FD]、[S]）：「在同一个数据表中，并发调用了读写接口或请求过快，出现冲突」，即**读也算**。
- 范围比一张表更大：[OV]「为保证稳定性，建议对单一多维表格同时只请求一次 API 写操作」；1254607 写「多维表格底层对数据表的处理基于版本维度的串行方式，不支持并发」「资源分配是基于单文档维度的…并发读取一个文档下的多个数据表也可能导致该文档阻塞」[BC]。所以 9 张表也别并行装，按表、按步骤串行。
- 频率：建表、删表、加字段、删字段都是 **10 次/秒** [TC][TBC][TD][TBD][FC][FD]，比记录接口的 50 次/秒低。新增多个数据表一次最多多少个：[TBC] 没写单次个数上限（未核实）；删除多个数据表「当前一次操作最多支持 50 个数据表」[TBD]。每个多维表格数据表加仪表盘总数上限 100 [TC]。

### 7.2 文档建议的重试方式

- 1254291（B 版）原话三条建议 [BC][BU][FC][FD]：「确保没有并发调用多维表格读写相关接口」「若操作量较大，建议在接口与接口之间增加 0.5 或 1 秒的延迟，也可在报错中增加重试逻辑」「对于写接口，可以将接口中的查询参数 `ignore_consistency_check` 设置为 true，表示在读写操作时，暂时忽略一致性检查，以提高性能」。
- 1254607（HTTP 400）：「建议等待一段时间后重试」；批量操作负载重时「建议开发者适当降低批量请求的 page_size 以减少请求耗时」[BC][BD]。
- 1254290「请求过快，稍后重试」；1255040（HTTP 504）「请求超时，请进行重试」；1254608「稍后重试」；1254002「如果该报错偶尔发生，可能是服务器超时或不稳定，请重试解决」[BC]。
- HTTP 429 / 99991400：「等待 `x-ogw-ratelimit-reset` 中指定的秒数」再重试 [FREQ]；写接口频控等级「略低于读取接口」[FREQ]；原话「消息、群组、多维表格暂时不支持提频」[FREQ]。
- 超时后写请求是否已落库：文档没写，**未核实**。批量新增有 `client_token` 可重放（效果见 1.2，批量未测），批量删除、更新（页面）没有。

### 7.3 写后立刻读

- **没有**专门的「写后读保证」说明，**未核实**。查了 [BC]、[BD]、[BU]、[S]、[OV]、[FAQ]。
- 最接近的原话：写接口的 `ignore_consistency_check` 默认 false，「系统将确保读取到的数据和写入的数据是一致的」；true 则「可能会导致某些节点的数据不同步，出现暂时不一致」[BC][BD]。读接口 `search` 没有该参数（1.4）。参数文字没说「一致」覆盖哪些后续读，也没说默认 false 时写接口会不会因此多等。
- [FAQ] 第 3 条（针对 1254040 到 1254044 这类 NotFound）：「如果 ID 对应的资源刚创建完成后出现此类报错，可能是遇到了服务器的主从延迟问题。你可尝试等待几秒之后重试。」只针对「刚创建的 ID」，没专门说记录。对本脚本的含义：刚建好表立刻写记录若报 1254041 `TableIdNotFound`，文档给的办法是等几秒重试。

## 8. 月调用量

- 现行文字 [QUOTA]（本次重读，与上轮相同）：「飞书基础免费版内，单租户下所有企业自建应用的 API 调用总量上限调整为 2026 年 6 月份限时 100 万次，该上限在每个自然月的 1 号刷新」。另写「2024 年 11 月 13 日起 飞书基础免费版内…调整为 10,000 次/月」。**没有任何一页写 2026 年 12 月是多少。**
- 帮助中心 [HC-PLAN]（2026-10-12 更新）：「基础版中，每个自然月，每个企业或组织累计最多可使用 1 万次 API 调用」。最贴近文档的读法是 1 万次/月，以管理后台「费用中心」→「权益数据」为准 [QUOTA]。
- 按租户合计，不是按应用 [QUOTA]「单租户下所有企业自建应用的 API 调用总量」。超额返回 HTTP 429、99991403 [QUOTA]。
- 批量接口一次请求算一次还是按条数：**文档没写**，**未核实**。查了 [QUOTA]、[HC-PLAN]。旁证（推断）：
  - [QUOTA] 的例子都按「调用 API 3 万次」这样数调用。
  - [APILIST] 里 1,767 个接口只有两种计量字段值：`isCharge: true / chargingMethod: "basic"`（943 个）和 `false / "none"`（824 个）。多维表格的新增多条记录、删除多条记录、查询记录、新增数据表、新增字段等都是 `true / basic`，没有「按条」之类的第三种。
  - 综合推断按请求次数计。
- 本脚本的量级（我的算术，非文档）：记录层面每次完整运行不超过 9 次 search、9 次 batch_create、9 次 batch_delete。即便按条计也只有约 1,300（429 读 + 429 写 + 429 删）。两种读法都在 1 万以内，但按条计时反复重跑 7 次左右就会用掉整个租户的 1 万额度，而这个额度还要跟其他自建应用共用。
- 失败请求：[QUOTA]「调用 API 失败，返回 4xx/5xx 错误码，是否占用企业的 API 调用量？不占用。」HTTP 200 但 `code` 非 0 是否计入：**未核实**（上轮已列）。

## 9. 文档没写、要实测的

1. batch_create 响应 `records[]` 的顺序是否与请求一致（[BC] 没写）。可不依赖：响应带 `fields` 回显，按 `source_ref` 对账。
2. batch_create 里一条值不合法，是否整批失败、整批不落库；错误里有没有指出第几条。
3. batch_create 的 `client_token`：重发返回什么、有效时间窗。上轮只测过单条。
4. batch_delete 含不存在的 record_id 时，整批失败还是只那条 `deleted:false`；重复删同一个 ID 的返回；`deleted:false` 何时出现。
5. 写请求超时（504 / 1255040）后，batch_create、batch_delete 是否可能已经生效。
6. search 不带 `view_id` 时的返回顺序；翻页期间有增删时的行为；`page_token` 有效期。
7. 写后立刻读：`batch_create` 返回后马上 `search` 能不能读全；`ignore_consistency_check` 是否影响；新建表后立刻写是否遇到 1254041。
8. 应用身份在「可编辑」档下能否：新增数据表、删除数据表、新增字段、删除字段、批量删记录。重点是删数据表、删字段两页没写前提。
9.「添加文档应用」弹窗里有没有「可阅读」档；是否三档都有。
10. `base:table:create`、`base:table:delete`、`base:field:create`、`base:field:delete`、`base:record:delete`、`base:record:update`、`base:app:create` 在 owner 的企业是否免审。已发过 1.0.0 的应用，加免审权限后不发新版是否立即生效。
11. 新建的多维表格默认有没有开高级权限。
12. 租户当前月额度的实际数（管理后台「权益数据」）；批量接口按请求还是按条计量；HTTP 200 + 非 0 `code` 是否计入。
13. 单次请求体字节数上限（上轮已列未核实）。1,000 行的 JSON 大小对本次的 208 行不是问题，但脚本以后要换大表时要知道。
