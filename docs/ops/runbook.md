# 运维手册

按操作分节。这里写了步骤不等于授权：部署、读写线上库这类操作，每次要 owner 在当次会话里点名。主机名、域名、IP 不写在这里。

上线的几节（首次装机到告警怎么处理）讲的是在自己的 Mac 上用 `compose.deploy.yaml` 常驻，设计见 `docs/features/deploy-tunnel/spec.md`。本机部分用假域名试跑过；碰 Cloudflare 和飞书的步骤按官方文档写，还没实测，标了「未实测」。

## 首次装机

两个域名在这里写成 `<服务域名>`、`<登录域名>`，真实值只敲进命令，不写进仓库。下面的 `dc` 都是这一条，先在终端里定义，在仓库根目录跑：

```bash
dc() { docker compose --env-file ~/.mortise/deploy/compose.env -f compose.deploy.yaml "$@"; }
```

1. **装工具。** `brew install colima docker docker-compose docker-buildx cloudflared`，按 Homebrew 装完 `docker-compose` 的提示，在 `~/.docker/config.json` 里加 `cliPluginsExtraDirs`（不加会报 `unknown command: docker compose`），再 `colima start`。仓库在 `main` 上、工作区干净，跑过 `pnpm install`。
2. **建隧道，配域名（未实测）。** `cert.pem` 能改你的 DNS，用完就删：
   ```bash
   mkdir -p -m 700 ~/.mortise/deploy/cloudflared
   cloudflared tunnel login
   cloudflared tunnel create mortise
   cloudflared tunnel route dns mortise <服务域名>
   cloudflared tunnel route dns mortise <登录域名>
   mv ~/.cloudflared/<隧道编号>.json ~/.mortise/deploy/cloudflared/
   rm ~/.cloudflared/cert.pem
   ```
3. **生成配置和密钥。** 先照下面「飞书登录」建好登录专用的飞书应用，App Secret 放进钥匙串。每次跑 setup 都要它的两个值，所以也定义成一条命令，后面说「重跑 setup」都是重跑它。`FEISHU_LOGIN_APP_ID`、`FEISHU_LOGIN_KEYCHAIN_SERVICE` 按下面「配置和密钥」从本机映射取得：
   ```bash
   deploy_setup() (
     set +x
     secret=$(security find-generic-password -s "${FEISHU_LOGIN_KEYCHAIN_SERVICE:?}" -a "${FEISHU_LOGIN_APP_ID:?}" -w) || exit 1
     [ -n "$secret" ] || exit 1
     FEISHU_LOGIN_APP_ID="$FEISHU_LOGIN_APP_ID" FEISHU_LOGIN_APP_SECRET="$secret" pnpm deploy:setup "$@"
   )
   deploy_setup --service-host <服务域名> --login-host <登录域名> --local-login
   ```
   登录域名开放（第 7 步）之前都带 `--local-login`：外网打不开登录页，登录只能在这台 Mac 上。能重跑：密钥不变，带域名的配置重新生成。从这时起，提交里出现这两个域名会被提交钩子拦下。
4. **构建镜像，建库，起服务。**
   ```bash
   dc build
   dc run --rm migrate
   dc up -d --wait
   ```
   还没建隧道时，最后一条改成 `dc up -d --wait serve worker casdoor backup`。
5. **看一眼。** `curl -H 'Host: 127.0.0.1:8000' http://127.0.0.1:18090/health/ready` 回 200；`dc ps` 里有健康检查的都是 healthy；`ls ~/.mortise/deploy/backups` 里两个库各有一份。隧道通了以后，从手机流量打开 `https://<服务域名>/health/ready`。
6. **进 Casdoor 后台。** 只能从这台 Mac 开 `http://127.0.0.1:18091/login/built-in`，用户名 `admin`，密码在 `~/.mortise/deploy/secrets/casdoor-admin-password`。在「Casbin权限管理 → 角色」里给组织 `company` 建角色，名称写成系统配置文件 `rbac.roles` 里的名字。人不用建，第一次用飞书登录时自动有账号，再照下面「飞书登录」给角色。
7. **开放登录域名（等 feishu-login 的探针 P1 和 deploy-tunnel 的探针 P3，未实测）。** 白名单存在 Casdoor 的库里，所以要先清库、再设白名单、最后才开隧道，顺序不能换：
   1. `dc down -v`，**两个库全部删除，没有真实用户时才能做**。
   2. 登录应用的重定向地址里加上 `https://<登录域名>/callback`，飞书审批名单里的 `issuer` 都改成 `https://<登录域名>`。不带 `--local-login` 重跑第 3 步的 `deploy_setup`，再跑 `dc run --rm migrate` 和 `dc up -d --wait serve worker casdoor backup`。先不起 cloudflared。
   3. 按 P3 的办法看 Casdoor 现在看到的本机来源地址（删过网络，地址可能变了），写进 `~/.mortise/deploy/casdoor-admin-ip-whitelist`（一行，如 `192.0.2.1/32`），跑 `pnpm deploy:setup --casdoor-hardening`。
   4. 在 Cloudflare 给登录域名加拦截规则（deploy-tunnel D11），加不了、或 P3 证明拦不住就停下，先不开放：请求带 `Authorization` 头、或查询串里有 `accessToken`、`access_token` 的，一律拦掉；P3 查实 Casdoor 还从别处（比如表单 POST 的请求体）收令牌的话，规则照 P3 的结论加条件。规则（2026-12-15 加过，免费版可用）：「安全性 → 安全规则 → 创建规则」，名字 `mortise-login-block-credentials`，操作选「阻止」，表达式：
      ```
      (http.host eq "<登录域名>") and (len(http.request.headers["authorization"]) > 0 or lower(url_decode(http.request.uri.query)) contains "access_token" or lower(url_decode(http.request.uri.query)) contains "accesstoken" or lower(url_decode(http.request.uri.query)) contains "accesskey" or lower(url_decode(http.request.uri.query)) contains "accesssecret" or lower(url_decode(http.request.uri.query)) contains "clientsecret" or lower(url_decode(http.request.uri.query)) contains "password" or any(lower(http.request.headers["content-type"][*])[*] contains "form"))
      ```
      Casdoor 除了 `Authorization` 头和 `accessToken`、`access_token`，还认 `accessKey` 加 `accessSecret`、`clientId` 加 `clientSecret`（也可放 HTTP Basic 头）、`username` 加 `password` 三组参数；正常登录的查询串里本来就带 `clientId`，所以只按 `clientsecret` 拦；参数放查询串、urlencoded 或 multipart 表单体都读（deploy-tunnel evidence P3）。正常登录用不到这些，也不发表单体（`/api/login` 发的是 `text/plain` 的 JSON）。已经加过就不用重加；换了登录域名要改表达式里的主机名。
   5. 确认后台还能从本机登录，再 `dc up -d --wait` 把 cloudflared 起来；从外网照 deploy-tunnel 验收 16 只试拦截那几种请求（验收 16 里「飞书登录照常走通」要等第 6 小步给了角色才算），再用飞书登录一次：这时还没有角色，看到「你的账号还没有权限，请找管理员」就说明登录没被规则拦（账号也建出来了）。
   6. 清库把角色和账号都删了：照上面首次装机第 6 步重建角色，大家重新用飞书登录一次，再给角色；给完再登录一次，进得去审批页、看得到待批列表，开放才算完。

   白名单填错会把自己关在外面，清掉再从第 3 小步重来（清掉之前先停 cloudflared；第 4 小步的规则已经加过就不用重加）：
   ```bash
   dc exec casdoor-db psql -U casdoor -c "update organization set ip_whitelist='' where name='built-in'"
   ```

Mac 重启后跑一次 `colima start`，容器会自己起来。

## 发版和部署（升级）

```bash
docker tag mortise:current mortise:previous
docker tag mortise-backup:current mortise-backup:previous
git pull
pnpm install
dc build
dc exec backup node backup.mjs --now
dc stop serve worker
dc run --rm migrate
dc up -d --wait
```

- 备份那一步两个库都要是 `backup_ok`，不是就停下，别往下走。
- 记下 `migrations applied:` 后面的数字，回滚时要看它。
- 这次改了 `packages/server/deploy/` 下的模板或 setup 时，`dc build` 之后先照上次的参数重跑 setup（「首次装机」第 3 步的 `deploy_setup`），最后一条换成 `dc up -d --wait --force-recreate`。

## 回滚

看升级时迁移跑了几条。

- **先看配置：** `systems.json` 里写了 `labels`，而上一版还不认它（page-polish 之前的版本），就先停服务和后台进程、删掉每一条的 `labels`，再往下走。不删的话两个进程都起不来，报 `unknown_key labels`。
- **0 条：** 起上一个镜像，数据不动。
  ```bash
  docker tag mortise:previous mortise:current
  docker tag mortise-backup:previous mortise-backup:current
  dc up -d --wait
  ```
- **1 条或更多：** 迁移只往前走，旧版本不认新的表结构，只能回到升级前那份备份。**升级之后写进去的审批、审计和会话都会丢，这是回不去的点**，先想清楚。照下一节把升级前那份 `mortise` 备份恢复、切过去，中间「起服务」之前先把镜像标签换回 `previous`。

代码要一起退到上一版（`git switch --detach <上一版的提交>`），compose 文件才对得上。

## 备份和恢复

`backup` 容器每小时看一次，哪个库的最新备份超过 24 小时就备份哪个，文件在 `~/.mortise/deploy/backups/`，名字是库名加 UTC 时间，留 14 天，更早的自动删。备份失败的库先不删旧的，下次成功再清；所以看到有超过 14 天的文件，就是这个库一直没备份成功，用 `du -sh ~/.mortise/deploy/backups` 看占了多少。备份和库在同一块硬盘上，硬盘坏了一起没；里面有员工信息和 Casdoor 里的密钥，和密钥一样保管。要马上备份一次：`dc exec backup node backup.mjs --now`。

恢复总是先恢复到一个新库，再切过去：

1. 恢复。`--into` 的名字已经存在会被拒绝：
   ```bash
   pnpm deploy:restore --db mortise --file <备份文件名> --into mortise_restored
   ```
   整个库卷都没了时，先跑 `dc run --rm migrate` 把角色建回来。
2. 停用这个库的服务，改名切换，原来的库留着：
   ```bash
   dc stop serve worker backup
   dc exec db psql -U postgres -d postgres -c 'ALTER DATABASE mortise RENAME TO mortise_old' -c 'ALTER DATABASE mortise_restored RENAME TO mortise'
   dc up -d --wait
   ```
   Casdoor 的库一样做：`--db casdoor`，停的是 `cloudflared casdoor backup`，改名在 `casdoor-db` 里用 `psql -U casdoor -d postgres`。登录域名开放以后，备份里的白名单可能是旧的或空的：先只起 `dc up -d --wait casdoor`，重跑 `pnpm deploy:setup --casdoor-hardening`（报 `Casdoor refused /api/login` 就是备份里的白名单是旧地址，先用「首次装机」第 7 步的命令清掉），再 `dc up -d --wait`。账号编号（`sub`）跟着备份走，审计和飞书审批名单照样对得上。
3. 看过审批页和 `/health/ready` 没问题，再删旧库：`dc exec db dropdb -U postgres mortise_old`。

## 撤掉隧道

外网立刻进不来，本机的服务和数据不动（未实测）：

1. `dc rm --stop --force cloudflared`。
2. 在 Cloudflare 的网页后台删掉 `<服务域名>`、`<登录域名>` 两条 DNS 记录。
3. `cloudflared tunnel login`（装机时 `cert.pem` 已经删了，要重新登录一次），`cloudflared tunnel delete mortise`。
4. 删掉凭证：`rm ~/.mortise/deploy/cloudflared/*.json ~/.mortise/deploy/cloudflared/config.yml ~/.cloudflared/cert.pem`。

## 告警怎么处理

没有自动告警，靠自己看。先跑 `dc ps`。

| 看到什么 | 怎么查 |
|---|---|
| 外网打不开，本机 `/health/ready` 是 200 | 隧道断了：`dc logs --tail 50 cloudflared`。Mac 刚睡醒等 5 分钟；还不行 `dc restart cloudflared`。日志反复报 `TLS handshake with edge error: EOF`，超过 10 分钟还没有新的 `Registered tunnel connection`，就直接重启：2026-12-25 那次是本机的 Clash 换了虚拟地址，它一直连旧的，没有自己恢复 |
| 本机 `/health/ready` 也不通 | `dc logs --tail 50 serve`。只有一行 `startup_failed` 是配置不对：重跑 setup，或用 `systems-check` 查系统配置文件；503 是连不上库，看 `dc logs --tail 50 db` |
| `docker` 命令都报连不上 | colima 没起：`colima start` |
| `backups/` 里最新的文件超过 25 小时 | `dc logs backup` 里找 `backup_failed db=<库名>`，再跑 `dc exec backup node backup.mjs --now`；查硬盘满没满、库起没起来。硬盘满了要先手动腾空间，备份失败时旧备份不会自己删 |
| `worker` 是 unhealthy，日志里有 `worker_anchor_failed` | 时间戳服务连不上，审计照记、盖章往后拖，不影响业务。一直不好就换 decisions.md 里的备选：改 `packages/server/deploy/setup.mjs` 的 `authorities`，重跑 setup |
| `worker_delivery_failed` | 发飞书的消息没投成，原因词见下面「投递记录里的原因词」 |

## 配置和密钥

环境变量的名字和用途见仓库根的 `.env.example`。

上线时全部在 `~/.mortise/deploy/`（`DEPLOY_DIR` 可以改），目录 0700、文件 0600，由 `pnpm deploy:setup` 写。自己动手改的只有三个，改完都要重跑 setup（参数和上次一样），再 `dc up -d --wait --force-recreate`：

| 文件 | 放什么 |
|---|---|
| `systems.json` | 系统配置文件（接哪些系统、谁能做什么）。`tenantId` 写 `company`。第一次是空的 |
| `env/feishu.env` | 四个飞书环境变量，服务和后台进程都读 |
| `cloudflared/<隧道编号>.json` | 隧道凭证，建隧道时移进来 |

有真实用户以后不要换登录域名：用户编号是按它算的，一换所有人的编号都变，以前的审计和飞书审批名单就对不上了。换服务域名要多做一步：Casdoor 的初始化文件只建还不存在的对象，重跑 setup 改不到它已经存下的登录回调地址，要在后台把应用 `mortise-web` 的回调地址改成新的 `https://<服务域名>/login/oidc/callback`。`packages/server/deploy/casdoor/init-data.template.json` 里别的改动也一样：有真实用户以后先在后台手改，再把同样的改动写回模板。

其余的不要手改，重跑 setup 会盖掉：`secrets/` 是密钥原件（各库密码、Casdoor 管理员密码、审计签名钥匙、防跨站钥匙、Casdoor 签名证书），只在没有时生成一次，丢了审计就续不上、Casdoor 发的令牌就不认，要自己另存一份；`env/`、`serve/`、`worker/`、`casdoor/` 是从它们拼出来的；`audit-public.pem` 给 `audit:verify` 用。部署时按 AGENTS.md 的本机映射取得非密钥参数 `FEISHU_APP_ID`、`FEISHU_KEYCHAIN_SERVICE`、`FEISHU_APPROVAL_SERVICE_PREFIX`，登录应用的 `FEISHU_LOGIN_APP_ID`、`FEISHU_LOGIN_KEYCHAIN_SERVICE` 也一样，跑 `deploy_setup` 前在同一个 shell 里 `export` 好。由操作者在本机设置，勿把密钥写进映射。按既有部署授权从钥匙串写入 `env/feishu.env`，关闭命令跟踪，读取失败就停下。

```bash
(
  set +x
  umask 077
  secret=$(security find-generic-password -s "${FEISHU_KEYCHAIN_SERVICE:?}" -a "${FEISHU_APP_ID:?}" -w) || exit 1
  [ -n "$secret" ] || exit 1
  printf 'FEISHU_APP_SECRET=%s\n' "$secret" >> ~/.mortise/deploy/env/feishu.env
)
```

### 飞书登录

公司账号登录只有「用飞书登录」一种，用一个只管登录的飞书应用。Casdoor 的库和备份里会有这个应用的密钥，所以它不许开业务权限，也不要拿接多维表格、审批的那个应用顶替。建登录应用的几步 2026-12-15 在飞书后台走过、本机登录通过（feishu-login 的探针 P1）；Casdoor 后台的几步在本机点过。

**建登录应用（一次）**

1. 开发者后台新建一个企业自建应用，比如叫「Mortise 登录」。
2. 「权限管理」只开一项：获取用户 user ID（`contact:user.employee_id:readonly`），在「用户身份权限」那一栏，免审批；P1 证实一项就够。名字和头像按文档不用开权限就给。邮箱、手机号、受雇信息和任何业务权限都不开。
3. 「安全设置 → 重定向 URL」加 `http://127.0.0.1:18091/callback`，开放登录域名时再加 `https://<登录域名>/callback`，一字不差。
4. 创建版本，「可用范围」只选要用 Mortise 的人，发布。以后加人先改这里、再发一版。
5. 在本机映射里记下 `FEISHU_LOGIN_APP_ID`（App ID）和 `FEISHU_LOGIN_KEYCHAIN_SERVICE`（自己起的钥匙串服务名），再把 App Secret 放进钥匙串，命令会提示输入，不显示：
   ```bash
   security add-generic-password -U -s "${FEISHU_LOGIN_KEYCHAIN_SERVICE:?}" -a "${FEISHU_LOGIN_APP_ID:?}" -w
   ```

不要在 Casdoor 里给技能、脚本或别的程序建应用（客户端），也不要把 Casdoor 发的令牌交给它们：拿到某人 Casdoor 访问令牌的程序，可能把那个账号改绑到别的飞书上（feishu-login D7）。技能要用 mcp-consent 那套 Mortise 自己签的令牌；那份的回退要在 Casdoor 里建 MCP 客户端，建之前先问 owner。

不要删了重建：账号编号是飞书给这个应用的 `open_id`，换一个应用，所有人的编号都变，以前的审计和飞书审批名单就对不上了。只换 App Secret 没事：在飞书后台重置，钥匙串里照上面换掉，再到 Casdoor 后台「身份认证 → 提供商 → feishu」改「客户端密钥」。

**来了新同事**

1. 他打开审批页，用飞书登录一次，会看到「你的账号还没有权限，请找管理员」。这时账号已经有了，用户名是他的飞书 `user_id`。
2. 进 Casdoor 后台，「Casbin权限管理 → 角色」，打开要给的角色，在「包含用户」里加上他，保存。他重新登录就生效。一个人有几个角色时，按系统配置文件 `rbac.roles` 里的先后取第一个。
3. 他要在飞书里批单：「用户管理 → 用户」打开他的账号，抄下「标识符」，在系统配置文件 `feishuApproval` 的审批人名单里加一条：`tenant` 写 `company`，`sub` 写标识符，`feishuUserId` 写用户名，`roles` 写他在各系统的角色（格式见 docs/features/feishu-approval/spec.md「接口」第 1 节）。`issuer` 要和服务现在认的一样：登录域名开放后写 `https://<登录域名>`，还带着 `--local-login` 时写 `http://127.0.0.1:18091`，开放那天全部改过来。写错不会报错，但名单里的人和登录的人会算成两个人，本人可能批得了自己的单。重跑 setup，再 `dc up -d --wait --force-recreate serve worker`。

**停用一个人**

Casdoor 后台打开他的账号，开「被禁用」，保存；从各个角色里去掉他（只禁用，不要删账号：删了账号，角色里还留着他的名字，他再用飞书登录一次就会建出同名账号、直接带回原来的角色；非删不可时先从所有角色里去掉）；他在飞书审批名单里的话也删掉，照上一段最后一步重启。已经登录的审批页最多再用 15 分钟。

**飞书登录坏了（应急）**

审批页点登录会跳过 Casdoor 登录页、直接去飞书（feishu-login「接口」第 4 节），只藏按钮挡不住这一跳。所以不管是演练还是真坏了，第一步都是「身份认证 → 应用 → mortise-web」，「提供商」表里 `feishu` 那一行的「可登录」关掉、保存，登录就停在 Casdoor 登录页；修好后再打开（这一步没点过）。在 Mac 本机进 Casdoor 后台（`http://127.0.0.1:18091/login/built-in`）临时打开密码登录。登录域名开放着的话，这段时间外网的人能对设了密码的账号试密码，所以只给要用的人设、密码设长的随机值、修好马上关。

1. 「用户管理 → 用户」打开要用的人，「设置密码...」。
2. 「身份认证 → 应用 → mortise-web」，「界面定制」页：「登录方式」里那一行从「验证码」改成「密码」；「登录项」里把「用户名」「密码」「登录按钮」三行的「是否可见」打开；保存。
3. 登录页上就有了用户名和密码框。用户名是飞书 `user_id`，登录后照常能批单。

关回去：同一页改回「验证码」、关掉那三行、保存，登录页只剩飞书按钮；「提供商」表里 `feishu` 的「可登录」打开、保存，点登录又会直接去飞书。再清掉这些密码：

```bash
dc exec casdoor-db psql -U casdoor -c "update \"user\" set password='' where owner='company'"
```

### 开启 MCP 客户端授权

这是可选配置。先备份，按「首次装机」运行 `dc run --rm migrate`，确认已应用 `0004_oauth_clients.sql` 和 `0005_oauth_grants.sql`。保留审批页的公司登录配置，`web.origin` 要和 `oauth.resource` 的源一致。Casdoor 的网页应用开启授权码和续期，启用轮换，续期有效期至少 720 小时。动态注册只在 Mortise 开放。

1. 在仓库外的部署目录 `serve/` 里以服务用户生成两把专用钥匙。先确认下面两个文件名都没有使用，权限设为 0600。把它们随配置单独加密备份，和数据库备份分开存放。不要复用审计、登录或其他签名钥匙。
   ```bash
   (umask 077 && set -C && openssl genpkey -algorithm ED25519 > oauth-sign.pem &&
     node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))' > oauth-grant.key)
   ```
2. 在 `SERVER_CONFIG_FILE` 指向的 JSON 的 `oauth` 对象内添加以下成员。文件路径相对配置文件，`readTools` 只填 `oauth.tools` 中真实存在的读工具名，空数组关闭个人令牌生成。没有旧接入时各组织的 `clients` 可设为 `[]`，保留 `webClientId`。部署脚本重新生成配置后须核对这一段。
   ```json
   "authorizationServer": {
     "signingKeyFile": "oauth-sign.pem",
     "grantKeyFile": "oauth-grant.key",
     "readTools": [],
     "accessTokenSeconds": 900,
     "refreshTokenDays": 30,
     "personalTokenDays": 30
   }
   ```
3. 运行 `dc up -d --wait --force-recreate serve worker`。检查 `/.well-known/oauth-protected-resource/mcp` 中的授权地址是服务自己的源。再查 `/.well-known/oauth-authorization-server`，确认 `registration_endpoint` 指向同源的 `/oauth/register`，没有 `client_id_metadata_document_supported` 字段。客户端填 `https://<服务域名>/mcp`，登录后核对客户端来历、跳回地址和工具再点允许。授权请求在该进程内保存 10 分钟，重启后重新发起。用户可在 `/oauth/grants` 撤销授权，到 `/oauth/personal-token` 生成或作废个人取数令牌。个人令牌只显示一次，只交给脚本所在进程，不能查审批状态或登录审批台。
4. 续期遇到 503 可稍后重试，避免并行续期。已用的授权码或续期令牌再用会撤销整条授权。若 Casdoor 已轮换但响应丢失，下次续期被拒时请重新授权。个人令牌每满 15 分钟在下一次取数前核对一次公司权限。

**换钥匙与回退**

用新文件名按第 1 步生成新钥匙，更新对应的文件名并重启服务。更换签名钥匙使旧访问令牌失效，仍有效的续期令牌可换新。更换加密钥匙前先让用户撤销授权，换后旧授权无法续期，个人令牌须重新生成，已签发的访问令牌在未撤销时最长还能使用 15 分钟。恢复旧备份需配套钥匙。

回退时移除 `oauth.authorizationServer`，还原各组织非空的旧 `clients` 配置，再重启。新路由关闭，Mortise 令牌不再受理，资源发现指向 Casdoor，五张表保留。重新启用同一组钥匙前要考虑仍有效的授权。部署模板预留的旧客户端编号没有对应应用时只能使用审批页。要恢复旧 MCP 接入，在 Casdoor 后台为对应组织单独新建公开 MCP 应用，选择该组织的证书，配置实际回调地址和授权码、PKCE，将它的客户端编号填进该组织的 `clients`，重启服务。网页客户端编号不能放进此名单。

### 接飞书多维表格

要做四件事，前三件在飞书里，最后一件在 Mortise 这边。

1. **建应用、勾权限。** 在飞书开放平台的开发者后台建一个企业自建应用。权限管理里开通两项应用身份权限：`base:record:retrieve`（查询记录）、`base:record:create`（新增记录）。只读不写的部署只开第一项。
2. **发版。** 创建一个版本并发布。没发过版的应用可能调不通接口。可用范围只含所有者和 5 名以内成员时免审核，几秒内生效；范围更大要等企业管理员审核。
3. **把应用加为表格的协作者。** 打开要接的多维表格，「… > 更多 > 添加文档应用」，搜应用名，权限选「可编辑」（只读的部署选「可阅读」）。每个多维表格都要加一次；没加时调用应该返回 `feishu_forbidden`（按文档的错误码推的，这种情形没实测过）。
4. **配 Mortise。**
   - 密钥：应用的 App Secret 放进环境变量 `FEISHU_APP_SECRET`，服务（serve）和后台进程（worker）都要设。不写进系统配置文件，不进仓库。没设时这两个进程不启动，报 `missing_env FEISHU_APP_SECRET`。
   - 系统配置文件（`SYSTEMS_CONFIG_FILE` 指的那个）里加一条 `connector` 为 `feishu` 的系统，`settings` 写应用编号、租户和表的清单，格式见 `docs/features/feishu-connector/spec.md`「接口」第 1 节。`appToken` 填多维表格地址里的编号；表格放在知识库里时，填地址栏 `/wiki/` 后面那一串。
   - 给工具和参数写中文名（可选）：同一条系统里加 `labels`，审批页和授权页就显示中文名，没写的显示原始名字。照 `skill-packs/manufacturing/examples/systems.json` 抄，格式见 `docs/features/page-polish/spec.md`「接口」第 1 节。从旧版本升上来不加也能用，但授权页原来写死的 10 个中文名会变回原始工具名。名字写反会误导审批人，写完打开一张单，对照参数旁边的原名看一遍。
   - 改完先离线检查：`node --import tsx packages/server/src/cli/systems-check.ts <文件>`。它说出第几条、哪个位置、什么问题，不查环境变量，也不连飞书。
   - 从不认 `labels` 的旧版本升级：先停服务和后台进程，换成新版本，再加 `labels`、用新版本的 `systems-check` 查过，最后一起起。旧版本读到 `labels` 就起不来。
   - 重启服务和后台进程。配置只在启动时读一次。

### 接飞书审批

在上面「接飞书多维表格」的应用上再做这几件事。

1. **开权限。** 开发者后台的权限管理里开通 `approval:external_approval`、`approval:external_instance`、`approval:approval:readonly`（都是免审权限），然后发版（同上第 2 步）。
2. **备三把随机值。** 回调口令、回调加密密钥、任务签名密钥，各至少 32 个字符，互不相同。在 owner 本机放进钥匙串，账户名都用 App ID。先按「配置和密钥」设好本机参数。
   ```bash
   (
     set +x
     for name in callback-token callback-key context-key; do
       value=$(openssl rand -base64 33) || exit 1
       [ "${#value}" -ge 32 ] || exit 1
       security add-generic-password -U -s "${FEISHU_APPROVAL_SERVICE_PREFIX:?}-$name" -a "${FEISHU_APP_ID:?}" -w "$value" || exit 1
     done
   )
   ```
   起进程前取出来放进环境变量 `FEISHU_APPROVAL_CALLBACK_TOKEN`、`FEISHU_APPROVAL_CALLBACK_KEY`、`FEISHU_APPROVAL_CONTEXT_KEY`（`security find-generic-password -s <服务名> -a <App ID> -w`），不打印；本机开发时不写文件，上线时写进 `env/feishu.env`（等 owner 定，deploy-tunnel 的 decisions.md D10）。签名密钥只给 Mortise，不填到飞书任何地方。
3. **配名单。** 系统配置文件里加 `feishuApproval`（格式见 `docs/features/feishu-approval/spec.md`「接口」第 1 节）：`appId`、审批人名单（飞书 `user_id` 在管理后台成员详情里看）、要只在审批页批的工具写进 `pageOnly`。先不写 `approvalCode`，跑 `systems-check`。
4. **开隧道（还没有线上部署时）。** 回调地址是服务配置里 `approvalBaseUrl` 的源加 `/feishu/approval/callback`，要飞书能访问。本机用 cloudflared 临时隧道，加 `--protocol http2`；把隧道的主机名写进服务配置的 `allowedHosts` 和 `approvalBaseUrl`。隧道地址变了要从这一步重做。上线以后用固定的 `<服务域名>`，不用这一步；三把值写进 `env/feishu.env`，第 5 步换成 `dc run --rm serve node --import tsx src/cli/feishu-approval-setup.ts`（未实测）。
5. **建审批定义。** 设好 `SERVER_CONFIG_FILE`、`SYSTEMS_CONFIG_FILE`、`FEISHU_APP_SECRET` 和前两把值，跑 `pnpm --filter @mortise/server feishu-approval-setup`。它只打印一个编号，填进 `feishuApproval.approvalCode`。回调地址、口令或加密密钥变了都要重跑。
6. **重启服务和后台进程**，四个飞书环境变量都要设。缺了不启动，报 `missing_env` 或 `too_short` 加变量名。

换密钥：换环境变量、重跑第 5 步、重启。换之前发出的待办和卡片在飞书里按同意会被拒，要去审批页批（只有公司账号登录的租户能，见下面「审批从哪儿批」）。

回退：先从系统配置文件删掉 `feishuApproval` 再回退代码；旧代码的 `db:migrate` 会因为已执行的 `0003` 不在目录里报 `applied migration was deleted`，要跑它之前以 `mortise_owner` 撤掉 `0003` 给 `mortise_worker` 的四列 `SELECT` 权限、删掉 `mortise.schema_migrations` 里 `0003_worker_approval_status.sql` 那一行；发件箱里没发完的 `approval_sync.` 行想干净就先标成 `failed`；飞书里留下的单子在飞书审批后台手动处理。

### 审批从哪儿批

- 审批要公司账号登录或飞书审批，只配令牌登录时审批页只读；集成用调用者令牌的租户配不了公司账号登录，只能在飞书里批。没有能批单的接口，工具凭证批不了。
- `pageOnly` 的工具在没有公司账号登录的租户里也会起单时，服务起不来，报 `configuration rejected: feishuApproval.pageOnly.<序号>: page_unreachable`；`systems-check` 只读系统配置、查不出这项，以 serve 启动为准；feishu-approval 里 `pageOnly` 的配置样例只适用于有公司账号登录的租户。
- 审批人能登录的任何 Casdoor 应用（含共享应用）一律不开设备码授权和设备登录方式，组织 `company` 的动态注册也一直关着，开了访问令牌就能冒充刚登录过的人。
- 调用者令牌租户能起单、却既没有公司账号登录也没配飞书审批时，服务照常起来，但写操作没人能批，只能等过期；部署前自己核对。

### 改飞书的设置之前

- 要删掉 `feishu` 这一条，或改可写表的列（飞书列名、选项、必填、删列）：先等这张表在发件箱里的消息都投完或失败。不然留下的消息发不出去，或重试时请求体变了被飞书拒绝，而表里可能已有上一次写的那一行。
- 飞书里给单选列加了选项：把它加进设置的 `options` 再重启，否则 Mortise 拒绝这个值。
- 飞书里改了列名：设置里的 `column` 要跟着改，否则查询报 `feishu_rejected`。

### 投递记录里的原因词

| 原因词 | 意思 | 怎么办 |
|---|---|---|
| `feishu_busy`、`feishu_unreachable` | 限流、超时、一时写冲突、连不上 | 不用管，后台自己重试 |
| `feishu_auth_failed` | 换不到令牌 | 核对 `FEISHU_APP_SECRET` 和设置里的应用编号；后台会重试 |
| `feishu_forbidden` | 应用没权限，或不是这张表的协作者 | 照上面第 1、3 步补；这条消息已标失败，不会自己重发 |
| `feishu_quota_exceeded` | 企业的月调用量用完 | 等下个月或升级飞书版本；消息已标失败 |
| `feishu_rejected` | 飞书明确拒绝，比如列名对不上、行数满了 | 看记录里的错误码，改设置或表格 |
| `feishu_outcome_unknown` | 这条消息入箱超过 1 小时还没投成，不再重发 | 人去飞书表格里核对有没有这一行，没有就重新提一次 |
| `feishu_unknown_table`、`feishu_invalid_input` | 消息入箱以后设置改了：那张表删了、不再可写，或列对不上了 | 设置改回去也不会重发；按现在的设置重新提一次 |
| `feishu_wrong_tenant` | 消息入发件箱时的租户和现在设置里的 `tenantId` 对不上；发件箱里还有旧消息时改了 `tenantId` 就会出现 | 核对设置里的 `tenantId` 最近有没有改过；没改过再当成程序问题报出来 |
| `feishu_unknown_operation` | 消息不是连接器认识的操作；正常用不会出现 | 当成程序问题报出来 |

飞书审批同步（操作名 `approval_sync.open`、`notify`、`result`、`expire`）用同一套原因词。`{ "skipped": true }` 的应答是单子投之前已经决定了，正常。`feishu_invalid_input` 在这里是载荷或 `approvalCode` 不对，当成程序或配置问题报出来。同步失败不影响在审批页批。

## 装演示数据

把 `demo-data/factory/` 的 9 张表装进飞书多维表格，给晨报、保养工单两个技能读。spec：`docs/features/factory-demo-feishu-load/spec.md`。

### 飞书里先做三件事
1. **新建表格。** 在飞书里新建一个空的多维表格（如「Mortise 演示封测厂」），时区用东八区、没有夏令时的（上海、新加坡都行）。不要开「高级权限」：开了而应用不是「可管理」时，查询会成功但返回空，脚本会当成空表再装一遍。
2. **把应用加成文档应用。** 表格里「… > 更多 > 添加文档应用」，搜「Mortise」，权限选「可编辑」（实测够建表、写行、删行）。
3. **给应用加三项权限。** 开发者后台的权限管理里，在「接飞书多维表格」第 1 步那两项之外再开 `base:table:create`（建数据表）、`base:table:read`（列出数据表）、`base:record:delete`（删除记录）。2026-12-06 在 owner 的企业里实测是免审，勾上就生效，不用另发版。

表格的编号就是地址栏里的那一串；表格在知识库里时，填 `/wiki/` 后面的节点编号。编号不写进仓库。

### 命令
密钥只放进进程的环境变量（取法见 AGENTS.md「开发」），`FEISHU_APP_ID` 是应用的 App ID。每条命令都要显式给 `--app-token`，没有默认值。

```bash
pnpm demo-data:feishu load --app-token <编号> --dry-run   # 先看：打算建哪些表、加删多少行，不写
pnpm demo-data:feishu load --app-token <编号>             # 装；能重跑，已经一致时一行不写
pnpm demo-data:feishu verify --app-token <编号>           # 用连接器的读法读回来和 CSV 逐格比
pnpm demo-data:feishu config --app-token <编号> --template skill-packs/manufacturing/examples/systems.json --out .sdd/local/systems.factory-demo.json
```

- `config` 把样例里的应用编号、表格编号、9 个数据表编号换成真的，写到 `--out`；`--out` 放 `.sdd/local/`（不进 git），已存在时拒绝覆盖。写完用 `node --import tsx packages/server/src/cli/systems-check.ts <文件>` 检查。
- 相对路径按仓库根解析（pnpm 在仓库根跑脚本）。
- 标准输出是一个 JSON 对象（每张表的编号、行数、加删条数、`result`），标准错误是进度。退出码：0 成功；2 用法错误或 CSV 不对；10 缺环境变量；11 表格里同名表的列对不上（一行没写，手改表或换表格）；12 飞书不认凭据或没权限（查上面第 2、3 步）；13 飞书的其它失败（重跑即可）；14 核对不一致（输出里写了哪张表、什么原因）；15 一次运行的请求超过 200 个。
- `load`、`verify` 报 `other_rows` 或 `blank_rows`：表里有不是脚本写的行（出处不以 `synthetic/`、`mortise/` 开头），脚本不删它，在飞书里手删。

### 清理和回退
- `pnpm demo-data:feishu clean --app-token <编号>`：删演示行和空行，表和列留着，编号不变，本机配置不用重生成。先加 `--dry-run` 看要删多少。
- `clean --rows skill`：只删保养工单技能真跑时写的行（出处以 `mortise/` 开头）。
- 整个不要了：在飞书里删掉整个表格；三项权限在开发者后台去掉。脚本没有删表的权限，探针留下的 `zz_probe` 和表格自带的「Table」要手删。

## 改名后重建库

数据库模式、角色、令牌头、Cookie、导出格式的名字换成了 `mortise` 一族，旧名和新名的对照见 [drop-biz-prefix](../features/drop-biz-prefix/spec.md)「接口」第 1 节。新代码读不了旧库，旧库要删了重建，库里的审批单和审计记录跟着没了（演示数据能重新生成）。新的 `db:migrate` 碰到旧库或旧角色会报 `Pre-rename database or roles found` 停下，什么都不建。

升级：
1. 最省事：删掉整个 Postgres 卷重建。
2. 不删卷：以超级用户在每个用过旧角色的库里对四个旧角色跑 `DROP OWNED BY`，删掉旧库，再 `DROP ROLE` 这四个角色；旧角色名见上面那份 spec「迁移和回退」。
3. 用新代码跑建角色脚本（`packages/core/sql/bootstrap-roles.sql`）和 `db:migrate`；演示环境重跑演示的 setup；Casdoor 按新模板重建。
4. 改名前发出的调用者令牌、浏览器登录不再认，要重新签、重新登录；改名前导出的审计文件，把第一行的格式名换成 `mortise-audit/1` 再校验。

回退：回退代码，用同样的办法清掉 `mortise` 模式和 `mortise_*` 四个角色，再按旧代码重建。

## 修订
- 2026-12-05 · 建立，只写了接飞书的配置 · 第一个要配外部系统的连接器 · feishu-connector
- 2026-12-06 · 加「接飞书审批」 · feishu-approval
- 2026-12-06 · 加「装演示数据」一节 · 演示数据装进飞书的脚本 · factory-demo-feishu-load
- 2026-12-06 · 加「审批从哪儿批」 · 去掉决定审批的接口，令牌登录的审批页只读 · approval-decision-channel
- 2026-12-12 · 加「改名后重建库」，角色名换成新名 · 对外名字换成 mortise 一族 · drop-biz-prefix
- 2026-12-13 · 加首次装机、发版和部署、回滚、备份和恢复、撤掉隧道、告警怎么处理；「配置和密钥」加本机配置目录的文件表 · 上线用的 compose、setup 和备份做好了 · deploy-tunnel
- 2026-12-13 · 飞书应用标识和钥匙串服务名改用本机配置，避免公开本机参数 · [PR #51](https://github.com/yiongq/mortise/pull/51)
- 2026-12-13 · 加「飞书登录」一节（建登录应用、新同事加角色、停用、应急）；首次装机、发版和换服务域名跟着改 · 上线的公司账号登录改用飞书 · feishu-login
- 2026-12-14 · 「飞书登录」加不建别的客户端、只禁用不删账号；首次装机第 7 步加 Cloudflare 拦截规则；登录应用的钥匙串服务名改用本机配置 · 安全评审的账号改绑和删账号两条（feishu-login D7、deploy-tunnel D11） · feishu-login
- 2026-12-15 · 「飞书登录」建登录应用的几步按实际后台改准，去掉「等 P1」 · 探针 P1 在本机用真飞书登录通过 · feishu-login
- 2026-12-24 · 「接飞书多维表格」加怎么写 `labels` 和升级的先后，「回滚」加先删 `labels` · 审批页和授权页的中文名写在系统配置文件里 · page-polish
- 2026-12-29 · 「告警怎么处理」的隧道一行加 Clash 换虚拟地址的情形 · 2026-12-25 起外网断了 36 小时，重启 cloudflared 才恢复 · page-polish
