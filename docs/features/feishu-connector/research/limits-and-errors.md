# 飞书开放平台（国内版）限流、调用量额度与错误处理调研

调研日期：2026-12-04。范围：open.feishu.cn 国内版，企业自建应用（未认证、基础免费版企业），读写多维表格。
状态标记：**已核实**（官方文档有明确写法）、**未核实**（查过但没找到明确写法，下面写明查了哪些页面）、**实测**（对生产接口发了一次不带凭证的请求，非文档）。

## 0. 取证方法与来源

- 开放平台文档页是前端渲染的，在页面 URL 后加 `.md`（如 `https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control.md`）可直接取到 Markdown 原文，下文引文均出自这种原文。页面底部「最后更新于」日期取自浏览器渲染页。
- 帮助中心（www.feishu.cn/hc）页面用浏览器渲染后读取正文。
- 开放平台「API 列表」页的数据来自 `https://open.feishu.cn/api/tools/server-side-api/list`（页面加载时调用，不是文档化接口），用它核对「计入收费用量」。
- 官方 GitHub：`larksuite/node-sdk`（v1.77.0）读了 `client/token-manager.ts`。
- 搜索引擎只用来定位 URL，不当证据。

| 页面 | 最后更新 |
|---|---|
| [自建应用 API 调用量上限调整说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit) | 2026-06-02 |
| [频控策略](https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control) | 2024-10-10 |
| [通用错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code) | 2025-08-20 |
| [调用 API](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-) | 2025-01-03 |
| [新增多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_create) | 2025-07-21 |
| [飞书商业版和企业版功能介绍（帮助中心）](https://www.feishu.cn/hc/zh-CN/articles/255316448091-%E9%A3%9E%E4%B9%A6%E5%95%86%E4%B8%9A%E7%89%88%E5%92%8C%E4%BC%81%E4%B8%9A%E7%89%88%E5%8A%9F%E8%83%BD%E4%BB%8B%E7%BB%8D) | 2026-10-12 |
| [多维表格付费权益说明（帮助中心）](https://www.feishu.cn/hc/zh-CN/articles/487931070605-%E5%A4%9A%E7%BB%B4%E8%A1%A8%E6%A0%BC%E4%BB%98%E8%B4%B9%E6%9D%83%E7%9B%8A%E8%AF%B4%E6%98%8E) | 2026-07-03 |
| [多维表格行数扩容（帮助中心）](https://www.feishu.cn/hc/zh-CN/articles/389918352455-%E5%A4%9A%E7%BB%B4%E8%A1%A8%E6%A0%BC%E8%A1%8C%E6%95%B0%E6%89%A9%E5%AE%B9) | 2026-10-28 |
| [多维表格常见上限（帮助中心）](https://www.feishu.cn/hc/zh-CN/articles/485779748873-%E5%A4%9A%E7%BB%B4%E8%A1%A8%E6%A0%BC%E5%B8%B8%E8%A7%81%E4%B8%8A%E9%99%90) | 2026-03-31 |

## 1. 调用量额度

来源：[自建应用 API 调用量上限调整说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit)（下称「额度页」）。

### 1.1 数字与限时活动

**对「2024-11-13 起 10,000 次/月，某段时间限时 100 万次」的核对：**

- 「2024-11-13 起 10,000 次/月」：**已核实**。额度页「生效时间」：「**2024 年 11 月 13 日起** 飞书基础免费版内，单租户下所有企业自建应用的 API 调用总量上限调整为 **10,000 次/月**，但允许超量调用 OpenAPI。」
- 「限时 100 万次」：**已核实存在，但页面写的是 2026 年 6 月份**。额度页「调整内容」：「飞书基础免费版内，单租户下所有企业自建应用的 API 调用总量上限调整为 2026 年 6 月份限时 **100 万次**，该上限在每个自然月的 1 号刷新。」同页：「基础免费版内，未认证企业和认证企业的自建应用 API 调用总量上限均为 2026 年 6 月份限时 100 万次。」
- 限时活动的起止日期：**未核实**。额度页只写「2026 年 6 月份」，没有写具体起止日，也没写 6 月之前或之后各月。飞书官网文章（[别让API限流拖垮你养在飞书上的龙虾…](https://www.feishu.cn/content/article/7618896174031834060)，页面标注 2026-3-19，句子经网页抓取工具摘出）写：「基础免费版内，单租户下所有企业自建应用 API 调用总量上限限时调整为 100 万次，并在每个自然月 1 号刷新；商业版和企业版为 API 调用无次数限制。」没有给截止时间。Wayback 存档的额度页（2025-05 至 2026-05）只有 JS 空壳，取不到历史正文，所以活动何时开始、此前各月是否也限时，无法核实。
- **2026 年 12 月适用哪个数：文档没有明说**。已有证据：
  - 额度页（最后更新 2026-06-02，早于 12 月）只把 100 万次限定在 6 月，没有写 12 月。
  - 帮助中心「飞书商业版和企业版功能介绍」（最后更新 2026-10-12）：「基础版中，每个自然月，每个企业或组织累计最多可使用 1 万次 API 调用，超出后相关功能调用失败，次月 1 号企业或组织会恢复 1 万次的额度。管理员可以在飞书管理后台的权益数据模块查看 API 的使用情况。商业版和企业版中，API 调用无次数限制。」
  - 按这两处，12 月最贴近文档的读法是 10,000 次/月；但没有任何一页写「12 月 = 10,000」，实际额度以管理后台「费用中心 > 权益数据」显示的总量为准（额度页：「飞书基础免费版的 API 调用次数总量显示为 100 万次（2026 年 6 月份限时）」，说明该处显示当期总量）。

### 1.2 超额时的返回

额度页「提高调用量上限」：「继续调用 API 将失败，并返回以下报错信息：HTTP 状态码：`429`；错误码：`99991403`；错误信息：`This month's API call quota has been exceeded`」。

[通用错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code)：「99991403 … 本月 API 调用次数已达上限，请联系企业管理员升级飞书版本。」

生效时间：「**2024 年 12 月 3 日起** 飞书基础免费版的企业自建应用，在当月超过 API 调用量上限后，将无法继续调用计算调用量的 OpenAPI」。刷新时间：「该上限在每个自然月的 1 号刷新」。超额响应里有没有 `x-ogw-ratelimit-*` 头：**未核实**（额度页、频控页都没写）。

### 1.3 按企业还是按应用

按**租户（企业）合计**，不是每个应用各算各的。额度页：「单租户下所有企业自建应用的 API 调用总量上限」；例子：「自建应用 A 本月调用 API 3 万次、自建应用 B 本月调用 API 10 万次，则该企业的自建应用 API 调用总量为 13 万次」。

### 1.4 哪些接口不计入

- 额度页「不计入调用量的 OpenAPI」：「认证及授权、事件订阅、通讯录、飞书人事标准版、飞书人事企业版、招聘、绩效、智能门禁、飞书应用引擎、AI 能力、飞书智能伙伴创建平台」；「除下表不计算调用量的 OpenAPI 之外的其他 OpenAPI 均计算 API 调用量」。多维表格不在不计入之列。
- 获取令牌是否计入：额度页没有逐个点名令牌接口。「API 列表」页的数据接口里，`POST /open-apis/auth/v3/tenant_access_token/internal`（自建应用获取 tenant_access_token，旧版）`isCharge=false`，多维表格 49 个接口 `isCharge=true`（含新增记录、新增多条记录、查询记录、列出记录等）。这是页面数据，非正文文字。新版令牌接口 `https://accounts.feishu.cn/oauth/v3/token` 不在该列表中，是否计入：**未核实**。
- 额度页「常见问题」：
  - 「调用 API 失败，返回 4xx/5xx 错误码，是否占用企业的 API 调用量？」答「不占用。」HTTP 200 但 `code` 非 0（多维表格文档大量如此标注，见第 4 节）是否计入：**未核实**。
  - 「当开放平台调整 OpenAPI 计入调用量的规则后，是否立即生效？」答「否。当月调整 API 调用量规则在次月生效。」
  - 自定义机器人 webhook 发消息「不会」占用 API 调用量。

### 1.5 管理员在哪里看

额度页「查看 API 调用量」：「企业管理员可登录管理后台，在 **费用中心** > **权益数据** 页面查看 **API 调用次数**。」预警：「当企业内所有自建应用的 API 调用总量达到上限的 90%、100% 时，开放平台会向企业管理员以及自建应用的开发者推送预警通知」；首页「权益预警」区域也可看。「所有飞书版本开始支持通过管理后台 > 费用中心 > 权益数据 页面查看 API 调用次数」（2024-11-13 起）。

## 2. 频率限制

来源：[频控策略](https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control)。

### 2.1 分级机制

原话：「通常情况下，频控策略等级都是应用于 **每个 API**、**每个应用**、**每个租户** 的基础上。」「写入接口的频控等级会略低于读取接口」。「对于不同时间周期内的限频策略（如 1000次/分&50次/秒），请求速率达到任意上限（QPS 或 QPM）都会触发限流。」「每一个频控策略等级的具体限制值是有可能发生变化的」。

| 级别 | 基础版自建应用 | 商业版自建应用 |
|---|---|---|
| 1 | 10 次/分 | 10 次/分 |
| 2 | 20 次/分 | 20 次/分 |
| 3 | 100 次/分 | 100 次/分 |
| 4 | 1000 次/分 & 50 次/秒 | 1000 次/分 & 50 次/秒 |
| 5 | 1 次/秒 | 1 次/秒 |
| 6 | 5 次/秒 | 5 次/秒 |
| 7 | 10 次/秒 | 10 次/秒 |
| 8 | 20 次/秒 | 20 次/秒 |
| 9 | 50 次/秒 | 50 次/秒 |
| 10 | 50 次/秒 | 100 次/秒 |
| 11 | 100 次/秒 | 100 次/秒 |
| 21 | 3 次/秒 | 3 次/秒 |
| 特殊频控 | 非标准频控，需联系技术支持 | 同左 |

「自建应用根据所属企业的套餐不同，对应的频控等级有所不同。」自定义机器人另算：「单租户单机器人 100 次/分钟，5 次/秒」。

### 2.2 相关接口的限制

接口页的「接口频率限制」行只写数值（链接到频控页），不写级别号，所以「属于第几级」只能按数值对应，**级别号本身未核实**。

| 接口 | 页面写的限制 | 数值对应的级别 |
|---|---|---|
| 新增记录 `POST .../records` | 50 次/秒 | 9 或 10（基础版都是 50 次/秒） |
| 新增多条记录 `.../records/batch_create` | 50 次/秒 | 同上 |
| 更新记录 / 更新多条 / 删除记录 / 删除多条 | 50 次/秒 | 同上 |
| 查询记录 `.../records/search` | 20 次/秒 | 8 |
| 列出记录、检索记录、批量获取记录 | 20 次/秒 | 8 |
| 获取令牌（新版）`POST https://accounts.feishu.cn/oauth/v3/token` | 1000 次/分钟、50 次/秒 | 4 |
| 获取令牌（旧版）`POST /open-apis/auth/v3/tenant_access_token/internal` | 接口页（已标「历史版本，不推荐使用」）没有写频率行 | **未核实** |

频控页「如何针对应用、企业提升 API 接口频控」：「飞书开放平台暂不支持自行调整 API 接口频控。」「消息、群组、多维表格暂时不支持提频。」

### 2.3 触发频控时的响应

频控页原话：「超过限制阈值时，飞书会返回 HTTP 状态码 429」。示例：

```http
HTTP/1.1 429 Too Many Requests
x-ogw-ratelimit-limit: 100 //窗口期上限，单位：秒
x-ogw-ratelimit-reset: 52 //恢复 limit 周期，单位：秒

{ "code": 99991400, "msg": "request trigger frequency limit" }
```

- 响应头 `x-ogw-ratelimit-limit`、`x-ogw-ratelimit-reset` 文档里有，**已核实**。示例注释把 limit 的单位写成「秒」，含义含糊；处理步骤只用到 reset。
- 旧版接口：「对于部分旧版 OpenAPI，你收到的 HTTP 响应可能略有不同（HTTP 状态码为 400）」，错误码同样是 99991400。
- 处理步骤原话：「失败的响应头中包含 `x-ogw-ratelimit-reset`，使用该响应头延迟请求是解除限频的最好方法。1. 等待 `x-ogw-ratelimit-reset` 中指定的秒数。2. 重试请求。3. 若请求再次失败并出现 HTTP 429 错误码，你将会再次被限制。可以继续使用推荐的 `x-ogw-ratelimit-reset` 延迟并重试请求，直到成功。」
- [通用错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code) 99991400：「请求过于频繁，请降低请求频次。建议使用指数退避算法或其它频控策略降低对 API 的调用速率。」
- 多维表格自己还有 `1254290 TooManyRequest`「请求过快，稍后重试」（第 4 节）。超过 50 次/秒时实际返回 99991400 还是 1254290，文档没说：**未核实**。

## 3. 通用错误码与响应结构

### 3.1 响应体结构

来源：[调用 API](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-)「响应结果」「错误响应说明」。

- 「绝大多数 API 的响应体结构包括 `code`、`msg`、`data` 三个部分」；成功 `code` 为 0；「`data` 在一些操作类 API 的返回中可能不存在」。
- 「请不要依据 `msg` 来判定一个请求是否失败。」「建议根据返回的业务状态码（code）判断一个请求是否失败。」
- 「业务失败情况下，返回非 0 业务状态码，且 HTTP 状态码为 400 或 500 系列。」（多维表格各接口页的错误码表却大量标 HTTP 200，见第 8 节。）
- 失败响应可带 `error` 对象，文档示例字段：`message`、`field_violations`（参数错误）、`permission_violations`（权限错误，含 `scope` 与 `url`）、`helps`、`logid`、`troubleshooter`。「`troubleshooter` 该字段的值是一个链接，可以直接复制后用浏览器打开，页面中会给出错误原因分析和对应的解决方案。」「`logid` API 调用日志 ID」。文档示例里字段名写作 `logid`；**实测**返回的是 `error.log_id`（见 3.2），解析时两个都要兼容。
- 令牌接口的响应结构与上面不同。新版 `accounts.feishu.cn/oauth/v3/token` 成功：`{code, access_token, expires_in, token_type, scope}`；失败：`{code, error, error_description}`，没有 `msg`、没有 `data`。旧版：`{code, msg, tenant_access_token, expire}`。

### 3.2 请求追踪 ID

- 调用 API 页：「可以向飞书开放平台反馈响应头中的 `x-tt-logid` 值，以便我们协助定位问题。」
- [日志检索](https://open.feishu.cn/document/tools-and-resources/log-query-of-apps/open-api-log-query)：「**Request ID**：定位 API 调用问题的标识。可输入请求返回响应头中的`X-Request-Id`、`X-Tt-Logid`进行查询。」
- [Node SDK 调用服务端 API](https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/invoke-server-api)：「默认情况下，SDK 的 API 调用仅返回响应体中的 `data` 部分。如果您需要获取完整的响应信息，例如 `headers`（其中包含 `X-Tt-Logid` 用于问题排查），可以通过修改 `axios` 拦截器来实现。」
- 「每个响应（含成功响应）是否都带」：文档没有明说：**未核实**。文档提到的头名是 `x-tt-logid` 与 `x-request-id`。
- **实测（非文档，2026-12-04）**：对 `GET /open-apis/bitable/v1/apps/<占位>/tables/<占位>/records` 不带 Authorization 发一次请求，返回 HTTP 400，响应头含 `x-tt-logid`、`x-request-id`、`request-id`；响应体 `{"code":99991661,"msg":"Missing access token for authorization. …","error":{"troubleshooter":"…","log_id":"…"}}`。`msg` 与通用错误码表里的「Need a token」不同，印证不能依赖 `msg`。成功响应的头没有测。

### 3.3 令牌相关错误码

来源：[通用错误码](https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code)。表里没有逐码标 HTTP 状态码。

| 错误码 | 表中 msg | 文档排查建议（原话摘录） |
|---|---|---|
| 99991661 | Need a token | 「请求需要使用 token 认证。请检查请求 Header 参数 Authorization 中是否填了正确的 token。填写格式为 Bearer access_token」 |
| 99991662 | app not in use | 「检查该应用是否处于停用状态」 |
| 99991663 | Invalid access token for authorization. Please make a request with token attached | 「请求所使用的访问凭证无效。原因可能是 tenant_access_token 已过期，或当前接口不支持使用 tenant_access_token 进行身份鉴权。」「如果 API 支持 tenant_access_token，则表示 tenant_access_token 已过期，你需参考以下步骤重新获取」 |
| 99991664 | invalid app token | 「app_access_token 非法」 |
| 99991665 | invalid tenant code | 「tenant_access_token 非法」 |
| 99991668 | Invalid access token for authorization… | 「user_access_token 异常」：msg 为「Invalid access token for authorization」表示已失效，需获取或刷新；msg 为「user access token not support」表示该接口不支持 user_access_token |
| 99991671 | Invalid token: must start with t-/u- | 「当前请求使用的token格式错误，请检查后重试」 |
| 99991677 | token expire | 「当前 user token 已过期，请更新 token。」（user token，与应用身份无关） |

令牌获取接口自身的错误码：

- 旧版，通用错误码表：`10003 invalid parameter`、`10012 get app access token fail`、`10013 get tenant access token fail`、`10014 app unauthorized`「应用状态不可用，检查应用是否停用」、`10015 wrong app secret`「App Secret 错误」。
- 新版 [自建应用获取 tenant_access_token](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token)：HTTP 400 的 `20001`（请求格式不合法）、`20002`（client secret 无效）、`20009`（租户未安装应用）、`20048`（应用不存在）、`20063`、`20069`（应用未启用）、`20130`（客户端认证失败）等；`HTTP 500 / 20050`：「内部服务错误，请稍后重试，如果持续报错请联系技术支持」。
- 令牌有效期：新版页「`tenant_access_token` 的有效期最长为 2 小时」「实际有效期请以接口响应中返回的 `expires_in` 为准，请勿硬编码固定的有效期」。旧版页：「剩余有效期小于 30 分钟时，调用本接口会返回一个新的 `tenant_access_token`，这会同时存在两个有效的 `tenant_access_token`。剩余有效期大于等于 30 分钟时，调用本接口会返回原有的 `tenant_access_token`。」官方 Node SDK 在 `client/token-manager.ts` 里按 `expire * 1000 - 3 * 60 * 1000` 提前 3 分钟置为过期。

### 3.4 无权限类错误码

| 错误码 | 表中 msg | 文档说明 |
|---|---|---|
| 99991672 | Access denied. One of the following scopes is required | 「当前请求所属的应用未申请 API 权限。你可以通过返回结果确认缺失的权限…然后为应用申请所需权限。」 |
| 99991679 | Unauthorized. You do not have permission to perform the requested operation on the resource. Please request user re-authorization and try again. | 「未经用户授权，请根据错误信息中提示的缺失权限，申请用户授予对应权限后重试。」（user 身份场景） |
| 99991673 | unauthorized app | 「app状态不可用, 请检查当前租户应用安装状态」 |
| 99991676 | token no permission | 「token没有对应的权限，请检查token的权限」 |
| 99991401 | ip %s is denied by app setting | 「IP 被应用白名单限制。你需要检查应用是否开启了 IP 白名单，如果开启，则仅白名单中的 IP 地址可以正常调用 API。」 |

多维表格自己的无权限码（1254302、1254304、1254306）见第 4 节。云文档通用的 `91403 FORBIDDEN`、`91402 NOTEXIST` 在通用错误码表里，但多维表格记录接口页的错误码表里没有列：多维表格实际会不会返回它们：**未核实**。

### 3.5 其他通用码（和重试相关的）

- `1500 internal error`「内部错误，请稍后重试」；`2200 internal error`「内部服务错误，通常会在频繁调用接口的情况下出现。请降低请求速率或增加重试机制。」；`5000 internal error`「内部错误，减少调用频率，稍后再试」。
- `9499 bad request 或 invalid param`「请求参数有误…」。

## 4. 多维表格专有错误码

来源：各记录接口页的错误码表（[新增记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/create)、[新增多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_create)，另读了更新、批量更新、删除、批量删除、查询、列出、检索、批量获取各页）。「HTTP」列是文档表里标的值。「文档说可重试」列只按文档字面标，没写的不推断。

### 4.1 并发、未就绪、超时（文档提到重试的集中在这里）

| HTTP | 错误码 | 含义（文档原话） | 文档说可重试？ |
|---|---|---|---|
| 400 | 1254607 Data not ready, please try again later | 「该报错一般是由于前置操作未执行完成，或本次操作数据太大，服务器计算超时导致。遇到该错误码时，建议等待一段时间后重试。」原因列了：编辑操作频繁（「多维表格底层对数据表的处理基于版本维度的串行方式，不支持并发…不建议开发者对单个数据表进行并发请求」）；批量操作负载重（「建议开发者适当降低批量请求的 page_size 以减少请求耗时」）；资源按单文档分配，读接口含公式、排序会占资源（「并发读取一个文档下的多个数据表也可能导致该文档阻塞」） | **是**（等待一段时间后重试） |
| 200 | 1254291 Write conflict | 新增/更新/删除记录页：「同一个数据表(table) 不支持并发调用写接口，请检查是否存在并发调用写接口。写接口包括：新增、修改、删除记录；新增、修改、删除字段；修改表单；修改视图等。」新增多条/批量更新/查询记录页：「在同一个数据表中，并发调用了读写接口或请求过快，出现冲突。…确保没有并发调用多维表格读写相关接口；若操作量较大，建议在接口与接口之间增加 0.5 或 1 秒的延迟，也可在报错中增加重试逻辑，确保业务的稳定性；对于写接口，可以将接口中的查询参数 `ignore_consistency_check` 设置为 true」 | 部分页面是（「也可在报错中增加重试逻辑」）；单条新增/更新/删除页没写重试 |
| 200 | 1254290 TooManyRequest | 「请求过快，稍后重试」 | **是** |
| 504 | 1255040 请求超时 | 「进行重试」 | **是** |
| 403 | 1254608 Same API requests are submitted repeatedly | 「基于同一个多维表格版本重复提交了更新请求（传入了相同的 client_token），常见于并发或时间间隔极短的请求…建议稍后重试」（新增记录页的写法没有括号里的 client_token） | **是**（稍后重试） |
| 400 | 1254036 Base is copying, please try again later. | 「复制多维表格为异步操作，该错误码表示当前多维表格仍在复制中，在复制期间无法操作当前多维表格。需要等待复制完成后再操作。」 | 等待复制完成后再操作 |
| 200 | 1254002 Fail | 多场景。新增多条记录页：「如果单次操作的内容变更较大，请尝试在单次操作中减少数据量」「如果你并发调用了接口，请尝试控制请求间隔，稍后重试」「如果该报错偶尔发生，可能是服务器超时或不稳定，请重试解决」；还可能是 wiki 里创建的多维表格用错了创建接口、page_token 或 table_id 错误 | 有条件（「偶尔发生…请重试解决」） |
| 200 | 1255001–1255005 InternalError / RpcError / MarshalError / UmMarshalError / ConvError | 「内部错误，请联系技术支持」（1255004 只写「反序列化错误」） | 没写重试 |

### 4.2 幂等键

| HTTP | 错误码 | 含义 |
|---|---|---|
| 400 | 1254037 Invalid client token | 「幂等键格式错误，需要传入 uuidv4 格式」 |
| 400 | 1255006 Client token conflict, please generate a new client token and try again. | 「幂等键冲突，需要重新随机生成一个幂等键」 |

### 4.3 记录、表、字段不存在或 ID 错误（HTTP 均标 200）

| 错误码 | 名称 | 含义 |
|---|---|---|
| 1254040 | BaseTokenNotFound | app_token 不存在 |
| 1254041 | TableIdNotFound | table_id 不存在 |
| 1254042 | ViewIdNotFound | view_id 不存在 |
| 1254043 | RecordIdNotFound | record_id 不存在（「请通过查询记录接口获取」） |
| 1254044 | FieldIdNotFound | field_id 不存在 |
| 1254003 / 1254004 / 1254005 / 1254006 / 1254009 | WrongBaseToken / WrongTableId / WrongViewId / WrongRecordId / WrongFieldId | 对应 ID 错误 |
| 1254000 / 1254001 | WrongRequestJson / WrongRequestBody | 「请求体错误」 |

### 4.4 字段名不存在、类型不匹配

| HTTP | 错误码 | 含义 |
|---|---|---|
| 200 | 1254045 FieldNameNotFound | 「字段名称不存在。请检查：接口中字段名称和多维表格中的字段名称是否完全匹配。如果难以排查，建议你调用列出字段接口获取字段名称，因为根据表格页面的 UI 名称可能会忽略空格、换行或特殊符号等差异。」还提到：表格开启高级权限但调用身份缺少对应字段权限时也会报这个码 |
| 400 | 1254015 Field types do not match. | 「字段类型不匹配，请检查传入的记录内容是否符合对应字段类型的格式要求」 |
| 200 | 1254060–1254069 | 各类型转换失败：文本 / 数字 / 单选 / 多选 / 日期 / 复选框 / 人员 / 关联 / 超链接 / 附件（1254066 人员字段列了几种原因，含「跨应用传入了 `open_id`」） |
| 200 | 1254072 | 电话字段错误 |
| 400 | 1254074 | 双向关联字段格式非法，需要字符串数组 |

### 4.5 权限

| HTTP | 错误码 | 含义 |
|---|---|---|
| 403 | 1254302 Permission denied. | 「调用身份缺少多维表格的高级权限。」处理：给应用「添加文档应用」并授予可管理权限；添加文档应用前「需确保目标应用至少开通了一个多维表格的 API 权限」 |
| 403 | 1254304 Permission denied. | 「权限不足。请检查多维表格是否开启了高级权限，如果开启高级权限，调用身份需要有多维表格的可管理权限」 |
| 403 | 1254306 The tenant or base owner is subject to base plan limits. | 「联系租户管理员申请权益」 |
| 200 | 1254301 OperationTypeError | 「多维表格未开启高级权限或不支持开启高级权限」 |
| 200 | 1254303 | 「没有写入附件至多维表格的权限」，需先上传素材到当前多维表格 |
| 403 | 1254027 UploadAttachNotAllowed | 「附件未挂载, 禁止上传」 |

接口页「前提条件」：「调用此接口前，请确保当前调用身份（tenant_access_token 或 user_access_token）已有多维表格的编辑等文档权限，否则接口将返回 HTTP 403 或 400 状态码。」概述页「鉴权说明」：「使用 tenant_access_token 访问多维表格资源之前，请确保你的应用已经是多维表格的所有者或者协作者，否则会调用失败。」查询记录页「注意事项」：「若多维表格开启了高级权限，你需确保调用身份拥有多维表格的可管理权限，否则可能出现调用成功但返回数据为空的情况。」

### 4.6 超出容量或数量

| 错误码 | 含义 |
|---|---|
| 1254103 RecordExceedLimit | 「记录数量超限, 限制20,000条」 |
| 1254104 RecordAddOnceExceedLimit | 单次数量超限：新增记录页「限制500条」，新增多条/批量更新页「单次调用最多更新 1,000 条记录」，批量删除页「限制500条」 |
| 1254100 TableExceedLimit | 「每个多维表格中，数据表加仪表盘的数量最多为 100 个」 |
| 1254101 ViewExceedLimit | 「视图数量超限, 限制200个」 |
| 1254105 ColumnExceedLimit | 字段数量超限 |
| 1254102 / 1254106 | 文件数量超限 / 附件过多 |
| 1254130 TooLargeCell | 格子内容过大 |
| 1254030 TooLargeResponse | 响应体过大 |

## 5. 超时与重试

- **服务端超时时间**：未核实。查了：频控策略、通用错误码、调用 API、多维表格概述、各记录接口页、Node/Java SDK 调用页与常见问题页，都没有给出服务端处理超时是多少秒。文档只有 504 / 1255040「请求超时 … 进行重试」，以及 1254607 说「服务器计算超时」。
- **推荐的客户端超时**：未核实（平台页没给数字）。只有 SDK 文档里的示例：Java SDK 页「`requestTimeout` … 默认为 0 表示永不超时」「服务端接口调用的超时问题，一般均发生在 `readtimeout`（读取）阶段」，示例把 read/call 超时设成 3 分钟；这是 SDK 配置示例，不是平台推荐值。
- **退避方式**：有文字建议，没有给具体公式。99991400：「建议使用指数退避算法或其它频控策略」；429：按 `x-ogw-ratelimit-reset` 等待；1254291：「在接口与接口之间增加 0.5 或 1 秒的延迟」；2200：「请降低请求速率或增加重试机制」；概述页：「为保证稳定性，建议对单一多维表格同时只请求**一次** API 写操作。」
- **写接口超时后结果不明、是否建议用 client_token 重放**：文档**没有明确写**这条建议。文档给到的相关事实：
  - 只有「新增记录」「新增多条记录」两个接口有 `client_token` 参数，原话：「格式为标准的 uuidv4，操作的唯一标识，用于幂等的进行更新操作。此值为空表示将发起一次新的请求，此值非空表示幂等的进行更新操作。」更新记录、删除记录等页没有该参数。
  - 504 / 1255040 的建议只有「进行重试」。
  - 概述页：「对于接口的批量操作，单次最高为 1,000 条记录，且响应状态是全部成功或者失败，不存在部分成功或失败的结果。」
  - 文档没写：超时的写请求服务端是否可能已落库；`client_token` 的幂等有效期；用同一个 `client_token` 重放时返回原结果，还是返回 1254608 / 1255006（两个码的描述与这种场景的对应关系文档没说）。以上均**未核实**。

## 6. 多维表格容量上限（只报数字）

### 6.1 开放平台文档（[多维表格概述](https://open.feishu.cn/document/server-docs/docs/bitable-v1/bitable-overview)「使用限制」）

- 批量操作：「单次最高为 1,000 条记录，且响应状态是全部成功或者失败，不存在部分成功或失败的结果。」
- 单一多维表格内：字段 300（公式类型最多 100）；视图 200；数据表+仪表盘 100；高级权限自定义角色 30；高级权限协作者 200。
- 记录：「不同租户的最大支持数量不同，开放平台没有额外限制。你可以在多维表格数据表 UI 中点击查看。」
- 单次请求条数：新增多条 1,000；更新多条 1,000；删除多条 500（「单次调用中最多删除 500 条记录」）；批量获取 100；查询记录、列出记录单次最多 500 行（`page_size` 最大值 500，默认 20）。

### 6.2 单表最大记录数（帮助中心，免费版与付费版不同）

[多维表格付费权益说明](https://www.feishu.cn/hc/zh-CN/articles/487931070605-%E5%A4%9A%E7%BB%B4%E8%A1%A8%E6%A0%BC%E4%BB%98%E8%B4%B9%E6%9D%83%E7%9B%8A%E8%AF%B4%E6%98%8E)「单数据表最大行数限制」：

| 基础版免费 | 商业版 标准 | 商业版 专业 | 商业版 旗舰 | 企业版 标准 / 专业 / 旗舰 |
|---|---|---|---|---|
| 2,000 行 | 2,000 行 | 20,000 行 | 50,000 行 | 50,000 行 |

[多维表格行数扩容](https://www.feishu.cn/hc/zh-CN/articles/389918352455-%E5%A4%9A%E7%BB%B4%E8%A1%A8%E6%A0%BC%E8%A1%8C%E6%95%B0%E6%89%A9%E5%AE%B9)：
- 「使用基础版或商业标准版的用户，可以在原有 2,000 行基础上，免费额外领取 1.8 万行权益。」后文把它称作「限时免费的 1.8 万行」。
- 「如果因为表单提交、查询页新增记录、自动化/工作流运行、调用接口等方式，行数超过了限制，系统会自动领取上述行数权益。」
- 「基础版无法进行多维表格行数自助扩容操作。」「超出行数上限的数据表将无法新增记录。」
- 「单张数据表行数不能超过 200 万行，单个多维表格文件的总行数不能超过 1,000 万行。」
- 与接口页错误码 1254103「限制20,000条」数值一致（2,000 + 18,000）。

### 6.3 其他上限（[多维表格常见上限](https://www.feishu.cn/hc/zh-CN/articles/485779748873-%E5%A4%9A%E7%BB%B4%E8%A1%A8%E6%A0%BC%E5%B8%B8%E8%A7%81%E4%B8%8A%E9%99%90)，帮助中心）

数据表+仪表盘+文档合计 300；每个数据表 300 列；视图 200；单元格文本 100,000 字；单选/多选选项 10,000；人员字段（允许多选）单格 100；单元格附件 100；每表附件 20,000；单个附件 2 GB；导入表格 20 MB；复制/转换 20,000 行；评论 20,000 条。

### 6.4 请求体字节数上限

未核实。查了：多维表格概述、新增/更新/批量/查询/列出各记录接口页、搜索引擎对官方站点的检索，没有找到单次请求体大小（字节）的明确数字，也没有 HTTP 413 的说明。相关的只有 1254030（响应体过大）、1254130（格子内容过大）、1254002 里「单次操作的内容变更较大，请尝试在单次操作中减少数据量」。

免费版与付费版在接口层的差别：频控页只在级别 10 上区分基础版（50 次/秒）与商业版（100 次/秒）；记录接口页只写 50 次/秒 / 20 次/秒，没有按版本拆分。

## 7. 域名与 IP 白名单

- **接口基础域名**：`https://open.feishu.cn/open-apis/...`（[调用 API](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-) 示例；[Node SDK](https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/invoke-server-api) 的 `domain` 参数：「飞书：https://open.feishu.cn；Lark：https://open.larksuite.com」，默认 `Domain.Feishu`）。新版令牌接口在另一个域名：`https://accounts.feishu.cn/oauth/v3/token`。调用要求：「调用服务端 API 时，需要使用 HTTPS 协议、UTF-8 编码。」
- **IP 白名单**（[设置 IP 白名单](https://open.feishu.cn/document/ukTMukTMukTM/ucTMxYjL3ETM24yNxEjN)）：
  - 「IP 白名单功能默认不开启，如需配置，则需手动配置以开启相关能力。」
  - 调用流程页把它列为「（可选）设置 IP 白名单」：「仅当发起请求的源 IP 在白名单内时，飞书开放平台才会响应，否则请求将被拒绝。」所以不是必须。页面没有区分自建应用与商店应用。
  - 「IP 白名单对 API 访问凭证（access_token）相关接口不生效。」「配置后立即生效」。
  - 限制：「IP 地址只能为 IPv4 地址，不支持 IPv6 地址，且必须是公网 IP 地址。」「仅支持配置单个 IP 地址，不支持配置一个 IP 网段。」
  - 被拦时返回 `99991401`，通用错误码页教你用 `curl ifconfig.me` 等命令查出口 IP。
  - 配置入口：开发者后台 > 应用详情页 > 安全设置 > IP 白名单。
- 企业防火墙场景：[SDK 常见问题](https://open.feishu.cn/document/server-side-sdk/faq)：「非字节租户如果出现这个问题，通常是因为公司设有防火墙，需要将 open.feishu.cn 这个域名加白」。

## 8. 文档之间不一致（连接器按 `code` 而不是 HTTP 状态码或 `msg` 判断）

1. HTTP 状态码：调用 API 页说业务失败时「HTTP 状态码为 400 或 500 系列」；多维表格记录接口页的错误码表对 1254291、1254290、1254002 等标 HTTP 200，而「批量获取记录」页把 1254290、1254291（名称 LockNotObtainedError）标 400，1254607 标 500（其他页标 400）。频控页自己也说 99991400 有 429 与 400 两种。
2. 1254291 的解释在新增/更新/删除记录页与新增多条/批量更新/查询页不同（前者只说不支持并发写，后者含读与「请求过快」，并建议延迟与重试）。
3. 单次条数：1254104 在新增记录页写「限制500条」，在新增多条页写 1,000；批量删除页 500，概述页写批量操作最高 1,000。
4. 数据表数量：开放平台概述「数据表+仪表盘 100」，帮助中心常见上限「数据表+仪表盘+文档合计 300」。
5. 单表记录数：概述页「不同租户的最大支持数量不同」，接口错误码写 20,000，帮助中心按版本给出 2,000 起。
6. 1254608 的描述：新增多条/批量更新页括号写「传入了相同的 client_token」，新增记录页没有。
7. 令牌有效期复用：旧版令牌接口页写剩余有效期 ≥ 30 分钟返回原 token、< 30 分钟返回新 token 且两个并存；「获取访问凭证」页写「如果在当前凭证过期前重新获取凭证，则会拿到与原值相同的值」。
8. `error` 里的日志 ID：文档示例 `logid`，实测 `log_id`。
9. 通用错误码表 99991400/99991661 的 msg 文字与实测 msg 不同。

## 9. 未核实汇总

1. 限时 100 万次活动的具体起止日期，以及 2026 年 12 月适用的数（页面只写 2026 年 6 月；帮助中心 2026-10-12 写 1 万次/月；无页面明说 12 月）。
2. 超额（99991403）响应是否带 `x-ogw-ratelimit-*` 头。
3. 新版令牌接口 `accounts.feishu.cn/oauth/v3/token` 是否计入调用量；HTTP 200 且 `code` 非 0 的调用是否计入。
4. 记录接口所属频控级别号（只有数值）；旧版 `tenant_access_token/internal` 的频率限制；超过 50 次/秒时多维表格实际返回 99991400 还是 1254290。
5. 每个响应（含成功响应）是否都带 `x-tt-logid`。
6. 服务端超时时间；平台推荐的客户端超时。
7. 写接口超时后是否建议用同一个 `client_token` 重放；`client_token` 幂等有效期与重放返回；超时请求服务端是否已落库。
8. 多维表格是否会返回云文档通用的 91402/91403。
9. 单次请求体字节数上限（含 HTTP 413 行为）。
