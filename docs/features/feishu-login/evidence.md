# feishu-login · evidence

这里放这份 spec 依赖的第三方事实，和动手前先跑的探针。源码类事实都读的 Casdoor v4.30.0 标签（https://github.com/casdoor/casdoor/tree/v4.30.0 ），和演示、上线 compose 钉的版本一致。要动 owner 飞书应用或真调外部服务的探针，起草会话一律没跑。

## 事实

### E1 · Casdoor 自带飞书登录，社区版就能用
结论：Casdoor 的「Lark」登录方式在 `idp/lark.go` → `NewLarkIdProvider`，默认连飞书国内站 `open.feishu.cn`。它在 Apache-2.0 授权的主代码里，不在 `ee/` 目录（企业版授权）下；企业版只拦「插件」类的登录方式（`ee/provider_plugin.go` → `CheckProviderEdition`），飞书和邮件都不受限。
一手来源：上面两个文件；仓库根 `LICENSE`、`ee/LICENSE` 的适用范围段。
核查：核实（源码），起草会话 2026-12-12。
什么时候重核：升级 Casdoor 时。

### E2 · Casdoor 走的是飞书旧版的登录接口
结论：浏览器跳的是 `https://open.feishu.cn/open-apis/authen/v1/index?app_id=…&redirect_uri=…&state=…`（`web/src/auth/Provider.ts` 的 Lark 一项和 `getAuthUrl` 里 Lark 那一支），服务端先用应用凭证换 `auth/v3/tenant_access_token/internal`，再用 `authen/v1/access_token` 换用户令牌、读用户信息（`idp/lark.go` → `GetToken`、`GetUserInfo`）。本仓库 feishu-connector 的调研记的现行授权地址是 `accounts.feishu.cn/open-apis/authen/v1/authorize`，并记下 v1、v2 的换令牌接口在文档里已标历史版本（`docs/features/feishu-connector/research/auth-and-tokens.md`）。旧接口现在还能不能用，没实测。
一手来源：上面的 Casdoor 文件；本仓库那份调研。
核查：核实（源码和本仓库调研），起草会话 2026-12-12；接口能不能用未实测，见 P1。
什么时候重核：P1 跑的时候；升级 Casdoor 时。

### E3 · 飞书登录建出来的账号叫什么、存了什么
结论：Casdoor 用飞书的 `user_id` 当用户名，没有就退到 `union_id`、再退到 `open_id`；同时存名字、头像、邮箱（没有个人邮箱就用企业邮箱）、手机号（有的话）（`idp/lark.go` → `GetUserInfo`）。用户名就是飞书 `user_id`，正好是飞书审批名单（`feishuApproval` 的审批人）用的那个编号。
一手来源：同上。
核查：核实（源码），起草会话 2026-12-12；实际拿到哪几项取决于飞书应用开了哪些权限，见 P1。
什么时候重核：P1 跑的时候。

### E4 · 飞书应用的密钥会存进 Casdoor 的库
结论：Casdoor 的登录方式对象（`object/provider.go` → `Provider`）带 `ClientId`、`ClientSecret` 两个字段，存在 Casdoor 自己的库里，Casdoor 换令牌时从这里读。复用 Mortise 现在的飞书自建应用，它的 App Secret 就会多存一份在 Casdoor 库和它的备份里。
一手来源：`object/provider.go` → `Provider`；`idp/provider.go` → `GetIdProvider` 的 Lark 一支用 `idpInfo.ClientSecret` 建登录方式。
核查：核实（源码），起草会话 2026-12-12。
什么时候重核：升级 Casdoor 时。

### E5 · 登录页能定制到什么程度
结论：每个 Casdoor 应用可以逐项开关登录页上的东西（`signinItems`：用户名框、密码框、验证码登录、第三方登录按钮、注册链接、忘记密码等，每项可隐藏），可以只开验证码登录、关掉密码登录（`signinMethods`、`enablePassword`），换标志、主题色、整页样式（`formCss`、`formCssMobile`）、页脚和侧栏的自定义 HTML（`footerHtml`、`formSideHtml`）。登录页本身的结构不能换成自己写的页面。
一手来源：`object/application.go` → `Application` 的这些字段；`web/src/pages/auth/LoginPage.tsx` 按 `signinItems` 渲染；`web/src/components/auth/AuthLayout.tsx` 注入 `formCss`。
核查：核实（源码），起草会话 2026-12-12；做出来像不像「一个主按钮」要人看，见 P5。
什么时候重核：升级 Casdoor 时。

### E6 · 用飞书登录也算「刚输过凭证」
结论：Casdoor 发授权码时记的登录时间，凡不是「用已有会话快速登录」的一律取当前时间（`controllers/auth.go` → `getAuthTime`），飞书登录走 `HandleLoggedIn`、不是快速登录，所以按代码推，身份令牌会带新鲜的 `auth_time`，过得了审批页「要输过凭证」的检查。没实测。
一手来源：`controllers/auth.go` → `getAuthTime`、`HandleLoggedIn`。
核查：核实（源码推断），起草会话 2026-12-12；行为未实测，见 P3。
什么时候重核：升级 Casdoor 时（approval-decision-channel 的真 Casdoor 测试会跟着跑）。

### E7 · Casdoor 自带的动态注册会放出设备码授权
结论：组织的 `dcrPolicy` 不是 `disabled` 时，任何人能调 `/api/oauth/register` 在这个组织下注册应用，允许的授权方式里有设备码（`object/oauth_dcr.go` → `dcrGrantTypes`）。approval-decision-channel 实测过：审批人能用的应用开了设备码授权，访问令牌就能绕一圈换出带新鲜登录时间的身份令牌、批单。所以上线的 Casdoor 组织必须关着动态注册（mcp-consent 那份也依赖这一条）。
一手来源：`object/oauth_dcr.go` → `RegisterDynamicClient`、`dcrGrantTypes`；approval-decision-channel 的 evidence「开了设备码授权的应用」那个探针。
核查：核实（源码），起草会话 2026-12-12。
什么时候重核：升级 Casdoor 时。

## 探针

### P1 · 用复用的飞书应用在 Casdoor 里登录
做什么：在飞书开发者后台给现有的「Mortise」应用加重定向地址 `https://<登录域名>/callback`（本机先试可以用 `http://127.0.0.1:<登录端口>/callback`），按 Casdoor 要求开通读用户信息的权限并发版；在本机部署的 Casdoor 里加飞书登录方式，用 owner 自己的飞书账号登录一次，看 Casdoor 里建出的用户名、存了哪些字段。要改 owner 的飞书应用、真调飞书，起草会话没跑。
结果是 X 就改什么：能登录、用户名是 `user_id` → spec 不改；旧接口已下线登不进 → 「代价和已知限制」改写，选项换成「Casdoor 用通用 OIDC 方式接飞书」或「升级 Casdoor」，出新卡；拿不到 `user_id` → 改第 2 节的账号对应办法。
实际结果：（没跑，待 owner 同意。）

### P2 · 企业外的人、不在可用范围的人登不进
做什么：用一个不在 owner 企业里的飞书账号、再用一个在企业里但不在应用可用范围里的账号，各登录一次。
结果是 X 就改什么：都被飞书或 Casdoor 拒 → spec 不改；能登进 → 第 2 节加一层：只认这个企业的 `tenant_key`（要改 Casdoor 配置或在 Mortise 侧查），出新卡。
实际结果：（没跑，依赖 P1，要另一个飞书账号。）

### P3 · 飞书登录后能在审批页批单；飞书会不会每次都让人点同意
做什么：P1 配好后，用飞书登录审批页，批一张演示单；退出后 10 分钟内再登录一次，看飞书有没有再弹授权页。
结果是 X 就改什么：能批 → 验收 7 照写；批不了（没有新鲜登录时间）→ 推翻 E6，D1 的选项要重写；飞书不再弹授权页、直接回来 → 「代价和已知限制」加一条「电脑上飞书网页登录着的，点一下就能登录、批单」，请 owner 在 D1 上再确认一次。
实际结果：（没跑，依赖 P1。）

### P4 · 免费邮箱发验证码
做什么：用 D3 定的发信邮箱在 Casdoor 里配邮件登录方式，给一个已有账号的邮箱发验证码登录；再给一个没有账号的邮箱发。
结果是 X 就改什么：已有账号收到码能登录、没账号的不发码 → spec 不改；没账号的也能注册进来 → 第 2 节改配置，验收 6 加这一情形；发信被邮箱服务拒 → 换 D3 的另一项。
实际结果：（没跑，待 owner 给发信邮箱和授权码。）

### P5 · 登录页做成一个主按钮
做什么：按「接口」第 3 节配好登录页，在电脑和手机宽度上各截一张图给 owner 看。
结果是 X 就改什么：owner 认可 → spec 不改；不认可、而 Casdoor 的配置项做不到 → 出新卡「自己写登录页」，那是加机制，要 owner 点名。
实际结果：（没跑，依赖 P1。）
