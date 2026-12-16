# mcp-consent · evidence

这里放这份 spec 依赖的第三方事实，和动手前先跑的探针。Casdoor 的源码事实读的是 v4.30.0 标签（https://github.com/casdoor/casdoor/tree/v4.30.0 ）。

## 事实

### E1 · MCP 授权规范对客户端注册和确认页的要求
结论：MCP 规范 2025-11-25 版的授权一节：客户端和授权服务器「应当」支持客户端元数据网址（client_id 本身是一个 https 地址，授权服务器去取那里的说明文件），「可以」支持动态注册；授权服务器在元数据里用 `client_id_metadata_document_supported`、`registration_endpoint` 声明支持哪种。跳回地址只能是本机地址或 https。规范明说客户端元数据网址挡不住本机跳回地址的冒充（谁都能自称某客户端、在本机随便开个端口当跳回地址），所以授权服务器「必须」在授权时清楚显示跳回地址的主机名，「应当」对只跳回本机的客户端加额外提醒；用固定客户端编号去连上游授权服务器的 MCP 代理，「必须」对每个动态注册的客户端先征得用户同意。
一手来源：https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization （「Client Registration Approaches」「Client ID Metadata Documents」「Redirect URI」相关的安全一节、「Localhost Redirect URI Risks」）
核查：核实，2026-12-16 对照 2025-11-25 版和当前授权规范复核。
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

### E4 · Casdoor 支持客户端元数据网址，开关就是组织的动态注册
结论：Casdoor 认 https 开头、带路径的 client_id 当元数据网址，去取说明文件（16 KiB、5 秒超时），显示名写成「名字（域名）」，跳回地址和授权方式取说明文件里写的。认不认看的是这次授权请求所在组织的 `dcrPolicy`（没给组织时才看内置组织 `built-in`）；也就是说，要用它就得把那个组织的动态注册打开，E2 那些问题跟着来。建出的应用存在内置组织下、标成共享，用到某个组织时再套上那个组织默认应用的登录方式和样式。
一手来源：`object/oauth_cimd.go` → `IsClientIdMetadataUrl`、`IsClientIdMetadataDocumentSupported`、`GetApplicationByClientIdMetadata`、`getCimdApplicationOfOrganization`；调用处 `object/token_oauth_util.go`。
核查：核实（源码），起草会话 2026-12-12 读完这几个函数；说明文件里的授权方式有没有被筛掉（比如设备码）没读到筛选的代码，未核实。
什么时候重核：升级 Casdoor 时。

### E5 · Mortise 现在只认事先登记的客户端，取数脚本只认平台凭证加调用者令牌
结论：OAuth 访问令牌的 `azp` 必须在服务配置 `oauth.organizations.<组织>.clients` 这张固定名单里（`packages/server/src/token.ts` → `verifyOAuthAccessToken`），动态注册的客户端每个编号都不同，进不了这张名单。HTTP 工具接口 `POST /api/v1/tools/{tool}` 只认平台凭证加调用者令牌（`packages/server/src/http.ts` → `createHttpApp` 里的 `authenticate`），不认 OAuth 访问令牌；技能包的取数脚本读 `MORTISE_PLATFORM_TOKEN`、`MORTISE_ACTOR_TOKEN`（`skill-packs/manufacturing/shared/scripts/mortise_fetch.py`）。所以用飞书登录接上 MCP 的同事，取数脚本没有凭据可用，晨报和保养工单的脚本跑不起来。
一手来源：上面三个文件和函数。
核查：核实，2026-12-16 对照 ef52a57e 的旧接入代码。
什么时候重核：这份 spec 开工前。

### E6 · 开源库 `oidc-provider` 的现状
结论：MIT 许可证，当前 9.16.1，依赖 Koa 3；作者一人维护，通过了 OpenID 认证。实现了动态注册（RFC 7591）、PKCE（RFC 7636）、资源指示（RFC 8707）和 JWT 格式的访问令牌；客户端元数据网址（CIMD 草案 03）是实验功能，小版本就可能有不兼容的改动。官方说能挂进 connect、express、fastify、hapi、koa，没提 Hono。
一手来源：https://github.com/panva/node-oidc-provider 的 `LICENSE.md`、`README.md`、`package.json`（main 分支）。
核查：核实，起草会话 2026-12-12 读这三个文件原文；确认页能不能完全自己渲染、续期令牌轮换的细节、挂进 Hono 都没核，见 P1。
什么时候重核：D2 定了、开工前。

## 探针

### P1 · 授权服务用现成库能不能接进 Mortise
做什么：读 `oidc-provider` 的文档（`docs/README.md` 的挂载、交互、续期令牌几节），确认确认页能不能完全由我们自己渲染、续期令牌能不能每次换新并在复用时撤掉整条授权；再写一个小程序把它挂进 Hono 所在的同一个 Node 服务，过 Mortise 的主机白名单。只读和本机实验，不动 owner 账号，起草会话因用量没跑。
结果是 X 就改什么：都行 → D2 照推荐，客户端元数据网址用它的实验功能并钉死小版本；挂不进或确认页不能自己做 → D2 改推荐手写最小子集。
实际结果：2026-12-16 用 Node 22 和 oidc-provider 9.16.1 做了本机实验。挂在 packages/server/src/http.ts 的 createHttpServer 原生请求检查之后，Hono 健康页和授权发现同端口返回 200，未允许的 Host 返回 403。关闭开发交互页后能跳转到自有确认地址；开启每次轮换，重用旧续期令牌后新令牌也不能续。另用合成授权码发现校验码错误后正确请求仍能成功。库在校验之后才消费授权码，须在调用库前用数据库事务保证只兑换一次。库版本依据见 [官方文档](https://github.com/panva/node-oidc-provider/blob/v9.16.1/docs/README.md) 和 [授权码处理函数](https://github.com/panva/node-oidc-provider/blob/v9.16.1/lib/actions/grants/authorization_code.js)。

### P2 · 各家客户端实际怎么注册、跳回到哪
做什么：在 owner 的 Mac 上起一个本机的测试授权服务器（P1 的小程序），分别用 Claude Code、Codex、Cursor 连它，记下每家用动态注册还是元数据网址、报的名字、跳回地址长什么样、会不会用续期令牌、会不会同时发两个续期请求、拒绝后怎么提示。要用 owner 装的客户端，起草会话没跑。
结果是 X 就改什么：都用本机跳回地址 → 「代价和已知限制」照写（这几家都只能标自称）；有一家只支持事先登记 → 加一条：给这家在服务配置里登记一个固定客户端，出新卡；有一家不处理续期令牌 → 访问令牌过期后要重新授权，写进手册；有一家会同时发两个续期请求 → 照现在「后到的按重用撤掉整条授权」会误撤，出新卡（比如给几秒宽限）。
实际结果（2026-12-17，部分完成）：用 Codex CLI 0.177.3 和 Claude Code 2.1.346 连接本机 Mortise，员工登录用合成回调，数据库用临时 PGlite。Mac 上验证默认选择和 Codex 动态注册。为避免系统钥匙串弹窗，两款同版本客户端的后续对照试验在断网 Linux 容器里做，由本机转发测试请求。Claude Code 用终端回填模式，工具调用指令由本机模拟模型提供。Cursor 未测。

- 两款客户端默认都选厂商元数据网址，带 S256 和正确的资源地址。Codex 跳回 127.0.0.1 的动态路径，Claude Code 跳回 localhost 的 /callback，均带端口。本机解析结果不符合服务的公网地址要求。独立用厂商公开文件做离线对照，两份文件的客户端编号都匹配，跳回地址都没有请求中的端口。仅补上端口才相等。原样送入当前校验均返回 400，未到确认页。
- 保持服务原样时，Codex 显式选动态注册可用，Claude Code 预先在 Mortise 注册固定回调并指定编号和端口也能用。两者都多了一步。
- 仅在测试转发层从发现响应中去掉 `client_id_metadata_document_supported`，保留动态注册入口。两款客户端只配地址即自行注册（201），确认页分别显示 Codex 和 Claude Code（带连接名），均标「自称」。拒绝后两者识别到拒绝，允许后均能读到本人的合成记录。推进服务时钟 901 秒，客户端收到 401 后各成功续期一次并重新读到记录。另测一次发起两次读取，Codex 两个请求都收到 401，Claude Code 只观察到一个 401，各只有一次成功续期，两次读取均成功。未验证多进程同时续期。
- 网页撤销后两者均收到 401，无新增成功读取。Claude Code 提示需要认证，Codex 工具调用返回需要认证，工具列表仍可见。以上为本地试验，未改发现接口，未完成验收 15。

改动后复测（2026-12-17）：在断网临时容器里用相同版本的两款客户端，从空配置按技能包 README 添加连接。测试转发层原样传递服务响应。两款客户端均自行注册（201），无需指定注册方式、固定端口或提供客户端编号。Codex 在添加时发起授权，Claude Code 用登录命令的终端回填模式。两者均通过浏览器确认、首次读取、模拟过期后续期再读、网页撤销后拒绝读取。成功读取的审计记录均停在两条。另从空配置拒绝授权，Claude Code 返回拒绝；Codex 在首次拒绝后又注册并发起第二次授权，两次都拒绝后命令报拒绝。两者均未请求换令牌，成功读取均为零。登录和数据均为合成，未连接飞书，未验证 Mac 原生客户端的完整流程。

### P3 · 从 Mortise 的授权入口跳 Casdoor 登录再回来
做什么：feishu-login 配好后，在本机用审批页已有的公司账号登录（`packages/server/src/web-oidc.ts`）当上游登录：未登录访问 `/oauth/authorize` → Casdoor 飞书登录 → 回到确认页；同时看 Casdoor 给审批页客户端发的续期令牌多久有效。
结果是 X 就改什么：回得来、续期令牌够长 → spec 不改；Casdoor 续期令牌太短 → 决策卡 D6 的 A 做不成，改推荐 B 或 C，请 owner 重新定。
实际结果：（没跑，依赖 feishu-login 的 P1。）

### P4 · 开着沙箱的 Claude Code 里，取数脚本能不能用个人取数令牌
做什么：按 D4 的推荐，把个人取数令牌放进 Claude Code 的环境变量，开着沙箱跑晨报的取数脚本，连 `https://<服务域名>`。
结果是 X 就改什么：能取数 → spec 不改；沙箱挡了网络 → 照 morning-brief 定的代理做法写进 README。
实际结果：（没跑，依赖 deploy-tunnel 上线。）
