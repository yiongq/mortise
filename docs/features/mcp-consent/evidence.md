# mcp-consent · evidence

这里放这份 spec 依赖的第三方事实，和动手前先跑的探针。Casdoor 的源码事实读的是 v4.30.0 标签（https://github.com/casdoor/casdoor/tree/v4.30.0 ）。

## 事实

### E1 · MCP 授权规范对客户端注册和确认页的要求
结论：MCP 规范 2025-11-25 版的授权一节：客户端和授权服务器「应当」支持客户端元数据网址（client_id 本身是一个 https 地址，授权服务器去取那里的说明文件），「可以」支持动态注册；授权服务器在元数据里用 `client_id_metadata_document_supported`、`registration_endpoint` 声明支持哪种。跳回地址只能是本机地址或 https。规范明说客户端元数据网址挡不住本机跳回地址的冒充（谁都能自称某客户端、在本机随便开个端口当跳回地址），所以授权服务器「必须」在授权时清楚显示跳回地址的主机名，「应当」对只跳回本机的客户端加额外提醒；用固定客户端编号去连上游授权服务器的 MCP 代理，「必须」对每个动态注册的客户端先征得用户同意。
一手来源：https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization （「Client Registration Approaches」「Client ID Metadata Documents」「Redirect URI」相关的安全一节、「Localhost Redirect URI Risks」）
核查：核实，起草会话 2026-12-12 读规范原文。
什么时候重核：MCP 规范出新版本时；这份 spec 开工前。

### E2 · Casdoor 的动态注册：名字和跳回地址都是自报的，还会放出设备码
结论：组织开了动态注册（`dcrPolicy` 不是 `disabled`），任何人能调 `/api/oauth/register`；跳回地址只挡 `javascript:` 这类脚本地址，别的都收；应用的显示名就是请求里的 `client_name`；允许的授权方式含设备码。
一手来源：`object/oauth_dcr.go` → `RegisterDynamicClient`、`checkDcrClientMetadata`、`newDynamicClientApplication`、`dcrGrantTypes`。
核查：核实（源码），起草会话 2026-12-12。
什么时候重核：升级 Casdoor 时。

### E3 · Casdoor 自带的授权确认页达不到你定的要求
结论：Casdoor 只在应用配了自定义权限范围、并且用户还没答过时才弹确认页（`object/user_scope.go` → `CheckConsentRequired`）；动态注册建出的应用没有自定义权限范围（`newDynamicClientApplication` 里 `Scopes` 是空的，也没有 `CustomScopes`），所以根本不弹。弹的时候，页面只显示应用的显示名和主页地址（`web/src/pages/auth/ConsentPage.tsx`），这两样都是客户端自报的；不显示跳回地址，不分「自称」「已核实」，同一个应用答过一次就不再问。
一手来源：上面两个文件。
核查：核实（源码），起草会话 2026-12-12。
什么时候重核：升级 Casdoor 时。

### E4 · Casdoor 支持客户端元数据网址，但建在内置组织里
结论：Casdoor 认 https 开头、带路径的 client_id 当元数据网址，去取说明文件（16 KiB、5 秒超时），显示名写成「名字（域名）」；但这要求内置组织 `built-in` 开着动态注册，建出的应用也挂在内置组织下（`cimdOrganization = "built-in"`）。内置组织的用户是 Casdoor 的全局管理员。
一手来源：`object/oauth_cimd.go` → `IsClientIdMetadataUrl`、`IsClientIdMetadataDocumentSupported`、`GetApplicationByClientIdMetadata`；内置组织的含义见 `object/user.go` 里给内置组织加用户时的报错文案。
核查：核实（源码），起草会话 2026-12-12；开了它对内置管理员登录有什么影响没实测。
什么时候重核：升级 Casdoor 时。

### E5 · Mortise 现在只认事先登记的客户端，取数脚本只认平台凭证加调用者令牌
结论：OAuth 访问令牌的 `azp` 必须在服务配置 `oauth.organizations.<组织>.clients` 这张固定名单里（`packages/server/src/token.ts` → `verifyOAuthAccessToken`），动态注册的客户端每个编号都不同，进不了这张名单。HTTP 工具接口 `POST /api/v1/tools/{tool}` 只认平台凭证加调用者令牌（`packages/server/src/http.ts` → `createHttpApp` 里的 `authenticate`），不认 OAuth 访问令牌；技能包的取数脚本读 `MORTISE_PLATFORM_TOKEN`、`MORTISE_ACTOR_TOKEN`（`skill-packs/manufacturing/shared/scripts/mortise_fetch.py`）。所以用飞书登录接上 MCP 的同事，取数脚本没有凭据可用，晨报和保养工单的脚本跑不起来。
一手来源：上面三个文件和函数。
核查：核实，起草会话 2026-12-12 读代码。
什么时候重核：这份 spec 开工前。

## 探针

### P1 · 授权服务用现成库能不能接进 Mortise
做什么：读 `oidc-provider`（panva/node-oidc-provider）的文档和源码，确认四件事：许可证；能不能只当 OAuth 授权服务器用、发给资源地址的 JWT 访问令牌；动态注册、PKCE、续期令牌轮换、客户端元数据网址各支持到什么程度；确认页能不能完全由我们自己渲染。再写一个小程序把它挂进 Hono 的同一个 Node 服务，过 Mortise 的主机白名单。只读和本机实验，不动 owner 账号，起草会话因用量没跑。
结果是 X 就改什么：四件都行 → D2 照推荐；不支持客户端元数据网址 → D3 改成在它外面自己取说明文件，或 D2 改推荐手写；挂不进 Hono → D2 改推荐手写最小子集。
实际结果：（没跑。）

### P2 · 各家客户端实际怎么注册、跳回到哪
做什么：在 owner 的 Mac 上起一个本机的测试授权服务器（P1 的小程序），分别用 Claude Code、Codex、Cursor 连它，记下每家用动态注册还是元数据网址、报的名字、跳回地址长什么样、会不会用续期令牌、拒绝后怎么提示。要用 owner 装的客户端，起草会话没跑。
结果是 X 就改什么：都用本机跳回地址 → 「代价和已知限制」照写（这几家都只能标自称）；有一家只支持事先登记 → 加一条：给这家在服务配置里登记一个固定客户端，出新卡；有一家不处理续期令牌 → 访问令牌过期后要重新授权，写进手册。
实际结果：（没跑，待 owner 同意。）

### P3 · 从 Mortise 的授权入口跳 Casdoor 登录再回来
做什么：feishu-login 配好后，在本机用审批页已有的公司账号登录（`packages/server/src/web-oidc.ts`）当上游登录：未登录访问 `/oauth/authorize` → Casdoor 飞书登录 → 回到确认页；同时看 Casdoor 给审批页客户端发的续期令牌多久有效。
结果是 X 就改什么：回得来、续期令牌够长 → spec 不改；Casdoor 续期令牌太短 → 「接口」第 4 节续期时找 Casdoor 换角色的做法改成「续期不找 Casdoor，角色在授权时定、改角色要重新授权」，出新卡。
实际结果：（没跑，依赖 feishu-login 的 P1。）

### P4 · 开着沙箱的 Claude Code 里，取数脚本能不能用个人取数令牌
做什么：按 D4 的推荐，把个人取数令牌放进 Claude Code 的环境变量，开着沙箱跑晨报的取数脚本，连 `https://<服务域名>`。
结果是 X 就改什么：能取数 → spec 不改；沙箱挡了网络 → 照 morning-brief 定的代理做法写进 README。
实际结果：（没跑，依赖 deploy-tunnel 上线。）
