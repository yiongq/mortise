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

### E8 · 飞书登录建出的账号上，除了名字还存什么；验证码登录要账号上存邮箱
结论：
- 换令牌：`idp/lark.go` → `GetToken` 用 App ID 和 App Secret 换的是应用令牌（`tenant_access_token`），返回给调用方的就是它；`GetUserInfo` 再拿授权码换用户令牌，只取用户信息，用户令牌不往外交。`controllers/auth.go` 登录回调把 `GetToken` 的返回值交给 `object/user_util.go` → `SetUserOAuthProperties`，后者把它存进账号的 `OriginalToken` 和属性 `oauth_Lark_accessToken`。所以账号上存的是这个飞书应用的应用令牌。
- 新建账号时（`controllers/auth.go` 新建用户那段）存 `DisplayName`、`Avatar`、`Email`、`Phone`；`SetUserOAuthProperties` 另把飞书编号、名字、邮箱、头像写进属性。邮箱、手机号来自飞书的返回（`GetUserInfo` 读 `email`，没有就用 `enterprise_email`；`mobile`），飞书应用没开对应权限时飞书不返回，按源码推就不存（没实测）。头像链接、几个编号没有开关。
- 令牌格式：应用的 `tokenFormat` 是 `JWT` 时，令牌里带账号的全部属性（`object/token_jwt.go` → `getUserWithoutThirdIdp` 带 `Properties`），会把上面那个应用令牌带出去；`JWT-Custom` 只带 `tokenFields` 列的字段（演示模板用的是它，只列 `Owner`、`Roles`）。
- 验证码登录：`controllers/auth.go` 登录的验证码分支先按输入找账号（`object/user_util.go` → `GetUserByFields`：先按用户名，带 `@` 的再按 `email` 字段），再要求输入的邮箱等于账号上存的邮箱（`object/verification.go` → `IsUserVerifyDest`：`user.Email` 为空直接不通过）。账号上不存邮箱，验证码登录对谁都不通。
一手来源：上面列的文件和函数（v4.30.0）。
核查：核实（源码），起草会话 2026-12-12；飞书不开权限时邮箱、手机号是否真的不返回、头像是否默认返回，未实测，见 P1。
什么时候重核：P1 跑的时候；升级 Casdoor 时。

### E9 · 做模板时在真 Casdoor v4.30.0 上看到的
结论：
- 没有组织级的密码登录开关。能不能用密码登录只看应用的 `signinMethods` 里有没有 `Password`；`enablePassword` 只在 `signinMethods` 为空时有用。`signinMethods` 为空会被补上人脸登录；只剩飞书一种时，登录页不停留、直接跳去飞书。所以开着 `Verification code`，但不配发信方式、不显示它的输入框。
- `disableSelfSignup: true` 拦住 `/api/signup`、验证码注册；飞书第一次登录只看 `enableSignUp`，不受影响（`controllers/auth.go` 新建用户那段）。
- `logo`、`favicon` 这几列最多存 200 个字符（`object/organization.go`、`object/application.go`），初始化文件里超了，空库第一次启动就报 `value too long` 崩掉；`formCss` 没有这个限制，所以品牌字样画在 `formCss` 里。
- 没列进 `signinItems` 的项不显示，整个数组为空才补全套默认项。组织只有一种语言、又没把 `Languages` 列成隐藏时，页面固定用那种语言、不显示切换。
- 账号编号 `id`（令牌的 `sub`）是飞书返回的 `open_id`，它按应用不同；用户名是 `user_id`（`idp/lark.go` → `GetUserInfo`）。
- 飞书拒了换用户信息那一步时，页面显示 `the user's owner and name should not be empty`，不建账号。
- 打开密码登录以后，没设过密码的账号仍登不进：空密码一律被拒（`object/check.go` → `CheckPassword`）。
一手来源：上面列的文件；一次性 Casdoor 加本机的假飞书接口，没连飞书。前三条和应急步骤另有 `tests/server/deploy-casdoor.oauth.test.ts` 守着一部分。
核查：核实（源码加实跑），实现会话 2026-12-13。
什么时候重核：升级 Casdoor 时。

### E10 · Casdoor 的 `provider_hint` 能跳过登录页
结论：
- 授权地址 `/login/oauth/authorize` 带 `provider_hint=<登录方式的名字>` 时，Casdoor 不回登录页，回一个跳转页（`routers.serveProviderHintRedirectPage`），它加载 `/ProviderHintRedirect.js`，用 `/api/get-app-login` 读应用，找到同名、可用于登录的 OAuth 登录方式（飞书是 `Lark` 类型），直接换到飞书授权页。
- 不带这个参数时照常回登录页。名字对不上、应用读不到、出任何错，脚本都把 `provider_hint` 去掉、退回原来的登录页。
- 跳转页用 Casdoor 自己的响应头，不受 Mortise 的 CSP 管。
一手来源：本机 `casbin/casdoor:v4.30.0` 镜像里的 `/web/build/ProviderHintRedirect.js`（`run` 函数）和服务端二进制里的 `serveProviderHintRedirectPage`；本机上线环境实测，同一个授权地址加 `provider_hint=feishu` 回的是加载 `/ProviderHintRedirect.js` 的跳转页，不加回登录页。
核查：核实（读镜像里的脚本加实跑），主会话 2026-12-15；整条跳到飞书再回来由验收 2 实走。
什么时候重核：升级 Casdoor 时。

## 探针

### P1 · 用复用的飞书应用在 Casdoor 里登录
做什么：在飞书开发者后台给现有的「Mortise」应用加重定向地址 `https://<登录域名>/callback`（本机先试可以用 `http://127.0.0.1:<登录端口>/callback`），按 Casdoor 要求开通读用户信息的权限并发版；在本机部署的 Casdoor 里加飞书登录方式，用 owner 自己的飞书账号登录一次，看 Casdoor 里建出的用户名、存了哪些字段（邮箱、手机号应当是空的；头像、应用令牌按 E8 会有）。D6 选 A 时用新建的登录专用应用跑，并核同一企业里它看到的 `user_id` 和「Mortise」应用看到的是不是同一个。要改 owner 的飞书应用、真调飞书，起草会话没跑。
结果是 X 就改什么：能登录、用户名是 `user_id` → spec 不改；旧接口已下线登不进 → 「代价和已知限制」改写，选项换成「Casdoor 用通用 OIDC 方式接飞书」或「升级 Casdoor」，出新卡；拿不到 `user_id` → 改第 2 节的账号对应办法。
实际结果：2026-12-15 跑过，通过，spec 不改。用新建的「Mortise 登录」应用（D6 选 A）：只开「获取用户 user ID」一项（用户身份、免审批），重定向地址只填 `http://127.0.0.1:18091/callback`，可用范围只有 owner，1.0.0 版免审核发布。本机一次性 Casdoor（上线模板，`--local-login`）上 owner 点「用飞书登录」、在飞书里同意，进了 Casdoor。建出 1 个账号：用户名是飞书 `user_id`，邮箱、手机号为空；头像、显示名和飞书应用令牌有值（E8 预计的）；属性只有 `oauth_Lark_` 开头的 accessToken、avatarUrl、displayName、id、username 和 `no`。同一个人在这个应用里的 `user_id` 和此前从「Mortise」应用拿到的逐字相同（只比相等，值没打印）。所以旧授权接口还能用、飞书认本机重定向地址、一项权限就够。权限是不是必须发版才生效没单独试（一起发了）。探针脚本在仓库外，跑完 `stop` 删了容器、卷和配置目录，账号和应用令牌跟着没了。

### P2 · 企业外的人、不在可用范围的人登不进
做什么：用一个不在 owner 企业里的飞书账号、再用一个在企业里但不在应用可用范围里的账号，各登录一次。
结果是 X 就改什么：都被飞书或 Casdoor 拒 → spec 不改；能登进 → 第 2 节加一层：只认这个企业的 `tenant_key`（要改 Casdoor 配置或在 Mortise 侧查），出新卡。
实际结果：（没跑，依赖 P1，要另一个飞书账号。）

### P3 · 飞书登录后能在审批页批单；飞书会不会每次都让人点同意
做什么：P1 配好后，用飞书登录审批页，批一张演示单；退出后 10 分钟内再登录一次，看飞书有没有再弹授权页。
结果是 X 就改什么：能批 → 验收 7 照写；批不了（没有新鲜登录时间）→ 推翻 E6，D1 的选项要重写；飞书不再弹授权页、直接回来 → 「代价和已知限制」加一条「电脑上飞书网页登录着的，点一下就能登录、批单」，请 owner 在 D1 上再确认一次。
实际结果：（没跑，依赖 P1。）

### P4 · 免费邮箱发验证码（D5 定了 A，不跑）
做什么：用 D3 定的发信邮箱在 Casdoor 里配邮件登录方式，给一个已有账号的邮箱发验证码登录；再给一个没有账号的邮箱发。
结果是 X 就改什么：已有账号收到码能登录、没账号的不发码 → spec 不改；没账号的也能注册进来 → 第 2 节改配置，验收 6 加这一情形；发信被邮箱服务拒 → 换 D3 的另一项。
实际结果：（没跑，待 owner 给发信邮箱和授权码。）

### P5 · 登录页做成一个主按钮
做什么：按「接口」第 3 节配好登录页，在电脑和手机宽度上各截一张图给 owner 看。
结果是 X 就改什么：owner 认可 → spec 不改；不认可、而 Casdoor 的配置项做不到 → 出新卡「自己写登录页」，那是加机制，要 owner 点名。
实际结果：一半。2026-12-13 用上线模板在本机起 Casdoor，1280 和 390 像素、浅色和深色下各看过一次，都只有品牌和「用飞书登录」一个按钮，英文浏览器里也是中文。owner 2026-12-13 看图后认可布局和按钮，要求把纯蓝方块换成 Mortise 图标（decisions.md「owner 原话」）；换好重截了两张，等 owner 看。
