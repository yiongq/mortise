# approval-decision-channel · evidence

依据是本仓库的代码、Casdoor 的一条行为（E4）和三次探针。每条写明读的是哪个文件、哪个函数，核于 `main` 的 5ec3c31a。

## 事实

### E1 · 审批决定现在有三处入口，两处认工具凭证
结论：服务端调 `ApprovalDesk.decide` 的有两处：REST 的 `POST /api/v1/approvals/{id}/decision`（`packages/server/src/http.ts` → `createHttpApp` 里的 `approval(c, "decide")`）和审批页的 `POST /approvals/{id}/decision`（`packages/server/src/web-routes.ts` → `createWebRoutes`）。REST 那处用和取数接口同一个 `authenticate(c)`（`packages/server/src/principal.ts` → `authenticateRequest`）：平台凭证加调用者令牌；不带调用者令牌时，集成配了服务账号就以服务账号的身份判。

审批页那处认登录会话，会话有两种来源：令牌登录（`packages/server/src/web-auth.ts` → `login`，表单里填集成编号和调用者令牌，和工具调用用的是同一种 `biz-actor+jwt` 令牌，不要平台凭证）和公司账号登录（同文件 `loginOidc`，经 Casdoor 的授权码流程）。

飞书审批的回调（feishu-approval，草稿 PR 18）是第三处，用审批人名单和任务签名认人，不认工具凭证。
一手来源：上面列的文件和函数；`packages/server/src/token.ts` → `verifyActorIdentity`（只收 `typ` 为 `biz-actor+jwt` 的令牌）；`packages/server/src/config.ts` → `parseRequestConfig` 里服务账号的校验（角色只查是不是合法标识符，不查它是不是审批人）。
核查：核实，起草会话 2026-12-06 读代码，并由探针 P1 实测。
什么时候重核：这份 spec 开工前；PR 18 合进 `main` 之后。

### E2 · 技能包把这套凭证放在 AI 客户端够得着的地方
结论：制造业技能包让用户把平台凭证和本人的调用者令牌放进环境变量 `MORTISE_PLATFORM_TOKEN`、`MORTISE_ACTOR_TOKEN`，MCP 配置和取数脚本都从这里读。Claude Code、Codex 这类客户端的模型能跑命令，读得到这两个变量，也就能自己拼 HTTP 请求。
一手来源：`skill-packs/manufacturing/README.md` 的环境变量表和 Codex 配置段；`skill-packs/manufacturing/.mcp.json`。
核查：核实，起草会话 2026-12-06 读文件。
什么时候重核：技能包改凭证的给法时。

### E3 · 现在挡住的情形
结论：（1）自己发起的单，任何入口都批不了：`packages/core/src/approvals.ts` → `createApprovalDesk` 的 `refusal` 在发起人等于决定人时返回 `self_approval`。（2）MCP 上没有能改审批状态的工具，内置的只有只读的 `mortise_approval_status`（`packages/server/src/http.ts` → `createHttpApp` 注册的工具）。（3）OAuth 访问令牌到不了前两处：REST 那处把它当平台凭证比对，对不上回 401（`tests/server/oauth-mcp.pg.test.ts` 里有这条断言）；令牌登录只收 `biz-actor+jwt`，Casdoor 的访问令牌 `typ` 是 `JWT`（`packages/server/src/token.ts` → `verifyOAuthAccessToken` 的头部检查）。（4）OpenAPI 文档只列工具路由，不列审批路由（`packages/server/src/openapi.ts` → `buildOpenApi`），按 OpenAPI 导入工具的平台看不到决定接口。
一手来源：上面列的文件和函数。
核查：核实，起草会话 2026-12-06 读代码；（1）由探针 P1b 实测。
什么时候重核：这份 spec 开工前。

### E4 · Casdoor 把带来的访问令牌当登录状态
结论：Casdoor 收到带 `Authorization: Bearer <访问令牌>` 或 `?access_token=` 的请求，会把令牌的主人当成已登录的用户；`/api/login` 遇到已登录的用户、`type` 是 `code` 时，不要密码就给请求里写的应用发授权码。请求里带 `prompt=login` 时它拒绝（「Please sign in again」），不带就放行。Mortise 的回调（`packages/server/src/web-oidc.ts` → `callback`）只核 `state`、`iss`、码的格式，再由 `packages/server/src/token.ts` → `verifyOAuthIdToken` 核签名、`azp`、受众和 `nonce`，不看 `auth_time`；登录 Cookie 里的校验串只签名不加密（`packages/server/src/web-security.ts` → `sealOidcLogin`），但程序不用读它，原样带回就行。
一手来源：Casdoor 源码 `routers/auto_signin_filter.go`、`controllers/auth.go` → `Login`、`getAuthTime`、`HandleLoggedIn`（挑刺评审读 master，独立评审 2026-12-06 核 v4.30.0 tag：身份令牌的 `auth_time` 取会话里存的登录时间，只有带凭证的登录写成当前时间；Bearer 不落会话，`?access_token=` 落的会话没有登录时间）；本仓库演示固定的版本是 `compose.demo.yaml` 里的 `casbin/casdoor:v4.30.0`，在它上面由探针 P2 实测。
核查：核实。源码由挑刺评审读，行为由起草会话 2026-12-06 在 v4.30.0 上用 P2 实测。
什么时候重核：升级 Casdoor 时（验收 14 的真 Casdoor 测试会跟着跑）。

## 探针

### P1 · 技能手里那套凭证能不能批别人发起的单
做什么：用审批页测试夹具（`tests/server/web-route-fixture.ts` → `webFixture`）起服务，建一张 `requester` 发起的待批单，再以审批人 `reviewer` 的身份试四种做法：（a）平台凭证加调用者令牌调 REST 决定接口；（b）同样做法批 `reviewer` 自己发起的单；（c）只用同一个调用者令牌，不经浏览器，依次取登录页、令牌登录、看待批列表、取详情页的表单令牌、提交批准；（d）把集成的服务账号角色设成审批人，只带平台凭证调 REST 决定接口。程序在 `research/p1-probe.test.ts.txt`，复制到 `tests/server/` 下、去掉 `.txt` 后用 `pnpm exec vitest run <文件> --project unit --reporter=verbose --silent=false` 跑。
结果是 X 就改什么：（a）（c）（d）都批不成 → 问题不成立，不写这份 spec，只在「以后再说」记一条加测试守住；只有（a）（d）能批 → 方案只需去掉 REST 决定接口；（c）也能批 → 方案必须同时管审批页的令牌登录会话。
实际结果：2026-12-06 在 5ec3c31a 上跑，四条都按「能批」的预期通过：（a）200，单子变 approved；（b）403 `self_approval`；（c）登录 303、待批列表里看得到单号、提交 303，单子变 approved；（d）200，单子变 approved。原始输出在 `research/p1-output.txt`。因此 spec 的方案同时管 REST 入口和审批页的令牌登录会话（「接口」第 1、2 节）。

### P2 · 只拿 MCP 访问令牌，能不能给审批页换出授权码
做什么：在 `test:oauth` 的真 Casdoor（v4.30.0）上，给审批人 `demo-org/mgr-a` 签一个 `biz-mcp-a` 的访问令牌，然后不带密码调 `POST /api/login`，`clientId` 是审批页的客户端 `biz-web-a`、回调是审批页的回调、`type` 是 `code`。四种：什么凭证都不带（对照）；令牌放 `Authorization: Bearer`；同上再加 `prompt=login`；令牌放 `?access_token=`。程序在 `research/p2-probe.oauth.test.ts.txt`；跑法：照 `packages/server/demo/oauth-test.sh` 起 Casdoor 和一个用完就删的 Postgres，把程序复制到 `tests/server/`、去掉 `.txt`，`DEMO_RUN_DIR=<演示目录> TEST_DATABASE_URL=<库> pnpm exec vitest run <文件> --project oauth --silent=false`，跑完 `casdoor.mjs down`。
结果是 X 就改什么：换不出码 → 公司账号会话可以当「人在场」，spec 不加登录检查；换得出码 → 公司账号登录也要能分出「输过密码」，出卡 D3。
实际结果：2026-12-06 实测：对照组被拒；Bearer 和 `?access_token=` 两种都拿到授权码；加了 `prompt=login` 的被拒。原始输出在 `research/p2-output.txt`。因此加了「接口」第 3 节和 D3。

### P3 · 输密码换的码和访问令牌换的码，身份令牌有什么不同
做什么：同一个 Casdoor、同一个审批人，先输密码给 `biz-web-a` 换码，3 秒后只带访问令牌换码；两个码都按公开客户端加 PKCE 换成身份令牌，比 `iat`、`auth_time`、`amr`、`acr`。程序在 `research/p3-probe.oauth.test.ts.txt`，跑法同 P2。
结果是 X 就改什么：两种都带新鲜的 `auth_time` → 分不出，D3 改推荐别的办法；只有输密码的带 → 用 `auth_time` 分。
实际结果：2026-12-06 实测：输密码的身份令牌 `auth_time` 等于签发时间；访问令牌换的没有 `auth_time`；两种都没有 `amr`、`acr`。原始输出在 `research/p3-output.txt`。因此「接口」第 3 节要求新鲜的 `auth_time`。

### P4 · 开了设备码授权的应用，能不能让访问令牌换出新鲜的 `auth_time`
做什么：独立评审读 Casdoor v4.30.0 源码推出一条链：用访问令牌建 Casdoor 会话，`/api/login` 以 `type=device` 批准自己发起的设备码（走已有会话，不带 `prompt` 就过）；轮询令牌端点到已签发；调 `POST /api/device-auth-complete`，它经 `controllers/auth.go` → `DeviceAuthComplete` 调 `HandleLoggedIn`，把会话的登录时间写成当前时间并下发会话 Cookie；再带这个 Cookie、不带 `prompt` 给 `biz-web-a` 换码。前提是审批人能用的某个应用开了 `device_code` 授权或「Device login」登录方式（`DeviceAuth` 里两者任一即可）。在 `test:oauth` 的 Casdoor 上临时给一个 demo-org 应用开设备码授权，照这条链跑。
结果是 X 就改什么：换不出带新鲜 `auth_time` 的身份令牌 → 删掉「代价和已知限制」里设备码那条；换得出 → 保留那条并写进运维手册「审批人能用的 Casdoor 应用都不开设备码授权或设备登录方式」，验收 14 加设备码链也要失败的情形（演示配置没开，应失败），并请 owner 在 D3 上重新确认 A 还是改 B。
实际结果：2026-12-06 在 `test:oauth` 的 Casdoor v4.30.0 上实测，临时给 `biz-mcp-a` 开 `device_code` 授权（跑完还原）：只带访问令牌就批准了自己发起的设备码，换到设备令牌，`/api/device-auth-complete` 下发了 Casdoor 会话 Cookie；带这个 Cookie、不带 `prompt` 给 `biz-web-a` 换码，身份令牌的 `auth_time` 等于当时，能过「接口」第 3 节的检查。原始输出在 `research/p4-output.txt`，程序在 `research/p4-probe.oauth.test.ts.txt`，跑法同 P2。因此：「代价和已知限制」那条保留并改成实测；运维手册要写这条规矩；加验收 15 守演示配置、验收 14 加设备码链；D3 请 owner 重新确认。演示的 `packages/server/demo/casdoor/init-data.template.json` 里没有应用开设备码授权或设备登录，本仓库的部署不受影响。
