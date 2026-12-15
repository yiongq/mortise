# deploy-tunnel · evidence

这里放这份 spec 依赖的第三方事实，和动手前先跑的探针。探针每个都事先写好「结果是 X 就改什么」。要动 owner 账号或真调外部服务的探针，起草会话一律没跑，由主会话问过 owner 再跑。

## 事实

### E1 · 固定隧道的两个凭据文件各管什么
结论：`cloudflared tunnel login` 生成 `cert.pem`，只在建隧道、删隧道、改 DNS、改隧道路由时要用，跑一条已有的隧道不用它；它至少 10 年有效，里面的服务令牌在撤销之前一直有效。`cloudflared tunnel create <名字>` 生成每条隧道一份的凭证文件 `<隧道编号>.json`，它本身就是这条隧道的令牌。所以建完隧道、配完 DNS 就可以把 `cert.pem` 删掉，跑隧道只留凭证文件。
一手来源：https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/local-tunnel-terms/ 「Cert.pem」「Credentials file」两节；https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/
核查：核实，起草会话 2026-12-12 读官方文档原文。
什么时候重核：这份 spec 开工前；cloudflared 换大版本时。

### E2 · 隧道的转发规则必须以兜底规则结尾
结论：配置文件的 `ingress` 按顺序匹配主机名（可再加 `path` 正则），最后一条必须是不带主机名的兜底规则，常用 `service: http_status:404`，没匹配上的请求一律回 404。`cloudflared tunnel route dns <隧道> <主机名>` 给一个主机名建指向这条隧道的 DNS 记录。
一手来源：https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/ ；上面 E1 的第二个链接（route dns 一步）
核查：核实，起草会话 2026-12-12 读官方文档原文。
什么时候重核：这份 spec 开工前。

### E3 · 现在的镜像构建不出来
结论：`Dockerfile` 有一行 `COPY adapters ./adapters`，仓库里没有 `adapters/` 目录，`docker build` 会在这一步失败；CI（`.github/workflows/ci.yml`）里没有构建镜像的 job，所以一直没人发现。
一手来源：仓库根的 `Dockerfile`、`.github/workflows/ci.yml`；总参考「以后再说」第一条。
核查：核实。起草会话 2026-12-12 读文件；同日开工时用 `main`（e494768a）的 `git archive` 干净检出实际跑 `docker build`，停在 `COPY adapters ./adapters`（`"/adapters": not found`），去掉这一行构建成功。
什么时候重核：开工第一步就实际构建一次。

### E4 · 演示 compose 的网络不能直接拿来上线
结论：`compose.demo.yaml` 里 `demo`、`casdoor` 两个网络是 `internal: true`，后台进程只在 `demo` 网络上，出不了网，连不到飞书和公共时间戳服务；演示用的时间戳服务是本机合成的（`packages/server/demo/tsa-server.mjs`）；Casdoor 的 `origin` 写死成 `http://127.0.0.1:18081`（`packages/server/demo/casdoor/app.conf.template`）。上线要另写一份 compose 和 Casdoor 配置。
一手来源：上面三个文件。
核查：核实，起草会话 2026-12-12 读文件。
什么时候重核：开工前，演示 compose 有改动时。

### E5 · 只按路径放行挡不住管理员从外网登录；按来源 IP 限制要实测
结论：
- Casdoor v4.30.0 的飞书登录回调和管理员密码登录都走 `POST /api/login`；密码那一支用哪个应用，取的是请求体里自报的 `application`（`controllers/auth.go` → `getSigninApplication(fmt.Sprintf("admin/%s", authForm.Application), …)`），再看这个应用开没开密码。内置应用 `app-built-in` 初始化时开着密码（`object/init.go`）。所以隧道只要放行 `/api/login`，外网就能对内置管理员试密码。挑刺评审（2026-12-12）从源码查出，起草时的「先实测再说」改成肯定要加第二层。
- `object/check_ip.go` → `CheckEntryIp` 按用户、应用、组织的 IP 白名单拦登录，白名单空就放行，回环地址一律放行。来源地址由 `util/request.go` → `GetClientIpFromRequest` 定：直连方是受信代理时读转发头；`trustedProxies` 没配时，私网和回环地址都算受信代理（`isTrustedProxy`），从转发头里取最右边那个不受信的地址。所以 cloudflared 带上 `X-Forwarded-For` 时，Casdoor 看到的应当是真实公网地址；不带时看到的是 cloudflared 容器的私网地址。cloudflared 带不带、外人伪造 `X-Forwarded-For: 127.0.0.1` 会怎样，没实测。
一手来源：Casdoor 源码 v4.30.0 标签（https://github.com/casdoor/casdoor/tree/v4.30.0 ）的上述文件和函数。
核查：核实（源码），起草会话 2026-12-12；实际看到的地址未实测，见 P3。
什么时候重核：升级 Casdoor 时。

### E6 · 时间戳客户端对地址的要求
结论：后台进程配置里的时间戳地址（`authorities[].url`）只收 `http:` 或 `https:`、不带用户名密码和 `#` 的规范地址；客户端发 RFC 3161 请求，不跟随重定向，10 秒超时（`packages/connectors/src/tsa.ts` → `createRfc3161Authority`；`packages/server/src/runtime-config.ts` → `parseWorkerRuntimeConfig`）。所以任何公开的 RFC 3161 服务都能直接配，不用改代码。
一手来源：上面两个文件和函数。
核查：核实，起草会话 2026-12-12 读代码。
什么时候重核：改这两个函数时。

### E7 · 不开隧道时，Casdoor 看到的来源地址和白名单的行为
结论（2026-12-13 本机一次性试跑 `compose.deploy.yaml`，假域名，不含 cloudflared，跑完全删）：
- 从 Mac 本机 `127.0.0.1:<登录端口>` 进来，Casdoor 看到的是 Docker 网关的私网地址，不是回环地址。网关地址由 Docker 分配，删掉网络重建后可能变；白名单填了它，变了之后管理员会被关在外面。
- 白名单填了别的地址，管理员从本机也登不进，重跑 `--casdoor-hardening` 一样登不进；在 `casdoor-db` 里把内置组织的 `ip_whitelist` 清空就恢复。
- 直连方是私网地址时，Casdoor 认它带来的 `X-Forwarded-For`：从本机端口带 `X-Forwarded-For: 127.0.0.1`，或伪造成白名单里的地址，都能绕过白名单。这条只说明本机端口上的行为；外网请求经 Cloudflare 和 cloudflared 以后这个头变成什么样，要 P3 实测。能冒充的话按 P3 的「停下出卡」走。
一手来源：本机试跑；源码同 E5。
核查：实测，实现会话 2026-12-13。
什么时候重核：P3 时，升级 Casdoor 时。

## 探针

### P1 · 用 owner 的域名建固定隧道、配两个子域名
做什么：owner 在本机跑 `cloudflared tunnel login`（浏览器里选域名授权）、`cloudflared tunnel create mortise`、两次 `cloudflared tunnel route dns`，再用 spec「接口」第 3 节的配置模板加 `--protocol http2` 跑起来，从手机流量（不经本机网络）访问两个子域名和一个没配的子域名；跑完按运维手册删掉 `cert.pem`，再停、再起隧道。要动 owner 的 Cloudflare 账号和 DNS，起草会话没跑。
结果是 X 就改什么：两个子域名通、没配的回 404、删了 `cert.pem` 照样能起 → spec 不改；`http2` 仍连不上 → 「代价和已知限制」加一条，查本机代理；删了 `cert.pem` 起不来 → 推翻 E1，改「接口」第 3 节和运维手册，`cert.pem` 改成长期保管。
实际结果：（没跑，待 owner 同意。）

### P2 · Mac 睡眠再醒来，固定隧道会不会自己恢复
做什么：P1 的隧道跑着，让 Mac 睡 30 分钟以上再唤醒，看 cloudflared 日志和外网访问；对比临时隧道睡醒后报 `Tunnel not found` 的老问题（AGENTS.md「开发」一节）。
结果是 X 就改什么：几分钟内自己恢复 → spec 不改；不恢复 → 「接口」第 2 节给 cloudflared 加重启策略或健康检查，验收 12 写明恢复时限。
实际结果：（没跑，依赖 P1。）

### P3 · 登录域名上只放行登录要用的路径，管理后台从外网打不开
做什么：在本机起部署 compose，先不开隧道：开着浏览器开发者工具，用飞书登录走一遍登录（feishu-login 那份的流程；它的 D5 选了邮箱验证码，再走一遍验证码）、走一遍 Mortise 审批页的登录，记下浏览器请求的全部 Casdoor 路径；据此写出隧道配置里登录域名的 `path` 正则。同时记下从 Mac 本机 `127.0.0.1:<登录端口>` 进来、从隧道进来时 Casdoor 看到的来源地址（看登录记录里的 IP），定内置组织 IP 白名单填什么。再开隧道，从外网试：管理后台首页、`/`、`/login`、`/api/get-organizations` 这类管理接口、`POST /api/signup`、用内置管理员账号 `POST /api/login`（分别带和不带伪造的 `X-Forwarded-For: 127.0.0.1`、伪造成 Mac 本机进来时的那个地址）。
D11 的边缘拦截要在上面「再开隧道」之前做好，顺序是：1）查清 Casdoor（beego v2.3.8）会不会也从表单 POST 的请求体里读 `access_token`、`accessToken`，会的话规则加上对应条件；2）在 Cloudflare 给登录域名加这条规则，确认已经生效；3）这时才开隧道。开隧道后从外网试：验收 16 那三种请求，加上已放行路径上用 urlencoded、multipart 表单体带 `access_token`、`accessToken`，以及参数名做百分号编码（如 `access%5Ftoken`），都要被拦、不回 Casdoor 的会话 Cookie；再确认上面记下的正常登录在规则开着时都走通（看浏览器请求里有没有用到 `Authorization` 头或那两个参数）。
结果是 X 就改什么：管理页面、管理接口、`/`、`/login`、注册都 404，正常登录都通，内置管理员加了 IP 白名单后从外网（含伪造转发头）登不进 → spec 不改；伪造转发头能冒充本机来源、或 Casdoor 分不清本机和隧道来的请求 → IP 白名单这一层立不住，停下出卡（比如配 `trustedProxies` 只认 cloudflared 容器、在 Casdoor 前加一层只放行飞书登录请求的转发、或用 Cloudflare 的访问控制），请 owner 定。D11 的规则免费版加不了、正常登录要用到那几样、或有一种带法能绕过规则拿到 Casdoor 的响应或会话 → 停下出卡。
实际结果：分两段跑。
- 2026-12-15 · D11 规则这一段 · 跑过。查源码：beego v2.3.8 `server/web/context/input.go` → `BeegoInput.Query` 先 `Request.ParseForm()`，所以 urlencoded 表单 POST 的请求体也读；`server/web/router.go` → `ControllerRegister.serveHttp` 对非 GET 请求先 `ParseFormOrMultiForm`，multipart 的字段也并进 `Request.Form`，同样读得到；Casdoor v4.30.0 `routers/auto_signin_filter.go` → `AutoSigninFilter` 收 `accessToken`、`access_token`、`Authorization: Bearer`，`getUsernameByAccessKey` 收 `accessKey` 加 `accessSecret`，末尾还收 `username` 加 `password`（查询串或表单体）。据此在 Cloudflare 免费版加了一条阻止规则（写法见运维手册「首次装机」第 7 步第 4 小步）。登录域名这时还没在隧道里放行（兜底 404）。从外网试：`Authorization` 头、查询串 `access_token`、`accessToken`、`access%5Ftoken`、`accessKey`+`accessSecret`、`username`+`password`、urlencoded 表单体、multipart 表单体，8 种都是 Cloudflare 的 403；不带凭证的两条对照和 `text/plain` 的 POST 仍到隧道（404）。结论：免费版加得了、这些带法都拦得住，D11 立得住；正常登录在规则开着时走不走得通，等登录域名放行后再试。
- 2026-12-15 · 开放登录域名这一段 · 跑过（运维手册「首次装机」第 7 步）。路径：owner 在本机走过一次飞书登录和跳过登录页，记下 Casdoor 用到的 `/login/oauth/authorize`、`/assets/*`、`/api/get-account`、`/api/get-app-login`、`/callback`、`/AuthCallbackHandler.js`、`POST /api/login`、`/ProviderHintRedirect.js`；Casdoor 镜像里前端文件都平铺在 `/web/build/assets`，文件名只有字母、数字、`-`、`_` 和点，所以 `/assets/` 只放一层、不许 `..`。正则写进 `packages/server/deploy/cloudflared/config.template.yml`，过了 setup 的 `assertLoginPath`。来源地址：从 Mac 本机端口进来 Casdoor 记成 egress 网络的网关 `172.27.0.1`；Casdoor v4.30.0 `util/request.go` → `GetClientIpFromRequest` 只在直连方是受信代理（没配 `trustedProxies` 时即私网或回环地址）时才看 `X-Forwarded-For`，并从右往左取第一个不受信的地址，Cloudflare 会把访问者的公网地址追加在最右，所以伪造转发头冒充不了本机。白名单写 `172.27.0.1/32`，`--casdoor-hardening` 设上后本机管理员照样登录。外网实测：服务域名 `/health/ready` 200；登录域名 `/`、`/login`、`/login/built-in`、`/api/get-organizations`、`/api/oauth/register`、`/api/device-auth`、`/api/login/oauth/introspect`、`/api/get-users`、`/swagger/`、`POST /api/signup` 都 404；放行的 `/api/get-account`、两个脚本 200；放行路径上带 `Authorization`、`access_token`、urlencoded 表单体都是 Cloudflare 的 403。内置管理员从外网 `POST /api/login`（错密码，分别不带、伪造 `X-Forwarded-For: 172.27.0.1`、`127.0.0.1`）Casdoor 都记成外网出口的公网地址，本机那次记成 `172.27.0.1`。飞书登录在规则开着时走通：清库后第一次登录看到「你的账号还没有权限」，重建角色、加进 `supervisor` 后再登录进了待批列表。
- 2026-12-15 · 补 `clientSecret` · 跑过。评审指出 `routers/base.go` → `getUsernameByClientIdSecret` 还从 Basic 头或查询串收 `clientId`、`clientSecret`（成功时会话用户是 `app/<应用>`）；Basic 头已被 `authorization` 条件拦，查询串那种原来能过（外网实测 200）。owner 同意后规则加了「查询串含 `clientsecret`」：外网复测 `clientSecret`、`client%53ecret`、`CLIENTSECRET` 都 403，只带 `clientId` 的 `POST /api/login` 和 `/api/get-account` 照常 200，`access_token` 仍 403。畸形转义（`?x=%G0&access_token=x`、`%zz`）也是 403，没有绕过。
- 2026-12-15 · 退回的登录页 · 跑过。去掉 `provider_hint` 从外网打开登录域名的授权地址，停在带「用飞书登录」按钮的页面；页面发的请求（授权页、`/assets/` 下 30 多个文件、`/AuthCallbackHandler.js`、`/api/get-account`、`/api/get-app-login`、`POST /api/login`）都是 200，没有被隧道挡掉的。正常登录的 `POST /api/login` 查询串里带 `clientId`，所以边缘规则不能按 `clientid` 拦。
- 没测：外网用正确的管理员密码会不会被白名单拒（要输真密码）。Casdoor 先查密码再查来源，错密码测不出这一层，还会耗掉失败次数，以后别这样试。

### P4 · 线上时间戳服务连得通、回执能离线校验
做什么：后台进程配置里换成「agent 自定」选的公共时间戳服务，在本机跑一轮锚定，再导出审计用 `audit:verify` 离线校验，校验要的根证书放在本机配置目录。会真调外部服务，起草会话没跑。
结果是 X 就改什么：连得通、校验过 → spec 不改；连不通或证书链校验不过 → 换另一家（候选写在 decisions.md 那一行），还不行就把验收 13 改成只用本机合成服务、记进「代价和已知限制」。
实际结果：（没跑，待 owner 同意。）

### P5 · 飞书审批回调改用固定域名
做什么：按运维手册「接飞书审批」第 4、5 步，把回调地址换成 `https://<服务域名>/feishu/approval/callback`，重跑 `feishu-approval-setup`（会在飞书里多建一个审批定义），在飞书里同意一张演示单。要动 owner 的飞书应用，起草会话没跑。
结果是 X 就改什么：单子变已批 → spec 不改；飞书报回调地址校验失败 → 查隧道是否把 `POST` 原样转发，结论写进运维手册。
实际结果：（没跑，依赖 P1。）
