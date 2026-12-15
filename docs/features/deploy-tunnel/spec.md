# deploy-tunnel（本机部署和固定隧道）

Status: ready
Approved: ready · 2026-12-12 · 「deploy-tunnel 改 ready」 · 对话（owner 在主会话对话里说，由主会话转达）
Tier: heavy — 把服务对外暴露，碰隧道凭证、Casdoor 管理员密码和含个人信息的数据库备份
Phase: 1
Changes: restore-hooks-ci §接口（增补）；restore-hooks-ci §验收标准（增补）

## 给你看的一页
做什么：让 Mortise 在你的 Mac 上用 docker compose 常驻，经 Cloudflare 固定隧道用两个固定子域名对外：服务域名给技能包、审批网页、飞书回调，登录域名给 Casdoor 登录页。不花钱。
你会看到：
- 镜像能构建了，CI 每个 PR 都真构建一次。
- 一份上线用的 compose：数据库、服务、后台进程、Casdoor 和它的库、cloudflared、每天的备份，一条命令起来；密钥和真实域名都在仓库外的本机目录里。
- 外网打开 `https://<服务域名>/health/ready` 是 ok；从审批页点登录，跳到登录域名上的飞书登录页；别的子域名、登录域名上的首页和登录用不到的路径都是 404。
- 数据库和 Casdoor 管理后台从外网打不开，管理员账号从外网也登不进；管理员只在 Mac 本机进后台，密码是随机生成的。
- 飞书审批回调改用固定域名，Mac 睡醒后不用再换隧道、重建审批定义。
- 每天自动备份两个库，留 14 天，备份失败期间旧的不删；运维手册写清首次装机、升级、回滚、备份和恢复、撤掉隧道。
不做：
- 不租任何服务器，不用任何付费服务；不做多租户、监控告警、高可用。
- 登录方式（用飞书登录、登录页的样子）在 feishu-login 那份；任意 MCP 客户端接入和授权确认页在 mcp-consent 那份。这份只把现有的公司账号登录照原样搬上固定域名。
- 不改对外名字里的旧前缀：你定了上线前先改名，在 drop-biz-prefix 那份做。这份等它的实现合进 `main` 之后再实现（它的 spec 已 ready、已合进 `main`）；数据库模式、角色、Cookie 等名字都按它「1. 新旧名字对照表」用 `mortise` 一族。
代价和已知限制：
- Mac 关机、睡眠、断网时服务就停：技能调用失败，飞书里点同意会失败，待批的单可能等到过期。你已接受。
- Cloudflare 在它的边缘解开 HTTPS，看得到经过隧道的全部内容，包括登录令牌和业务数据。这一层信 Cloudflare，记为已知限制。
- 隧道凭证文件在 Mac 上，拿到它的人能冒充这条隧道接走流量；它放仓库外、只有你能读。`cert.pem` 建完隧道就删，以后改 DNS 或删隧道要重新登录 Cloudflare 一次。
- 备份和数据库在同一块硬盘上（按推荐），Mac 丢了或硬盘坏了一起没。备份里有员工的名字、飞书编号、头像链接，Casdoor 存的登录用飞书应用的密钥和应用令牌，和密钥同等保管。
- 时间戳用免费的公共服务，它停了锚定就往后拖，不影响业务；它能看到的只是一个摘要。
- 公开仓库里只写 `<服务域名>`、`<登录域名>` 这样的占位，真实值只在本机。
- Casdoor 升级后登录页可能多用新的路径，外网登录会坏，要改隧道的放行清单。
- 登录域名的 Cloudflare 拦截规则在你的 Cloudflare 账号里，不在仓库，被改掉了没有测试能发现；它只管外网，从 Mac 本机端口进来的请求不经过它。（D11）
要你定的：6 张卡已定（2026-12-12）：名字前缀改成上线前先改，其余按推荐；当时的 8 项 agent 自定你没推翻。挑刺评审查出：只按路径放行挡不住管理员从外网用密码登录，所以按「管理后台怎么挡」那张卡自己写的后手，加了第二层：Casdoor 内置组织只许本机来源登录（要实测），你已确认（2026-12-12）。评审后另加 4 项 agent 自定（真实域名防漏的提交钩子、过渡期用本机登录地址、备份触发方式、白名单怎么设），列在 decisions.md。待实测 5 项（要动你的 Cloudflare 和飞书账号），列在 evidence.md 的探针里。
怎么算做完：
1. 镜像从干净的检出构建得出来，CI 每个 PR 真构建一次，构建失败就不能合（验收 1、2）
2. 上线 compose 和隧道配置的形状对：数据库不对外、只转发两个服务、兜底 404、密钥在仓库外（验收 3、4、5、6、7）
3. 每天备份、能恢复（验收 8、9）
4. 在你的 Mac 上真跑：两个域名外网通、管理后台和数据库外网不通、带访问令牌的请求在边缘被拦、飞书回调走通、时间戳盖得上、睡醒能恢复（验收 10、11、12、13、16）
5. 运维手册能照着装、升级、回滚、撤掉隧道（验收 14、15）

## 外部依据
- 固定隧道的 `cert.pem` 只在建隧道、改 DNS 时用，跑隧道只要凭证文件：evidence E1。
- 转发规则最后一条必须是兜底，常用 404：evidence E2。
- 现在的镜像构建不出来、CI 没构建镜像：evidence E3。
- 演示 compose 的网络和 Casdoor 配置不能直接上线：evidence E4。
- Casdoor 按 IP 限制登录在隧道后面靠不住：evidence E5。
- 任何公开的 RFC 3161 时间戳服务都能直接配：evidence E6。
- 要动 owner 账号或真调外部服务的五项，写成探针 P1 到 P5，起草会话没跑。

## 接口

### 1. 镜像和 CI
- `Dockerfile` 去掉 `COPY adapters ./adapters`，其余不变；镜像在 Mac 本机构建、本机用，不推送。
- CI 加一个 job `image`：在 ubuntu 上 `docker build` 仓库根的 `Dockerfile`，不推送；`ci-ok` 汇总要等它。这改了门禁文件，PR 不开自动合并。

### 2. 上线用的 compose
仓库根新文件 `compose.deploy.yaml`，项目名固定 `mortise`。服务和网络：

```text
服务         网络                     对本机发布的端口
db           data                     无
serve        data, edge, egress       127.0.0.1:<服务端口>:8000
worker       data, egress             无
casdoor-db   casdoor-data             无
casdoor      casdoor-data, edge, egress  127.0.0.1:<登录端口>:8000（管理员只从这里进后台）
cloudflared  edge, egress             无
backup       data, casdoor-data       无

data、casdoor-data、edge：internal: true（不出网）
egress：普通网络，能出网（worker 连飞书和时间戳服务，serve 查飞书和当场投递，casdoor 用飞书登录，cloudflared 连 Cloudflare）
```

- `db`、`casdoor-db` 不发布端口，也不在 cloudflared 所在的 `edge`、`egress` 网络上。
- 每个服务读的环境文件、密钥文件都在本机配置目录（第 4 节），compose 里只写 `${DEPLOY_DIR}` 下的相对路径。
- 沿用演示 compose 里已有的加固：Casdoor 根文件系统只读、去掉全部能力、不许提权；镜像按摘要钉死。
- `backup` 容器按第 5 节备份，每小时看一次、每 24 小时出一份。
- 另有一个一次性的 `migrate`（profile `setup`，`up` 不会起它），装机和升级时手动跑：建角色、设密码、跑迁移。只在 `data` 网络，不发布端口。升级前用 `backup` 里的 `node backup.mjs --now` 马上备份一次，不管有没有新的。（这两样是 ready 之后新增的，owner 2026-12-13 批，见 decisions.md D9。）

实现位置：`compose.deploy.yaml`

### 3. 隧道配置
仓库里放模板 `packages/server/deploy/cloudflared/config.template.yml`，setup 按本机的真实域名和隧道编号生成到本机配置目录：

```yaml
tunnel: <隧道编号>
credentials-file: /etc/cloudflared/<隧道编号>.json
protocol: http2
ingress:
  - hostname: <服务域名>
    service: http://serve:8000
  - hostname: <登录域名>
    path: <登录要用的路径的正则，由探针 P3 定>
    service: http://casdoor:8000
  - service: http_status:404
```

- 只有这两条主机规则，最后一条是兜底 404。
- 隧道编号取自本机配置目录 `cloudflared/` 里凭证文件的名字；还没有凭证时 setup 不写隧道配置。`path` 还是占位、或带 `--local-login` 时，setup 去掉登录域名那一条；`path` 不锚定、或放行了验收 4 的反例时，setup 报错退出。
- 登录域名的放行清单写在仓库模板里（它不是密钥），正则首尾都锚定；不含 `/`、`/login`、`/login/built-in` 这类会落到内置组织密码登录页的路径，不含 `/api/signup`、管理接口、`/api/login/oauth/introspect` 这类登录用不到的接口。具体路径由探针 P3 定；要含跳过登录页用的 `/login/oauth/authorize`、`/api/get-app-login`、`/ProviderHintRedirect.js`（feishu-login「接口」第 4 节），少一条 setup 报错退出。
- 第二层：只按路径挡不住管理员——飞书登录和管理员密码登录走的是同一个 `/api/login`，用哪个应用是请求体里自报的（evidence E5）。所以 Casdoor 内置组织（管理员所在）设 IP 白名单（内置组织是 Casdoor 自己建的，初始化文件改不到它，由 `deploy:setup --casdoor-hardening` 在 Casdoor 起来后经本机端口的管理接口设上，白名单的值写在本机配置里），只放行从 Mac 本机 `127.0.0.1:<登录端口>` 进来时 Casdoor 看到的那个来源地址，不放行 cloudflared 容器的地址；Casdoor 在隧道后面看到的到底是哪个地址，由探针 P3 实测后定（看 cloudflared 带不带 `X-Forwarded-For`）。实测这一层立不住就停下出卡。
- 第三层：Cloudflare 给登录域名加一条拦截规则，请求带 `Authorization` 头、或查询串里有 `accessToken`、`access_token` 的，在边缘就拦掉，到不了 Casdoor（D11，防 feishu-login D7 的账号改绑）。Casdoor 还会不会从别处收令牌（它用的 beego v2.3.8 读参数时带不带表单 POST 的请求体），没核实，P3 前查清；会的话规则照着加条件，加不了就停下出卡。规则在 owner 的 Cloudflare 账号里，不在仓库；开放登录域名时和隧道一起设，按 P3 实测正常登录不被误拦。
- feishu-login 的登录配置落地之前，setup 生成的隧道配置不带登录域名那一条：外网打不开登录页，审批页登录只能在 Mac 本机用；这段时间不把 Casdoor 的密码登录开到外网。过渡期服务配置里的登录地址和 Casdoor 的 `origin` 用 `http://127.0.0.1:<登录端口>`；换成登录域名时签发方随之改变，过渡期里建的账号和审批记录只当测试数据，切换前清掉两个库重来（这时还没有真实用户）。
- 凭证文件 `<隧道编号>.json` 放本机配置目录，0600，以只读卷挂进 cloudflared 容器；`cert.pem` 不挂进任何容器，建完隧道、配完 DNS 后按运维手册删掉。

### 4. 本机配置目录和 setup
- 目录默认 `~/.mortise/deploy/`（环境变量 `DEPLOY_DIR` 可改），0700，里面的文件 0600。放：各进程的环境文件、服务配置（真实域名）、系统配置文件、审计签名私钥、Casdoor 配置和初始化文件、隧道配置和凭证文件、备份目录。
- 命令 `pnpm deploy:setup --service-host <服务域名> --login-host <登录域名>`：生成上面这些文件里能随机生成的密钥（各库密码、Casdoor 管理员密码、审计签名钥匙、防跨站钥匙、Casdoor 签名证书），密钥文件（各库密码、管理员密码、各把钥匙、隧道凭证）已经存在的一律不覆盖，只在没有时生成一次；带域名的配置文件（服务配置、Casdoor 配置、隧道配置）每次按传进来的域名重新生成。两个域名另写进 `${DEPLOY_DIR}/hosts`，一行一个，给提交钩子用。缺参数、环境变量没设时报错退出，什么都不写。Casdoor 管理员密码是 32 字节随机数编码的，不是 Casdoor 的默认密码 `123`。过渡期加 `--local-login`：登录地址和 Casdoor 的 `origin` 用 `http://127.0.0.1:<登录端口>`（第 3 节）。
- 服务配置里（键名按 00-baseline「10. 服务的配置文件」）：`allowedHosts` 含 `<服务域名>` 和健康检查用的 `127.0.0.1:8000`；`allowedOrigins` 含 `https://<服务域名>`；`web.origin` 是 `https://<服务域名>`，`web.csrfKeyFile` 指向 setup 生成的钥匙；`approvalBaseUrl` 是 `https://<服务域名>/approvals`（现有校验要求它等于 `web.origin` 加 `/approvals`）。
- 服务配置里的 OAuth：`resource` 是 `https://<服务域名>/mcp`、`issuer` 是 `https://<登录域名>`；`oauth.web.authorizationEndpoint` 是 `https://<登录域名>/login/oauth/authorize`，`tokenEndpoint` 仍走 compose 里的 `http://casdoor:8000`，`providerHint` 是 `feishu`（feishu-login「接口」第 4 节）。Casdoor 配置的 `origin` 是 `https://<登录域名>`。过渡期见第 3 节。mcp-consent 落地时，它要的两把钥匙也由 setup 生成。
- 后台进程配置的 `authorities` 用 decisions.md 里自定的公共时间戳服务。
- 系统配置文件 `systems.json` 和飞书的环境文件 `env/feishu.env` 归人改，setup 只在没有时放一份空的。公司账号能用的工具是 `systems.json` 登记的全部工具（还要过它自己的权限表）；Casdoor 的角色和它里面同名的角色对应，没有同名角色的人什么都做不了。

实现位置：`packages/server/deploy/setup.mjs`

### 5. 备份和恢复
- 每小时看一次最新那份备份的时间，超过 24 小时（或一份都没有）就对 Mortise 库和 Casdoor 库各跑一次 `pg_dump --format=custom`（Mac 睡醒后不会一直拖着不备份），文件写进本机配置目录下的 `backups/`，文件名带库名和时间，0600；留 14 天，更早的删掉。
- 两个库各看各的最新备份（按文件名里的时间），一个失败不影响另一个；每次看完，删掉这个库文件名时间早于 14×24 小时前的；这一轮备份失败的库一份都不删，有了 24 小时内的好备份再清，免得一直失败时最后一份好的也没了。备份失败在 `backup` 容器日志里写一行 `backup_failed db=<库名>`，不带连接串和密码。
- 恢复：`pnpm deploy:restore --db mortise|casdoor --file <备份文件> --into <新库名>` 恢复到一个新库（新库名已存在就拒绝），不覆盖正在用的库；它在 compose 的 `backup` 容器里跑（数据库不对本机发布端口）；手册写怎么切过去。Casdoor 库一样能恢复：恢复后账号的 `sub` 不变，审计里的用户编号和飞书审批名单才对得上。

实现位置：`packages/server/deploy/backup.mjs`、`packages/server/deploy/restore.mjs`

### 6. 运维手册
`docs/ops/runbook.md` 补这几节：首次装机（装 colima 和 cloudflared、建隧道、配 DNS、删 `cert.pem`、setup、起服务）；发版和部署（升级）；回滚（含回不去的点）；备份和恢复；配置和密钥（变量名和放哪个文件，不写值）；撤掉隧道（停 cloudflared、删两条 DNS 记录、`cloudflared tunnel delete`、删凭证文件，要重新 `tunnel login` 一次，删完再删 `cert.pem`）；告警怎么处理（只写服务停了、备份失败、隧道断了怎么查）。`.env.example` 加新变量名。
- 提交钩子加一步：读 `${DEPLOY_DIR}/hosts`（默认 `~/.mortise/deploy/hosts`），暂存区里出现其中的域名就拦下、退出码非 0（没有这个文件就跳过）。查整个暂存区和文件名，不分大小写，提示里不打印域名。改了 `lefthook.yml`，PR 等 owner 合。

### 7. 迁移和回退
- 先后：依赖 drop-biz-prefix（`docs/features/drop-biz-prefix/`，spec 已 ready、已合进 `main`，PR #39）的实现先合进 `main` 才开工（D5）；登录域名那一条规则和外网验收等 feishu-login 的登录配置（D1）。
- 只加文件，不改数据库结构、不改已有接口；演示 compose 和演示脚本不动。
- 回退：停掉上线 compose，撤掉隧道（第 6 节），数据在本机卷和备份里。
- 升级：本机构建新镜像 → 先备份 → 停服务和后台进程 → 跑迁移 → 起新镜像。回滚：起上一个镜像；迁移只往前走，新版本跑过的迁移旧版本不认，所以跨了迁移的回滚要从升级前那份备份恢复，升级之后写进去的数据会丢，这是回不去的点。
- 上线算完成条件：验收 10 到 13 要在你的 Mac 上用真实域名跑过，标了（live）。

## 一直要成立的规矩
- `compose.deploy.yaml` 里 `db`、`casdoor-db` 没有 `ports`，不在 `edge`、`egress` 网络上。
- 只有 `serve`、`casdoor` 发布端口，且只发布到 `127.0.0.1`。
- 隧道配置模板只有服务域名、登录域名两条主机规则，最后一条是 `http_status:404`，`protocol` 是 `http2`；登录域名的放行正则首尾锚定，不放行 `/`、`/login`、`/api/signup`。
- Casdoor 内置组织有 IP 白名单，外网来的请求用管理员账号登录不了（自动测试只查 setup 会设这一项；行为靠验收 11 实测）。
- 仓库里没有隧道凭证文件、`cert.pem`、真实域名：扫描不到凭证文件的 `TunnelSecret` 字段、`cert.pem` 的令牌段；部署模板、运维手册和三份 spec 的文件夹里出现的带点的域名只有占位和测试里一份白名单（飞书、Cloudflare、三个时间戳服务、GitHub、`example.com` 这类公开地址）；容器名、`127.0.0.1` 不算。
- setup 写出的目录是 0700、文件是 0600，重跑不覆盖已有的密钥文件。
- 部署用的 Casdoor 管理员密码不是 Casdoor 的默认密码，装机时随机生成一次，重跑 setup 不变。
- 备份文件 0600，日志里不出现连接串、密码、密钥。

## 防谁和怎么定级
- 保护什么：数据库（审计、审批单、业务数据的副本，怕泄漏和被改）；Casdoor 管理后台（能给任何人发令牌、改角色，怕被控制）；隧道凭证和 `cert.pem`（能冒充隧道、改 DNS，怕泄漏）。
- 边界：外网 → Cloudflare 边缘 → 隧道 → cloudflared 容器 → `serve` 或 `casdoor`。过边界时，隧道只按主机名和路径转发，`serve` 再按 `allowedHosts` 和身份校验；数据库在隧道够不着的网络上。
- 防谁：外网上任何人，他能访问两个域名的任何路径、发任何请求，拿不到 Mac 本机的登录和文件；公开仓库的读者，他能读全部 git 历史。
- 不防什么：Cloudflare 本身（它解开 HTTPS 看得到明文，信它；出事靠撤掉隧道）；能登录这台 Mac 的人或程序（能读本机配置目录和备份，靠 Mac 的账号密码和磁盘加密）；Mac 关机睡眠导致的停服（你已接受）。
- 资源预算：这份不新增接收外部输入的入口；外部请求的限量照旧由 `serve` 和 Casdoor 自己做。备份只保留 14 天，防止占满硬盘；备份失败期间旧的先不删，硬盘满了要人动手腾空间。
- 定级表：
  - blocker：外网不登录就能读写数据库、进 Casdoor 管理后台或拿到管理员权限；仓库里出现隧道凭证、`cert.pem`、密钥或真实域名。
  - major：违反任何一条验收或「一直要成立的规矩」；外网能访问到两个服务以外的东西；备份没按天跑或恢复不出来。
  - 建议：手册写得不清楚但照着能做；只在本机才能触发、不碰密钥的小问题。

## 验收标准
1. 从干净的检出（只有 git 里的文件）用仓库根的 `Dockerfile` 构建镜像成功；照演示 compose 的启动命令起 `serve`、`worker`，不报缺文件，连上库后 `/health/ready` 返回 200。
2. 测试读 `.github/workflows/ci.yml`：有 `image` job 跑 `docker build`、不推送，`ci-ok` 依赖它；CI 对每个 PR（含只改文档的）都跑。
3. `compose.deploy.yaml` 里 `db`、`casdoor-db` 没有发布端口，不在 `edge`、`egress` 网络上；只有 `serve`、`casdoor` 发布端口，而且只发布到 `127.0.0.1`；没有任何挂载的来源是 `cert.pem` 或 `~/.cloudflared` 目录。
4. 隧道配置模板只转发服务域名和登录域名两个主机名，最后一条是兜底 404，协议是 `http2`；登录域名的放行正则以 `^` 开头、`$` 结尾，按 Go 正则对不带查询串的路径匹配，对一组反例都不放行：`/`、`/login`、`/api/signup`、`/api/get-organizations`、`/api/oauth/register`、`/api/device-auth`、`/api/login/oauth/introspect`；对 P3 记进模板的登录路径都放行，其中必须有 `/login/oauth/authorize`、`/api/get-app-login`、`/ProviderHintRedirect.js`，少一条 setup 拒绝。
5. setup 生成的文件都在仓库外的本机配置目录里，目录 0700、文件 0600；换一组域名重跑，密钥文件逐字节不变、带域名的配置换成新域名；两次在空目录里装机，管理员密码不同、都不是 `123`；缺 `--service-host` 时退出码非 0、目录里什么都没写。
6. 仓库（含模板、文档、测试数据）里找不到隧道凭证文件的密钥字段（印象里叫 `TunnelSecret`）、`cert.pem` 里的 PEM 令牌段（字段名和 PEM 标签以 P1 拿到的真文件为准，测试照真文件的样子写扫描规则）；部署模板、运维手册和三份 spec 文件夹里带点的域名都是占位或白名单里的；`${DEPLOY_DIR}/hosts` 里有一个域名时，暂存一个含它的文件再提交，提交钩子拦下。
7. 生成的服务配置里，第 4 节列的每一项都换成了传进去的两个域名（登录地址指 `oauth.web.authorizationEndpoint`；不带 `--local-login` 时），`oauth.web.providerHint` 是 `feishu`；`systems-check` 和服务启动的配置校验都通过；带 `Host: <服务域名>`、`Origin: https://<服务域名>` 的审批页 POST 不被来源检查拦下。
8. 两个库各自的最新备份超过 24 小时就各跑一次，各出一个文件，文件 0600；文件名时间早于 14 天前的被删掉，但这一轮备份失败的库旧文件都留着，有了 24 小时内的好备份再删；把一个库的密码改错，那个库的日志里有一行 `backup_failed db=<库名>`，另一个库照样备份，日志里没有密码和连接串。
9. 用一份 Mortise 库的备份恢复到新库，服务连上新库能起来，`audit-export` 导出、离线校验通过，恢复前写进去的审批单还在；用一份 Casdoor 库的备份恢复到新库，同一个账号在用户表里的编号（`sub`）不变；新库名已存在时恢复被拒。
10. （live）从外网（手机流量）打开 `https://<服务域名>/health/ready` 返回 200；从审批页点登录，经登录域名直接跳到飞书授权页（跳转出错时停在登录域名上带「用飞书登录」按钮的页面）；登录域名的 `/`、`/login`，服务域名上一个不存在的路径，都是 404。
11. （live）从外网打开 Casdoor 管理后台首页、调 `/api/get-organizations`、用管理员账号 `POST /api/login`（请求体 `application` 填 `app-built-in`，分别带和不带伪造的 `X-Forwarded-For`）、`POST /api/signup`，都拿不到会话或令牌；在 Mac 本机的 `127.0.0.1:<登录端口>` 能用管理员账号进后台。数据库外网够不着由验收 3 守着，不另测。
12. （live）飞书审批回调用固定域名走通：发起一张演示单，在飞书里同意，审批页上这张单 1 分钟内变成已批；Mac 睡眠 30 分钟后唤醒，不改任何配置，5 分钟内外网又能打开 `/health/ready`，再同意一张也走通。
13. （live）后台进程用线上时间戳服务给审计链盖上时间戳：等过一个 `anchorIntervalMs`，`audit-export` 导出里至少有一条带线上时间戳服务回执的锚定记录，离线校验通过。
14. （人工）你在自己的 Mac 上，从一个空的本机配置目录照运维手册装一遍：装 colima 和 cloudflared、建隧道、配两条 DNS、删 `cert.pem`、setup、起服务；照手册升级到一个新构建的镜像后，审批单和审计都还在；回滚到上一个镜像能起来；跨迁移的回滚用一个只在演练里加的空迁移，按手册从升级前的备份恢复。
15. （live）照手册撤掉隧道后，两个域名从外网解析失败或只回 Cloudflare 的错误页，不再有 Mortise 或 Casdoor 的响应；`${DEPLOY_DIR}` 里的隧道凭证文件和 `~/.cloudflared/cert.pem` 都不在了。
16. （live）从外网对登录域名上一条隧道放行的登录路径（P3 定）发请求：先发一次不带令牌的对照请求，回的是 Casdoor 的响应；再分别带 `Authorization: Bearer <随便一串>` 头、带查询串 `access_token=<随便一串>`、带 `accessToken=<随便一串>`，以及 P3 查出 Casdoor 还认的其他带法（比如表单 POST 的请求体、参数名做百分号编码），都被 Cloudflare 拦下，回的是 Cloudflare 的拦截页，不是 Casdoor 的响应，也不带 Casdoor 的会话 Cookie；同时 feishu-login 验收 2 的飞书登录照常走通。

## 对 restore-hooks-ci 的增补
「接口」一节的 CI 工作流加第五个 job `image`（本份「接口」第 1 节），`ci-ok` 的 `needs` 变成 `checks`、`pg`、`image`、`spec-check`；那份验收 5 写的是工作流的 job「恰好是」四个，加上 `image` 后恰好是五个：`checks`、`pg`、`image`、`spec-check`、`ci-ok`，测试仍按「恰好是」断言，不改成「包含」。那份的其余断言都不放宽；「`ci-ok` 的 `needs` 包含工作流里其它每一个 job」这条规矩原样成立。其余 job、触发条件、`ci-ok` 的判断都不变。

提交钩子在 `sdd` 后面加一步 `hosts`：`node packages/server/deploy/check-hosts.mjs`（本份「接口」第 6 节）。那份验收 4「`lefthook.yml` 的内容和测试里写的一份完全相等」原样成立，测试里那一份跟着加这一步；钩子里照旧不跑测试。

## 开放问题
- 登录域名要放行哪些路径、IP 白名单填哪个地址，等 feishu-login 的登录配置落地、在本机按探针 P3 走一遍才能写出来；开工第 3 步前定。
- 演示 compose 和上线 compose 有一半重复，要不要抽公共部分：实现第 2 步写完上线 compose 后看重复多少再定，不影响验收。

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
2026-12-12 · 「接口」先后 · 依赖的 drop-biz-prefix 已批 ready、spec 已合进 `main`（PR #39），把「分支上」改成「等它的实现合进 `main`」，只是澄清 · PR #37
2026-12-12 · 「给你看的一页」 · drop-biz-prefix 的仓库守卫不许 ready 的 spec 写旧前缀，两句里的旧前缀改成「旧前缀」「名字前缀」，意思不变，只是澄清 · drop-biz-prefix 实现分支
2026-12-12 · 页头、「对 restore-hooks-ci 的增补」 · 「接口」第 1 节的 `image` job 会改那份写死的 job 清单，补上页头连接和增补一节；要求没变；那份验收 5 的封闭清单因此多一个，用「增补」连，owner 2026-12-12 定（decisions.md D7） · d205b9ee、509d859c
2026-12-13 · 「接口」第 2 到 6 节、「对 restore-hooks-ci 的增补」 · 实现第二个 PR 时写清隧道编号从哪来、占位时怎么去掉登录域名那一条、哪些文件归人改、提交钩子查什么、公司账号能用的工具和角色怎么从 `systems.json` 推，反例加 `/login/built-in`，要求没放宽；另新增一次性的 `migrate` 服务和 `backup.mjs --now`，等 owner 点名批（decisions.md D9） · 45bfc801、103d47a0、a32495e9
2026-12-13 · 「接口」第 2 节 · 一次性的 `migrate` 服务和 `backup.mjs --now` 是新增的，owner 批了 D9 选 A，「都选 A，推上去开 PR」 · 103d47a0、a32495e9
2026-12-13 · 「给你看的一页」、「接口」第 5 节、「防谁和怎么定级」的资源预算、验收 8 · 放宽：原来到 14 天一律删，改成备份失败的库先不删旧备份，下次成功再按 14 天清；代价是失败期间多占点硬盘，含个人信息的旧备份会一直留到下次备份成功，没有上限（提问里只说了硬盘，没说这一点，写进 plan「需要你」告诉 owner）。主会话问 owner「备份失败时不删旧备份」，owner 答「都选 A，推上去开 PR」（全文见 decisions.md「owner 原话」） · aaddbc01
2026-12-14 · 「接口」第 3 节、验收 16 · 新增登录域名的 Cloudflare 边缘拦截（第三层），防 feishu-login 安全评审报的账号改绑；owner 2026-12-14 点名同意（D11，原话「按 1+2 来」） · a9f3e9c6
2026-12-14 · 「接口」第 3 节、验收 16、「给你看的一页」 · 复审后：Casdoor 还从哪里收令牌写成 P3 前核实、核实出来的也要拦；验收 16 指定打放行的路径、加对照请求和更多带法；补上这一层的代价。都是收紧或照实写 · 55e050f9、e95ef6cd
2026-12-15 · 「接口」第 3、4 节、验收 4、7 · 放宽：feishu-login 新增跳过登录页，登录域名的放行清单要多放 `/ProviderHintRedirect.js`；同时收紧：清单必须含跳转要用的三条路径，少一条 setup 拒绝；服务配置多写 `providerHint`。owner 2026-12-15 点名批准（问句和原话「批准两份都改」见 decisions.md「owner 原话」） · 分支 `claude/feishu-provider-hint`
