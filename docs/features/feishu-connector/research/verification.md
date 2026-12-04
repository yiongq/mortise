# 飞书调研结论的对抗式核查

核查日期：2026-12-04。对象：`auth-and-tokens.md`、`bitable-records.md`、`limits-and-errors.md` 里的 A1–A5、B1–B6、C1–C6。

## 方法与局限

- 来源只用：open.feishu.cn 文档页的 `.md` 原文、open.feishu.cn 的目录与更新日志数据接口（页面自己调用的）、www.feishu.cn 帮助中心（浏览器渲染后读正文）、`larksuite` 官方 GitHub（公开 API 与 raw 文件，不带凭证）、npm registry。
- 对 `open.feishu.cn`、`accounts.feishu.cn` 发了几次不带凭证的请求，只看响应头和错误体。没用任何凭证，所以下面这些没法实测：新版令牌接口的「30 分钟」行为、`client_token` 的实际幂等表现、多维表格真实的 HTTP 状态、真实 429 的响应头。
- 没有下载 npm 压缩包，所以 1.77.0 发布包的内容没有逐文件核对。

## 总表

| 编号 | 结论 | 一句话依据 |
|---|---|---|
| A1 | 确认 | 新接口在目录「认证及授权」下，旧接口页首写「历史版本，不推荐使用」且归在「历史版本（不推荐）」；扫了 584 条更新日志和 75 个平台公告标题，没有停用日期。但文档站和官方 SDK 自己仍指向旧接口 |
| A2 | 确认（仅旧接口） | 旧页原文即此；新页没写这条行为，「获取访问凭证」概览页还写了相反的话 |
| A3 | 确认 | v3 页、刷新页原文都有：`refresh_token` 仅能用一次、需 `offline_access` |
| A4 | 确认 | 权限表原文：免审「申请后立即生效」，需审核「需要创建版本并提交审核」 |
| A5 | 确认，矛盾已解决 | 现行仓库是 `larksuite/node-sdk`（有 bitable 记录接口）；`larksuite/oapi-sdk-nodejs` 已归档并标 DEPRECATED |
| B1 | 确认 | 参数说明和 1254037 原文都在；全站没有有效时间窗，也没写重复请求返回什么 |
| B2 | 确认 | list 与 get 页首标历史；list→search，get→batch_get（措辞要拆开） |
| B3 | 确认（一处措辞偏窄） | 两个接口都写 tenant 或 user；概览页写「所有者或者协作者」，应用自己建表当所有者也行 |
| B4 | 确认 | 新增记录页 1254291 原文；其他页把读也算进去，概览页按「单一多维表格」建议 |
| B5 | 确认 | 数据结构页「单位是毫秒」；新增记录页 `record_url` 写「本接口不返回」 |
| B6 | 确认（按文档错误表） | 新增记录页 58 个错误码里 46 个标 HTTP 200；未对多维表格实测，但旧令牌接口实测也是 HTTP 200 + 非 0 `code` |
| C1 | 部分确认 | 租户合计、429/99991403 成立；「10,000 次」有出处，但同一页正文写的是 2026 年 6 月限时 100 万次，没有任何页写 12 月的数 |
| C2 | 确认 | 频控页原文；文档自己写了「部分旧版 OpenAPI 为 HTTP 400」 |
| C3 | 确认 | 响应头 `x-tt-logid` 实测存在；错误码表原文逐个对上 |
| C4 | 确认（清单不完整） | 三个码都写了重试；但 1254608、1254291、1254002 在文档里也建议重试，不能当白名单 |
| C5 | 确认（带条件） | 帮助中心表写 2,000 行；「1.8 万」页面自己称「限时免费」，没写截止日 |
| C6 | 确认 | IP 白名单页原文「默认不开启」 |

## A. 鉴权与令牌

### A1　确认

- 新接口页：`POST https://accounts.feishu.cn/oauth/v3/token`，`grant_type` 固定 `client_credentials`。来源：[自建应用获取 tenant_access_token](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token)。
- 旧接口页首原话：「本接口已成为历史版本，不推荐使用」，并指向新页。来源：[旧版](https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal)。
- 官方文档目录（`directory_list` 数据）里：新接口在「服务端 API > 认证及授权 > 访问凭证管理」，旧接口在「服务端 API > 历史版本（不推荐）> 身份与认证」。
- 「没有停用日期」：我自己翻完了更新日志全部 584 条（2020-02 至 2026-11-15，数据来自 `https://open.feishu.cn/api/tools/change_log/change_log_list`），按 `oauth/v3`、`accounts.feishu.cn`、`tenant_access_token`、`access_token`、`JWT`、`OAuth`、`凭证`、`下线`、`停用`、`弃用` 搜，没有任何旧令牌接口的停用或迁移公告；平台公告目录 75 个标题里也没有。命中的只有 2022-12-25「获取 Token 接口不再支持使用 Get 请求」（2023-02-28 生效），与本题无关。无法证明绝对不存在，只能说没找到。
- 补充，调研文件没写：
  - 文档站自己仍有指向旧接口的入口。[获取访问凭证](https://open.feishu.cn/document/ukTMukTMukTM/uMTNz4yM1MjLzUzM)概览页「获取自建应用的 tenant_access_token」第 3 步仍链到旧接口；官方 [llms.txt](https://open.feishu.cn/llms.txt) 里「自建应用获取 tenant_access_token」也链到旧接口页；Node SDK 的 `invoke-server-api` 页同样如此。
  - 2026-12-04 两个接口都还能用：不带凭证请求旧接口，返回 HTTP 200 与 `{"code":10003,"msg":"invalid param"}`；请求新接口，返回 HTTP 400 与 `{"code":20063,"error":"invalid_request",...}`。
  - 两个接口响应结构不同：新版没有 `msg`、`data`，旧版没有 `error`。

### A2　确认（仅旧接口）

- 旧页原话：「最大有效期是 2 小时」；「剩余有效期小于 30 分钟时，调用本接口会返回一个新的 `tenant_access_token`，这会同时存在两个有效的 `tenant_access_token`」；「大于等于 30 分钟时…返回原有的」。
- 新页原话：「有效期最长为 2 小时」「请勿硬编码固定的有效期」。新页没有写临近过期时返回新旧哪个令牌。
- 反例：[获取访问凭证](https://open.feishu.cn/document/ukTMukTMukTM/uMTNz4yM1MjLzUzM)概览页写「如果在当前凭证过期前重新获取凭证，则会拿到与原值相同的值」，与旧页的 30 分钟规则冲突。新接口是否保留 30 分钟规则：未核实，需要凭证才能测。

### A3　确认

- v3 换令牌页：端点 `https://accounts.feishu.cn/oauth/v3/token`；字段说明「`refresh_token` 仅能被使用一次」；「仅在请求成功且用户授予 `offline_access` 权限时返回」。来源：[get-user-access-token-v3](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3)。
- 刷新页：「原 `refresh_token` 立即失效」；要在「权限管理」开通 `offline_access` 并在授权 `scope` 里声明；重复使用报 20073；授权满 365 天须重新授权。来源：[refresh-user-access-token-v3](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3)。
- v2 页首：「本接口已成为历史版本，不推荐使用」，并列出迁到 v3 的差异。来源：[v2](https://open.feishu.cn/document/authentication-management/access-token/get-user-access-token)。
- 注意：「获取访问凭证」概览页把 v2 的链接叫作「新版本接口」，与 v2 页自己的说法不一致。以接口页为准。

### A4　确认

- 权限表原话：免审权限「无需审核，申请后立即生效」；需审核权限「申请后，需要创建版本并提交审核，由应用管理员审核通过后才可生效」。另有「企业自建应用：应用开发者申请的权限需要通过租户管理员的审核」。来源：[申请 API 权限](https://open.feishu.cn/document/ukTMukTMukTM/uQjN3QjL0YzN04CN2cDN)。
- 哪些权限算免审由企业管理员配置，所以「分两类」成立，但具体某个权限属于哪类因企业而异。
- 补充：平台公告[飞书开放平台未发版自建应用能力变更](https://open.feishu.cn/document/uAjLw4CM/ugTN1YjL4UTN24CO1UjN/breaking-change/Call_OpenAPI_without_Auditing)（预计 2024-02-29 生效）写，从未发布过、状态「待上线」的自建应用若调用 OpenAPI，需要创建并发布新版本，否则「可能导致应用无法成功调用 OpenAPI」。

### A5　确认，矛盾已解决

- npm registry（`https://registry.npmjs.org/@larksuiteoapi/node-sdk`）：`dist-tags.latest` 是 1.77.0，`time["1.77.0"]` 是 2026-11-23T05:54:48Z，`license` 是 MIT；`repository` 指向 `github.com/larksuite/node-sdk`。
- 两个仓库（GitHub 公开 API）：
  - `larksuite/node-sdk`：未归档，默认分支 `main`，最近推送 2026-11-23T04:54Z，MIT。**这是现行仓库。**
  - `larksuite/oapi-sdk-nodejs`：已归档，描述 `DEPRECATED`，最后一次提交 2022-08-31「feat: deprecated repo」，README 写「Please use the new version of node-sdk」。里面没有 bitable 文件。**另一份调研说的「停在 2022 年、没有 bitable」指的是这个已弃用的仓库，说法没错，但看错了仓库。**
- 现行仓库里有 bitable：`code-gen/projects/bitable.ts` 含 `POST .../records`（新增记录，参数含 `client_token`、`user_id_type`、`ignore_consistency_check`）、`.../records/search`、`.../records/batch_get`，以及 list、get、batch_create、batch_update。`bitable-records.md` 第 10 节「Node 官方 SDK 的类型定义：没有 bitable 定义」应改为「在 `larksuite/node-sdk` 的 `code-gen/projects/bitable.ts` 里有」。
- 自动取并缓存令牌：[Node SDK 调用服务端 API](https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/invoke-server-api)「SDK 默认会自动管理 `tenant_access_token` 的获取、缓存和刷新」，并「提前 3 分钟」置为失效。
- 默认仍调旧接口：`main` 上 `client/token-manager.ts` 的 `getCustomTenantAccessToken` 请求 `${this.domain}/open-apis/auth/v3/tenant_access_token/internal`，只有配置了 `clientAssertionProvider` 才走另一条 OAuth 路径。
- 局限：1.77.0 发布包与 `main` 的对应关系只是按时间推断。npm 元数据里 `gitHead` 对所有近期版本都是同一个值，且在 GitHub 上不存在，无法用来对应；我没有下载压缩包核对。

## B. 多维表格记录

### B1　确认

- 新增记录页：`client_token` 查询参数「格式为标准的 uuidv4，操作的唯一标识，用于幂等的进行更新操作」；错误码 400 / 1254037「幂等键格式错误，需要传入 uuidv4 格式」；400 / 1255006「幂等键冲突，需要重新随机生成一个幂等键」；403 / 1254608「基于同一个多维表格版本重复提交了更新请求」。来源：[新增记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/create)。
- 「没写时间窗、没写重复请求返回什么」：在新增记录、新增多条、更新记录、批量更新、新增字段、概览、常见问题页里搜 `client_token`、`幂等`、`分钟`、`有效期`，没有任何时长，也没有同一 token 重复请求的返回说明。更新日志（2023-01-08）只写「新增记录、新增字段 API 支持发起请求时传入 `client_token` 作为幂等请求的唯一标识」。
- 细节：1254608 的括号说明「（传入了相同的 client_token）」只出现在新增多条、批量更新、新增字段页，新增记录页没有。

### B2　确认（措辞要拆开）

- 搜索页：「单次最多查询 500 行记录」，`page_size`「最大值为 500」。来源：[查询记录](https://open.feishu.cn/document/docs/bitable-v1/app-table-record/search)。
- 批量获取页：「最多支持查询 100 条记录」。
- 列出记录页首：「该接口为历史接口，已不推荐使用。你可使用查询记录替代」。检索记录页首：「该接口为历史版本接口，已不推荐使用。你可使用新版批量获取记录接口」。所以 list 的替代是 search，单条 get 的替代是 batch_get。
- 佐证：更新日志 2024-01-28 写查询记录「能力与列出记录 API 基本一致」。
- search、batch_get、create、batch_create 页里搜不到「历史」「不推荐」「新版」字样。

### B3　确认（一处措辞偏窄）

- 新增记录、查询记录两页请求头都写 `tenant_access_token` 或 `user_access_token`；支持的应用类型 Custom App、Store App。
- 概览页「鉴权说明」原话：「使用 tenant_access_token 访问多维表格资源之前，请确保你的应用已经是多维表格的所有者或者协作者，否则会调用失败」。来源：[多维表格概述](https://open.feishu.cn/document/server-docs/docs/bitable-v1/bitable-overview)。
- 偏窄之处：不一定要「加为文档应用」，应用自己用应用身份建的多维表格，应用就是所有者，概览页给了这条路。「添加文档应用」的前提是应用已开通至少一个云文档 API 权限，且发布版本的可用范围包含文档所有者。来源：[如何为应用开通云文档权限](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app)。

### B4　确认

- 新增记录页，HTTP 200 / 1254291：「同一个数据表(table) 不支持并发调用写接口」。
- 其他页措辞更宽：查询记录、新增多条页写「在同一个数据表中，并发调用了读写接口或请求过快，出现冲突」。
- 概览页：「为保证稳定性，建议对单一多维表格同时只请求一次 API 写操作」，粒度是整张多维表格而非单个数据表。1254607 的说明也说资源按单文档分配。

### B5　确认

- 新增记录页：日期「填写毫秒级时间戳」。[数据结构页](https://open.feishu.cn/document/docs/bitable-v1/app-table-record/bitable-record-data-structure-overview)：「Unix 时间戳，单位是毫秒」。
- 返回 `record.record_id`；`record_url`「本接口不返回该参数，查询记录接口将返回该参数」，`shared_url`「本接口不返回该参数，批量获取记录接口将返回该参数」。
- 提醒：各页对「谁返回链接」的描述互相绕圈。新增记录页说查询记录接口返回 `record_url`，查询记录页却说检索记录接口返回，批量获取页说 `record_url` 本接口不返回。文档里唯一有「参数 + 响应示例」的是检索记录（GET，历史接口）的 `with_shared_url` 与 `record_url`。

### B6　确认（按文档错误表）

- 新增记录页错误码表共 58 行：46 行 HTTP 200，6 行 400，5 行 403，1 行 504（504 为 1255040）。
- 文档自相矛盾：[调用 API](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-)页写业务失败时 HTTP 状态码为 400 或 500 系列。
- 旁证（不是多维表格）：不带凭证请求旧令牌接口，返回 HTTP 200 加 `{"code":10003}`，说明平台确有「HTTP 200 + 非 0 code」的返回。多维表格接口未实测，因此状态码以文档错误表为准，实现上以响应体 `code` 为准。

## C. 额度、频控与错误

### C1　部分确认

- 成立的部分：「单租户下所有企业自建应用的 API 调用总量上限」（按租户合计，页面有 A 应用 3 万加 B 应用 10 万等于 13 万的例子）；超额时「HTTP 状态码：`429`；错误码：`99991403`；错误信息：`This month's API call quota has been exceeded`」；失败的 4xx/5xx 不占用量。来源：[自建应用 API 调用量上限调整说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit)（页面最后更新 2026-06-02）。
- 「10,000 次/月」的出处：同页「生效时间」「2024 年 11 月 13 日起 … 调整为 10,000 次/月」；帮助中心[飞书商业版和企业版功能介绍](https://www.feishu.cn/hc/zh-CN/articles/255316448091)（最后更新 2026/10/12）写「基础版中，每个自然月，每个企业或组织累计最多可使用 1 万次 API 调用」。
- 不成立的部分：把 10,000 当作 2026 年 12 月已核实的数。同页「调整内容」正文写的是「2026 年 6 月份限时 100 万次」，且管理后台总量显示「100 万次（2026 年 6 月份限时）」；没有任何一页写 12 月适用哪个数。实现不要硬编码，以管理后台「费用中心 > 权益数据」显示为准。
- 另：同页「不计入调用量」名单没有多维表格，所以多维表格调用计入。

### C2　确认

- 频控页原话：「超过限制阈值时，飞书会返回 HTTP 状态码 429」；示例含 `x-ogw-ratelimit-limit`、`x-ogw-ratelimit-reset` 头与 `"code": 99991400`。来源：[频控策略](https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control)。
- 例外：「对于部分旧版 OpenAPI，你收到的 HTTP 响应可能略有不同（HTTP 状态码为 400）」。多维表格超限时实际返回 99991400 还是多维表格自己的 1254290，文档没说。
- 接口页：新增记录「50 次/秒」，查询记录「20 次/秒」。另外频控页写「多维表格暂时不支持提频」。
- 示例注释把 `x-ogw-ratelimit-limit` 写成「窗口期上限，单位：秒」，含义含糊。处理步骤只用 `x-ogw-ratelimit-reset`。

### C3　确认

- [调用 API](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-)页：「可以向飞书开放平台反馈响应头中的 `x-tt-logid` 值」。
- 实测：对多维表格记录接口、查询接口、两个令牌接口各发一次不带凭证的请求，4 个响应都带 `x-tt-logid` 和 `x-request-id`。成功响应的头没测。
- 错误码表原文（[通用错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code)）：
  - 99991663「请求所使用的访问凭证无效」；
  - 99991668「user_access_token 异常」；
  - 99991677「token expire / 当前 user token 已过期」；
  - 99991672「当前请求所属的应用未申请 API 权限」；
  - 99991679「未经用户授权…申请用户授予对应权限后重试」。
- 细节：99991663 和 99991668 还包含「该接口不支持这种令牌」的情形，不只是过期。

### C4　确认（清单不完整）

- 新增记录页：1254290「请求过快，稍后重试」；1255040（HTTP 504）「进行重试」；1254607「建议等待一段时间后重试」。
- 同样在文档里建议重试、但不在这份清单里的：1254608「建议稍后重试」；1254291（查询记录、新增多条页）「也可在报错中增加重试逻辑」；1254002（部分场景）「请尝试控制请求间隔，稍后重试」。把原清单当白名单会漏掉这几个。
- 对写接口的提醒：文档没写 1255040 超时后写入是否可能已落库，也没建议用 `client_token` 重放，盲目重试新增记录可能造成重复。

### C5　确认（带条件）

- 帮助中心[多维表格付费权益说明](https://www.feishu.cn/hc/zh-CN/articles/487931070605)（最后更新 2026/07/03）「单数据表最大行数限制」：基础版免费「2,000 行」。
- [多维表格行数扩容](https://www.feishu.cn/hc/zh-CN/articles/389918352455)（最后更新 2026/10/28）：「使用基础版或商业标准版的用户，可以在原有 2,000 行基础上，免费额外领取 1.8 万行权益」；「如果因为表单提交…调用接口等方式，行数超过了限制，系统会自动领取上述行数权益」；管理页里把它叫作「限时免费的 1.8 万行」。
- 条件：「限时」没有截止日期，所以合计 2 万是否长期有效未知。接口错误码 1254103 写「记录数量超限, 限制20,000条」，与 2,000 加 18,000 吻合。
- 另有一份开放平台公告[多维表格编辑记录增加限制校验规则](https://open.feishu.cn/document/uAjLw4CM/ugTN1YjL4UTN24CO1UjN/breaking-change/base-add-record-limit-checking-rules)（2023-12-16 生效）：单格多行文本不超过 10 万字、附件不超过 100、单选多选选项值总数不超过 5000 等，超限编辑失败。

### C6　确认

- [设置 IP 白名单](https://open.feishu.cn/document/ukTMukTMukTM/ucTMxYjL3ETM24yNxEjN)原话：「IP 白名单功能默认不开启，如需配置，则需手动配置以开启相关能力」；对 `access_token` 相关接口不生效；只支持单个公网 IPv4。

## 对三份调研文件的修正建议

1. `bitable-records.md` 第 0 节和第 10 节：把「`larksuite/oapi-sdk-nodejs`…没有 bitable 接口定义」改成「该仓库已归档并标 DEPRECATED；现行仓库是 `larksuite/node-sdk`，`code-gen/projects/bitable.ts` 含记录接口」。
2. `auth-and-tokens.md` 第 2.2 节说更新日志「206 条记录」，实际可取到 584 条（`pageSize=40` 翻页）。结论不变：仍没有旧接口的停用公告。
3. `limits-and-errors.md` 第 1.1 节的「12 月最贴近文档的读法是 10,000」与核查一致，但应保持「文档未明说」的措辞，不要写成已核实。
4. `limits-and-errors.md` 第 4.1 节的「文档说可重试」列不完整，应补 1254608、1254291、1254002（见 C4）。
5. `auth-and-tokens.md` 的「文档内部不一致」可补两条：概览页与 llms.txt 仍指向旧 tenant 接口；概览页把 v2 链接称为「新版本接口」。
