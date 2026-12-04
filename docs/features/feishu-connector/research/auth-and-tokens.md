# 飞书（open.feishu.cn）自建应用鉴权与令牌调研

调研日期：2026-12-04。范围：国内版飞书，企业自建应用（Custom App），不含商店应用（ISV）和 Lark 国际版。

## 方法与约定

- 来源：open.feishu.cn 官方文档、`larksuite/node-sdk` 官方仓库、npm registry。个别条目补充了 www.feishu.cn 官方帮助中心（已在条目里标出）。
- 取文方式：飞书文档页是前端渲染，但每页 HTML 头部带 `<link rel="alternate" type="text/markdown">`，在文档 URL 后加 `.md` 即得纯 markdown 原文。下文所有文档引用都读自这份原文，不是搜索引擎摘要。
- 引用：「原话」只摘短片段，完整上下文见来源链接。结论是对原文的归纳，不是逐字照抄。
- 「未核实」：没找到明确写法的条目，列出查过的页面，不凭记忆补。

## 先看这几条

1. **tenant_access_token 和 user_access_token 现在各有新旧两版接口。** 新版统一走 `https://accounts.feishu.cn/oauth/v3/token`（OAuth 2.0 风格，令牌是 JWT，要预留 4KB）；旧版走 `open.feishu.cn/open-apis/...`。文档在旧版页面顶部都写了「本接口已成为历史版本，不推荐使用」。**没找到任何停用日期。**
2. 新版 tenant_access_token 页面**没有写**「快过期时重新获取」的行为；这条行为只在旧版页面里有明确写法（见 1.3）。
3. 官方 Node SDK（1.77.0）的 `Client` 在 app_secret 模式下取 tenant_access_token 用的仍是**旧版接口**（见 6.4）。
4. 官方文档自己有几处互相不一致（见文末「文档内部不一致」）。

---

## 1. 自建应用获取 tenant_access_token

### 1.1 新版接口（文档标为最新版）

- 结论：`POST https://accounts.feishu.cn/oauth/v3/token`，`grant_type=client_credentials`；请求体 `grant_type`、`client_id`（App ID）、`client_secret`（App Secret），可选 `scope`（空格分隔的应用身份权限；不传则用应用在目标租户已开通的应用身份权限）。`Content-Type` 推荐 `application/x-www-form-urlencoded`，兼容 `application/json`。频率限制 1000 次/分钟、50 次/秒。
- 客户端认证二选一：`client_secret_basic`（HTTP Basic）或 `client_secret_post`（请求体带 `client_secret`），同时用报 20070。
- 返回字段：`code`（0 成功）、`access_token`、`expires_in`（秒）、`token_type`（固定 `Bearer`）、`scope`（最终生效权限，为空则不返回）；失败时有 `error`、`error_description`。
- 自建应用不用传 `tenant_key`，也不能用本接口取其他租户的令牌。
- 来源：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token
- 原话：「此版本的 tenant_access_token 使用 JWT 格式」；「建议至少预留 4 KB」；「无需传入 tenant_key」；「同时使用…返回错误码 20070」（页面原意：两种认证方式只能用一种）。
- 相关错误码（同页）：20069「应用未启用」——排查建议写「请确认应用版本已发布，并由企业管理员启用应用」；20002 的排查建议写「如果刚重置过 App Secret，请使用新值」。

### 1.2 旧版接口

- 结论：`POST https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal`，JSON 请求体 `app_id`、`app_secret`；返回 `code`、`msg`、`tenant_access_token`、`expire`（秒）。支持的应用类型只有 Custom App。
- 来源：https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal
- 原话：「本接口已成为历史版本，不推荐使用」。

### 1.3 有效期与快过期时重新获取

- 有效期：新旧两版都写最长 2 小时；新版要求以返回的 `expires_in` 为准，不要硬编码。来源同 1.1、1.2。
  - 原话（新版）：「有效期最长为 2 小时」；「请勿硬编码固定的有效期」。
  - 原话（旧版）：「最大有效期是 2 小时」。
- 重新获取行为（**仅旧版页面有明确写法**）：剩余有效期小于 30 分钟时调用，返回新令牌，新旧两个令牌同时有效；大于等于 30 分钟时调用，返回原令牌。来源：1.2 的页面。
  - 原话：「会返回一个新的」、「同时存在两个有效的」（tenant_access_token）；「会返回原有的」。
  - 「新令牌返回后旧令牌还能用多久」：页面只写「同时存在两个有效」，按各自原有效期理解；没有另写旧令牌的剩余时长，不再展开。
- 新版接口（1.1）是否保留这条 30 分钟规则：**未核实**。新版页面只写「建议在服务端缓存并复用凭证，在凭证即将过期时重新获取」，没写返回新令牌还是原令牌的行为。

### 1.4 app_access_token 与它的区别，自建应用是否需要

- 区别（文档表述）：tenant_access_token 是「以应用身份调用 API」的凭证，数据范围由应用的数据权限决定；app_access_token 是「应用身份的短期令牌」。前缀：tenant 为 `t-`，app 为 `a-` 或 `t-`。
- 文档明说 app_access_token「使用场景比较少」，「一般用于商店应用获取 tenant_access_token」，平台「正在逐步统一」两个凭证。
- 自建应用也有取 app_access_token 的接口：`POST https://open.feishu.cn/open-apis/auth/v3/app_access_token/internal`，返回 `app_access_token`、`tenant_access_token`、`expire`；同样「最大有效期是 2 小时」、小于 30 分钟返回新令牌的规则。该页没有标历史版本。
- 来源：
  - https://open.feishu.cn/document/ukTMukTMukTM/uMTNz4yM1MjLzUzM（获取访问凭证）
  - https://open.feishu.cn/document/server-docs/authentication-management/access-token/app_access_token_internal
- 「自建应用是否需要」：文档没有直接回答。可确认的是接口定义：现行 v3 令牌接口（tenant 和 user 两个用途）用 `client_id`+`client_secret` 认证，不要 app_access_token；旧版 `authen/v1/oidc/access_token` 的请求头要求带 `app_access_token`（见 2.2）。所以走新版流程时不需要它，这是由接口定义推出的，不是文档明说。

---

## 2. user_access_token（OAuth 授权码流程）

### 2.1 授权页

- 结论：`GET https://accounts.feishu.cn/open-apis/authen/v1/authorize`。参数：`client_id`（必填）、`response_type=code`（必填）、`redirect_uri`（必填，需 URL 编码且须已在后台配置）、`scope`（空格分隔、区分大小写）、`state`、`code_challenge`、`code_challenge_method`、`prompt=consent`。一次最多请求 200 个 scope。回调带 `code` 和 `state`；用户拒绝时带 `error=access_denied`。授权码有效期 5 分钟，只能用一次。
- scope 是增量的：用户授予的权限累积，新生成的令牌含历史已授予的全部权限；授权页只展示本次新增的权限。
- 来源：https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code ，以及 https://open.feishu.cn/document/sso/web-application-end-user-consent/guide
- 原话：「授权码的有效期为 5 分钟，且只能被使用一次」；「应用最多一次可以请求用户授予 200 个 scope」；「用户授予应用的权限是累积的」。

### 2.2 换令牌接口：现行版本与旧版

- 结论（现行推荐）：**v3**，`POST https://accounts.feishu.cn/oauth/v3/token`。`grant_type=authorization_code`，请求体 `client_id`、`client_secret`、`code`，可选 `redirect_uri`、`code_verifier`、`scope`（只能缩减，且须是授权时 scope 的子集）。`Content-Type` 推荐 `application/x-www-form-urlencoded`，兼容 JSON。频率 1000 次/分钟、50 次/秒。
  - 来源：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3
  - 原话：「均属于 Confidential Client」（指通过开放平台创建的应用），「需要填写 client_secret」。
- v2：`POST https://open.feishu.cn/open-apis/authen/v2/oauth/token`，JSON 请求体，页面标题「获取 user_access_token（v2 版本）」，顶部写「本接口已成为历史版本，不推荐使用」，并列出迁移到 v3 的差异：换端点；v3 会拒绝「授权时没传 code_challenge、换令牌时传了 code_verifier」的请求，v2 不拒绝；其余请求参数和响应结构与 v2 一致。
  - 来源：https://open.feishu.cn/document/authentication-management/access-token/get-user-access-token
- v1：`POST https://open.feishu.cn/open-apis/authen/v1/access_token`（返回用户信息）和 `POST https://open.feishu.cn/open-apis/authen/v1/oidc/access_token`（不再返回用户信息）。两页顶部都写「本接口已成为历史版本，不推荐使用」。请求头要求 `Authorization: Bearer <app_access_token>`，请求体 `grant_type`、`code`，不带 client_id/secret。
  - 来源：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/oidc-access_token/create ，https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/access_token/create
- **停用日期：未核实。** 上述四个页面（v1 两个、v2、v3）、通用错误码页、更新日志（https://open.feishu.cn/changelog ，我把页面加载出的 206 条记录，2020-03 至 2026-11，按 `access_token`、`user_access_token`、`tenant_access_token`、`oauth/v3`、`JWT`、`offline_access`、`refresh_token`、`App Secret`、`授权码`、`PKCE` 这些关键词扫过，命中的只有 2021 至 2023 年的无关条目）里都没有找到旧版的停用日期或下线公告；文档只写「不推荐使用」。注意：更新日志是滚动加载页面后做的关键词扫描，不是逐条通读，也没扫「下线」「弃用」这类通用词。

### 2.3 有效期、refresh_token

- user_access_token：「有效期为两小时左右」（获取访问凭证页），成功响应里的 `expires_in` 示例值 7200，且注明「非固定值」，要按响应值判断。来源：https://open.feishu.cn/document/ukTMukTMukTM/uMTNz4yM1MjLzUzM ，及 2.2 的 v3 页。
- refresh_token 有效期：响应里有 `refresh_token_expires_in`（秒），示例值 604800（7 天），页面注明「非固定值」。**官方没给出固定天数**；旧版 oidc 页写「一般是30天左右，需要以返回结果为准」，示例 `refresh_expires_in` 为 2591999。另有一条硬上限：用户授权满 365 天后必须重新授权（见下）。
- 一次性：是。「`refresh_token` 仅能被使用一次」；刷新时返回新的 refresh_token，「原 `refresh_token` 立即失效」；重复使用报 20073；原 user_access_token 不受影响，到期前仍可用。文档没有写宽限期或并发刷新的容错说明。
- 来源：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3
- 原话：「用户授权应用 365 天后」，应用必须通过用户「重新授权」的方式取得新令牌；refresh_token 到期后继续刷新报 20037。

### 2.4 是否需要 offline_access

- 结论：需要，才发 refresh_token。要在开发者后台「权限管理」开通 `offline_access`，并在发起授权时把它写进 `scope`。
- 另有一个开关：后台「安全设置」里有「刷新 user_access_token」开关，页面说「如果你看不到此开关则无需关注，其默认处于开启状态」，配置后「需要发布应用使配置生效」。
- 来源：refresh-user-access-token-v3（同 2.3）；v3 换令牌页（同 2.2）的返回字段说明。
- 原话：refresh_token 字段「仅在请求成功且用户授予 offline_access 权限时返回」；授权链接的 scope 参数「必须拼接 offline_access」。
- `offline_access` 是否属于需管理员审核的权限：**未核实**。API 权限列表页（https://open.feishu.cn/document/server-docs/application-scope/scope-list）是动态组件，`.md` 原文只有一个空标签，拿不到内容。

### 2.5 重定向地址怎么配

- 结论：开发者后台 → 开发配置 →「安全设置」→「重定向 URL」→ 添加。可配多个，一个应用最多 300 个。授权页的 `redirect_uri` 必须在这个列表内，否则跳转失败页，返回 `redirect_uri unmatch`（code 2000）。换令牌时传的 `redirect_uri` 要与授权时一致，不一致报 20071。
- 细节：配置里 `?` 或 `#` 后缀不生效；「不支持」动态路由下的 URL。官方 Go 示例里的回调是 `http://localhost:8080/callback`，注释写「请先添加该重定向 URL」。
- 来源：https://open.feishu.cn/document/uYjL24iN/uYjN3QjL2YzN04iN2cDN ；示例见 get-user-access-token-v3 页的代码示例。
- 文档没写 https 是否必须、是否限制 localhost：**未核实**（上面这两页没有相关说明）。

### 2.6 PKCE

- 结论：支持。授权页 `code_challenge`（可选）+ `code_challenge_method`（`S256` 推荐，`plain` 默认）；换令牌时带 `code_verifier`（43–128 字符，字符集 A-Z a-z 0-9 - . _ ~）。校验失败报 20049。「使用 PKCE 时，该值为必填项」。
- 来源：授权页（2.1）；v3 换令牌页（2.2）。
- 原话（v3 页）：「Public Client 未开放注册，仅飞书官方 MCP 应用是 Public Client」。即自建应用都是 Confidential Client，PKCE 对自建应用是可选的加固，不是替代 client_secret。
- 授权页里还有一句和 v3 不符的话，见文末「文档内部不一致」第 2 条。

### 2.7 其他会影响实现的点

- 用户必须在应用的可用范围内，否则换令牌报 20010（「用户无应用使用权限」）。来源：v3 换令牌页。
- 响应里 `scope` 是实际生效的权限，「服务端会根据情况对申请的 scope 进行裁剪」，要以它为准。
- 令牌长度：新版 `access_token`、`refresh_token` 「一般在 1~2KB 之间」，建议预留 4KB。新版 user_access_token 示例以 `eyJ` 开头，旧版接口返回的以 `u-` 开头。来源：v3 换令牌页；获取访问凭证页。
- 用 user_access_token 调接口缺权限时返回 99991679，提示重新授权。来源：浏览器网页接入指南（2.1）。

---

## 3. 权限（scope）机制

### 3.1 怎么申请、分哪几类

- 开发者后台 → 开发配置 → 权限管理 → 开通权限。权限按调用身份分两类，要在不同页签分别申请：**应用身份权限**（tenant_access_token）和**用户身份权限**（user_access_token）。权限以应用为维度，每个应用独立。
- tenant 身份的数据范围：通讯录、飞书人事等权限，用 tenant_access_token 调用时还要配置应用的数据权限；用 user_access_token 时「可读写的数据范围与用户本人可读写的数据范围一致，无需单独配置数据权限」。
- 来源：https://open.feishu.cn/document/ukTMukTMukTM/uQjN3QjL0YzN04CN2cDN ；https://open.feishu.cn/document/home/introduction-to-scope-and-authorization/configure-app-data-permissions

### 3.2 哪些要管理员审核

- 结论：自建应用的权限分「免审权限」和「需审核权限」。免审权限「无需审核，申请后立即生效」；需审核权限「需要创建版本并提交审核」，由应用管理员审核通过后才生效。哪些权限算需审核，由企业管理员按本企业的数据管控配置，平台有推荐规则（文档只引了一篇帮助中心文章，权限逐项清单在动态的权限列表页，拿不到，见 2.4）。
- 来源：https://open.feishu.cn/document/ukTMukTMukTM/uQjN3QjL0YzN04CN2cDN
- 原话：「应用开发者申请的权限需要通过 租户管理员 的审核」。

### 3.3 自建应用发版是否要审核；未认证 / 个人创建的企业

- 默认要。基本信息、权限范围、应用功能、事件订阅等变更时，「都需要发布新的应用版本」，并「通过企业管理员的审核后才能生效」；这类应用「无需飞书团队审核」，只由企业管理员审。
  - 来源：https://open.feishu.cn/document/home/intro-to-custom-app-review ；https://open.feishu.cn/document/home/introduction-to-custom-app-development/self-built-application-development-process
- 管理员可免审：可对具体应用开启「免审」开关，或设置「自建应用免审规则」；关闭后所有自建应用发布都要审核。来源：intro-to-custom-app-review 页「企业管理员设置应用免审发布」一节。
- 帮助中心补充（www.feishu.cn，官方，非 open.feishu.cn）：「免审开发者」有一条默认规则，原文大意是应用范围与管理范围均为「全部」的应用管理员，其发布的应用可免审；「小范围使用免审」默认开启、默认可用成员 10 人（0 表示仅所有者）。来源：https://www.feishu.cn/hc/zh-CN/articles/374230668270 （页面是前端渲染，我从页面内嵌的正文数据里提取的文字）。
- 个人用户：开放平台更新日志 2023-09-19（工具类）写「使其创建的自建应用均可免审发布（其中应用权限申请后即可立即开通）」。来源：https://open.feishu.cn/changelog?abilityType=Tool 。这条说的是「飞书个人用户」，不是「未认证企业」。
- **「未认证企业本身发版是否要审核」：未核实。** 查过 intro-to-custom-app-review、self-built-application-development-process、申请 API 权限页、帮助中心发版审核指南，都没有按「企业是否认证」区分审核规则。唯一一处提到「未认证」的是测试企业：「测试企业的版本…固定为未认证的基础版」，且「仅用于免审测试应用」，测试企业里开通的权限不会带到正式版（来源：https://open.feishu.cn/document/home/introduction-to-custom-app-development/testing-enterprise-and-personnel-functions 与申请 API 权限页）。
- 调试期的免审办法（申请 API 权限页）：用应用开发者自己的 user_access_token 调试时，部分权限无需发布（更新日志 2023-07-31 写「敏感权限除外，如通讯录权限」）；或建测试企业。

### 3.4 权限变更后是否要重新发版

- 结论：需审核的权限，申请后必须创建版本、提交、审核通过才生效。免审权限文档写「申请后立即生效」。
- 同时文档对「权限范围变更」有一句总述：变更都需要发布新版本并通过审核后生效。浏览器网页接入指南第二步写「在权限管理模块内进行申请开通，并发布应用使配置生效」。
- 这几处并存，文档没有调和。**免审权限的变更是否也要发版**：按表格字面是立即生效，按总述是要发版；**未核实**哪个是实际行为。
- 数据权限（应用身份的通讯录等）：配置后需要发布应用并等审核通过才生效（configure-app-data-permissions 页：「需要发布应用并等待应用审核人员通过审核」）。
- 用户授权侧：授权页 `scope` 里的权限必须已在后台申请，否则用户会遇到 20027 报错（授权页 2.1）。

---

## 4. App Secret

- 能否重置：能。开发者后台「凭证与基础信息」页可「查询或重置秘钥」。来源：https://open.feishu.cn/document/ukTMukTMukTM/uYTM5UjL2ETO14iNxkTN/terminology
- **重置后旧 secret 是否立即失效：未核实。** 查过：通用参数页（上面那页）、新版 tenant_access_token 页（只有 20002 的排查建议「如果刚重置过 App Secret，请使用新值」，这是暗示，不是对旧值失效时点的明确说明）、通用错误码页（10015 wrong app secret）、`how-to-obtain-app-id` 排障页、服务端 SDK 常见问题页，以及两次针对该问题的搜索。
- 是否支持「新旧 secret 并存的轮换」：**未核实**，没找到相关文档。
- 文档对 secret 的使用要求：「只能保存在应用服务端」，不要写进前端代码、客户端安装包或日志（新版 tenant_access_token 页）。

---

## 5. 请求头与基础域名

- API 基础域名：`https://open.feishu.cn/open-apis/...`。OAuth 授权页和令牌端点在 `https://accounts.feishu.cn`（`/open-apis/authen/v1/authorize` 和 `/oauth/v3/token`）。国际版 Lark 是另一套域名（`open.larksuite.com`），不在本次范围。
- 请求头：`Authorization: Bearer <access_token>`（tenant 或 user 的令牌都一样），`Content-Type: application/json; charset=utf-8`；须 HTTPS、UTF-8。
- 来源：https://open.feishu.cn/document/ukTMukTMukTM/ukDNz4SO0MjL5QzM/get- ；https://open.feishu.cn/document/ukTMukTMukTM/uMTNz4yM1MjLzUzM
- 原话：「该值需要增加 Bearer<空格> 前缀」；「请勿在应用前端使用访问凭证」。
- 响应约定：`code` 为 0 成功，不要依据 `msg` 判断；失败时可用响应头 `x-tt-logid` 向平台反馈。
- 与令牌相关的通用错误码（来源：https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code ）：99991661（缺 token）、99991663（tenant 令牌无效或过期，或接口不支持 tenant 身份）、99991668（user 令牌无效）、99991677（user 令牌过期）。
- IP 白名单：默认不开启，开启后不在名单内的请求被拒（99991401），且「对 API 访问凭证（access_token）相关接口不生效」。只支持单个公网 IPv4，不支持网段。来源：https://open.feishu.cn/document/ukTMukTMukTM/ucTMxYjL3ETM24yNxEjN

---

## 6. 官方 Node SDK（@larksuiteoapi/node-sdk）

以下只列事实。

### 6.1 许可证

- MIT。来源：npm registry（https://registry.npmjs.org/@larksuiteoapi/node-sdk ，`license` 字段）；仓库 package.json；GitHub 仓库元数据（SPDX `MIT`）；README「LICENSE」一节写「MIT」。仓库：https://github.com/larksuite/node-sdk （未归档，最近一次推送 2026-11-23）。

### 6.2 最近版本与发布日期

- 最新（dist-tag `latest`）：**1.77.0，2026-11-23 05:54 UTC 发布**（npm registry `time` 字段）。往前依次：1.76.0（2026-10-16）、1.75.0（2026-10-12）、1.74.0（2026-09-14）、1.73.3（2026-09-04）。另有 `beta` 1.57.0-beta.1、`alpha` 1.51.0-alpha.0。
- GitHub 上没有 release 和 tag（API 返回空列表），版本信息以 npm 为准。`main` 最新提交是 2026-11-23 04:54 UTC 的「feat: support ClientAssertion authentication for ISV apps (#235)」，比 1.77.0 发布早一小时；我没有拉取 npm 压缩包做逐文件对照，下面 6.4 引用的源码是 `main` 分支的，与 1.77.0 的对应关系是按时间推断的。

### 6.3 支持的 Node 版本

- 官方文档写：「开放平台 NodeJS SDK 支持 Node 10.0.0 及以上」。来源：https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/preparation-before-development
- package.json 没有 `engines` 字段，README 也没有写 Node 版本；`tsconfig.json` 的 `target` 是 `es6`。依赖含 `axios ^1.16.0`、`ws ^8.19.0`、`protobufjs ^7.2.6`、`qs ^6.14.2`、`lodash.*`。
- 在 Node 22 上的实际兼容性：**未核实**（我没有安装或运行）。

### 6.4 是否自动管理 tenant_access_token

- 是。文档：SDK「默认会自动管理」tenant_access_token 的获取、缓存和刷新，只需给 `appId`、`appSecret`；缓存到 `Cache`（可自定义，默认内存缓存按 App ID 隔离），并在 `expire` 基础上「提前 3 分钟」置为失效；`disableTokenCache: true` 可关闭，关闭后每次调用须自己传令牌，否则报 99991661。来源：https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/invoke-server-api （「Token 的自动获取、缓存与刷新」一节）。
- 源码事实（`client/token-manager.ts`，main）：app_secret 模式下请求的是旧版接口 `${domain}/open-apis/auth/v3/tenant_access_token/internal`，用 `app_id`/`app_secret`，缓存过期时间取 `expire` 减 3 分钟。使用 `/oauth/v3/token` 的只有「ClientAssertion」模式（`clientAssertionProvider`，README 标题写「for ISV apps」，源码里对非商店应用分支也有 jwt-bearer 处理；这部分在 open.feishu.cn 文档侧是否有说明，**未核实**）。
  - 来源：https://github.com/larksuite/node-sdk/blob/main/client/token-manager.ts

### 6.5 user_access_token 在 SDK 里的处理

- `lark.withUserAccessToken(token)`：调用时传入用户令牌，SDK 不替你获取或刷新（文档「使用 withUserAccessToken 代表用户调用」一节，同 6.4 的文档页）。
- `client.userAccessToken`（源码 `client/user-access-token.ts`）：内部走旧版 `authen oidcAccessToken` / `oidcRefreshAccessToken` 接口（即 2.2 的 v1 oidc），带缓存，有 refresh_token 时自动刷新，缓存过期时间提前 3 分钟校准。
- `client.accessToken`（源码 `client/access-token.ts`）：走新版 `{oauthBaseUrl}/oauth/v3/token`，方法 `retrieveByAuthorizationCode({code, redirectUri, codeVerifier, scope})` 和 `refresh({refreshToken, scope})`，返回 `accessToken`、`expiresIn`、`refreshToken`、`refreshTokenExpiresIn`、`scope`；该文件内只发请求，没有缓存逻辑。我在 README 和 open.feishu.cn 的 Node SDK 两个页面（preparation-before-development、invoke-server-api）里搜这个方法名，没有搜到，即没有看到文档化的说明。

---

## 未核实清单

| 条目 | 查过的页面 / 状态 |
|---|---|
| 旧版接口（v1 / v2 / 旧 tenant）的停用日期 | v1 两页、v2 页、v3 页、旧 tenant 页、通用错误码页、更新日志关键词扫描；只有「不推荐使用」 |
| 新版 tenant_access_token 在剩余不足 30 分钟时的重新获取行为 | 新版 tenant_access_token 页；只在旧版页有明确写法 |
| `offline_access` 是否要管理员审核 | scope-list 页是动态组件，拿不到内容 |
| 重定向 URL 是否要求 https、是否允许 localhost | 重定向 URL 配置页、授权页、网页接入指南 |
| 未认证企业本身发版是否免审 | 发版审核页、开发流程页、申请 API 权限页、帮助中心；只有个人用户（更新日志）和测试企业的相关说明 |
| 免审权限变更是否也要发版 | 申请 API 权限页表格与发版审核页总述并存且未调和 |
| 重置 App Secret 后旧值是否立即失效；是否支持新旧并存轮换 | 通用参数页、新版 tenant 页、通用错误码页、how-to-obtain-app-id、SDK 常见问题页、两次搜索 |
| refresh_token 的固定有效期天数 | 文档只给 `refresh_token_expires_in` 示例（604800）和「非固定值」；旧版写「30 天左右」；365 天为重新授权上限 |
| Node SDK 在 Node 22 上的实际兼容性 | 官方只写「Node 10.0.0 及以上」，未运行验证 |
| ClientAssertion（keyless）模式在 open.feishu.cn 文档侧的说明 | 只在 SDK 源码和 README 链接里看到，未查飞书文档 |

## 文档内部不一致（实现时要留意）

1. 「获取访问凭证」概述页写「如果在当前凭证过期前重新获取凭证，则会拿到与原值相同的值」，旧版 tenant 页写剩余不足 30 分钟时会返回新值。以接口页的 30 分钟规则为准更具体；概述页的说法偏笼统。
2. 授权页（obtain-oauth-code）的 `code_challenge` 说明写「可以暂时搭配 获取 user_access_token（v2 版本）换取 Token。后续将尽快支持最新的 Token 端点」；而 v3 换令牌页自己已带 `code_verifier` 参数并说明 PKCE 用法。两处对「v3 是否已支持 PKCE」的说法不一致。
3. 浏览器网页接入指南（sso/web-application-end-user-consent/guide）的第六、八步仍写 v2 端点 `open-apis/authen/v2/oauth/token`，而 v2 页面已标历史版本。
4. v1 页顶部「请使用最新版本」的链接指向 `get-user-access-token`（即 v2 页），而 v2 页再指向 v3，需要跳两次才到现行版本。
5. 官方 Node SDK 的默认 tenant 令牌路径仍是旧接口（6.4），与文档把旧接口标为历史版本的状态并存。

## 来源清单

- 新版 tenant_access_token：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token
- 旧版 tenant_access_token：https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal
- 自建应用 app_access_token：https://open.feishu.cn/document/server-docs/authentication-management/access-token/app_access_token_internal
- 获取访问凭证：https://open.feishu.cn/document/ukTMukTMukTM/uMTNz4yM1MjLzUzM
- 获取授权码：https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code
- 获取 user_access_token（v3）：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3
- 获取 user_access_token（v2）：https://open.feishu.cn/document/authentication-management/access-token/get-user-access-token
- 获取 user_access_token（v1 oidc）：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/oidc-access_token/create
- 获取 user_access_token（v1）：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/access_token/create
- 刷新 user_access_token（v3）：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3
- 刷新 user_access_token（v2）：https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token
- 浏览器网页接入指南：https://open.feishu.cn/document/sso/web-application-end-user-consent/guide
- 配置重定向 URL：https://open.feishu.cn/document/uYjL24iN/uYjN3QjL2YzN04iN2cDN
- 申请 API 权限：https://open.feishu.cn/document/ukTMukTMukTM/uQjN3QjL0YzN04CN2cDN
- 配置应用数据权限：https://open.feishu.cn/document/home/introduction-to-scope-and-authorization/configure-app-data-permissions
- 发布与审核自建应用：https://open.feishu.cn/document/home/intro-to-custom-app-review
- 企业自建应用开发流程：https://open.feishu.cn/document/home/introduction-to-custom-app-development/self-built-application-development-process
- 测试企业与人员：https://open.feishu.cn/document/home/introduction-to-custom-app-development/testing-enterprise-and-personnel-functions
- 自建应用发版审核指南（帮助中心）：https://www.feishu.cn/hc/zh-CN/articles/374230668270
- 通用参数：https://open.feishu.cn/document/ukTMukTMukTM/uYTM5UjL2ETO14iNxkTN/terminology
- 调用 API：https://open.feishu.cn/document/ukTMukTMukTM/ukDNz4SO0MjL5QzM/get-
- 通用错误码：https://open.feishu.cn/document/server-docs/api-call-guide/generic-error-code
- 设置 IP 白名单：https://open.feishu.cn/document/ukTMukTMukTM/ucTMxYjL3ETM24yNxEjN
- 更新日志：https://open.feishu.cn/changelog
- Node SDK 开发前准备：https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/preparation-before-development
- Node SDK 调用服务端 API：https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/invoke-server-api
- Node SDK 仓库：https://github.com/larksuite/node-sdk
- npm 包元数据：https://registry.npmjs.org/@larksuiteoapi/node-sdk
