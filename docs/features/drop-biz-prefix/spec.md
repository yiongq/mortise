# drop-biz-prefix（对外名字去掉 biz 前缀）

Status: draft
Tier: heavy — 碰权限和凭据：要改数据库角色的授权和行级策略、调用者令牌头的校验、登录 Cookie 名，改漏或改错一处就可能让权限变宽或登录失效
Phase: 1
Changes: 00-baseline（§接口）

## 给你看的一页
做什么：Mortise 的底座是从作者早期的项目 biz-agent-kit 演进来的，很多对外的名字还带着 `biz`：数据库模式和表、数据库角色、调用者令牌头、三个登录 Cookie、审计导出格式、演示用的客户端编号和 OAuth 范围。上线之前把它们一次换成 `mortise` 一族，之后就不再动。现在没有真实用户和数据，演示库能重建，所以不做数据迁移。部署的三份 spec（deploy-tunnel、feishu-login、mcp-consent）等这份做完再上线。
你会看到：
- 新建的库里是 `mortise` 模式、`mortise.approvals` 这些表；连库用的角色叫 `mortise_owner`、`mortise_app`、`mortise_worker`。
- 调用者令牌头写 `mortise-actor+jwt`；浏览器里的 Cookie 叫 `__Host-mortise-session` 这一族；导出的审计文件第一行写 `mortise-audit/1`。
- 演示环境：库叫 `mortise_demo`，Casdoor 里的应用叫 `mortise-web-a`、`mortise-mcp-a` 这些，OAuth 范围叫 `mortise.mcp`。
- 仓库里搜 `biz`，只剩来源说明（NOTICE、README）、飞书接口自己的字段名，和不再改的历史记录（已冻结的 spec 正文、log、调研材料）。要是加一条守卫测试（要你定），以后有人带回旧名它会变红。
不做：
- 不改任何行为：权限、租户隔离、审批规则、审计记录的内容和签名都和现在一样，只换名字。
- 不改已冻结的 spec 正文和 log 里的旧名，只在 00 的页头加一行指到这份。
- 不改飞书接口自己的字段名（`biz_name`、`biz_type`）。
- 不给已有的库做迁移（旧库怎么处理，要你定）。
代价和已知限制：
- 本机已有的库（演示库、走查用的库）要删掉重建，里面的审批单、审计记录会丢；演示数据能用生成器和演示脚本重新生成。
- 改名之前发出的调用者令牌、浏览器里的登录、导出的审计文件都不再认（要不要兼容旧名，要你定）：令牌最长 1 小时本来就会过期，重新签；浏览器要重新登录；旧的导出文件要用旧版本的代码去校验。
- 演示的 Casdoor 要按新模板重建一次；你本机 AI 客户端里要是按 `biz-mcp-a` 这类编号配过 OAuth，要按新编号重配。
- 已冻结的 00 里写的「实现位置」还是旧名，`spec-check` 在这份的 PR 里会报几条「找不到」的警告，不拦；读的时候按「接口」第 1 节的对照表换名。
- feishu-approval 的 log.md 里登记过几条突变，原文带 `biz` 旧名，改名后对不上。突变只在它所属的 spec 是 PR 的主角时重放，那份已冻结，不会再跑；收尾评审时在那份 log 末尾追加「撤销突变」行说明原因。
- 这份要在部署上线之前合进 `main`；部署那几份里写到 `biz` 模式、`biz-web-*` 的地方，要按对照表跟着改（mcp-consent 新加的表会建在 `mortise` 模式下）。
要你定的：5 张卡，都标了推荐；D1、D3 选错难退（上线后再改就是破坏性变更），其余不难退。另有 6 项 agent 自定，列在 decisions.md。
怎么算做完：
1. 全新的库里只有新模式、新角色，没有 `biz`（验收 1）
2. 每个角色的权限、每条行级策略和改名前一模一样，只是换了名（验收 2、3）
3. 令牌、Cookie、导出文件只认新名，旧名按出错处理（验收 4、5、6）
4. 审计记录的哈希和签名不因改名变化（验收 7）
5. 新的迁移运行器连到还带 `biz` 模式的旧库会停下来、叫你重建（验收 8；旧库处理选了「停下报错」才有）
6. 演示一键闭环用新名字跑通（验收 9）
7. 仓库里除了白名单搜不到 `biz`（验收 10；选了加守卫测试才有）

## 外部依据
见 evidence.md：E1 到 E5 是本仓库代码里的事实，E6 是 PostgreSQL 文档里关于角色和改名的事实。

## 接口

### 1. 新旧名字对照表
部署那几份 spec 和以后读旧文档的人，都按这张表换名。新名字的取法见 D1，`mortise_importer` 那一行看 D4。

| 东西 | 旧名 | 新名 |
|---|---|---|
| 数据库模式 | `biz` | `mortise` |
| 表（9 张，表名不变） | `biz.approvals` 等，含运行时建的 `biz.schema_migrations` | `mortise.approvals` 等，`mortise.schema_migrations` |
| 数据库角色 | `biz_owner`、`biz_app`、`biz_worker`、`biz_importer` | `mortise_owner`、`mortise_app`、`mortise_worker`、`mortise_importer`（D4） |
| 调用者令牌头 `typ` | `biz-actor+jwt` | `mortise-actor+jwt` |
| 网页 Cookie | `__Host-biz-session`、`__Host-biz-login`、`__Host-biz-oidc` | `__Host-mortise-session`、`__Host-mortise-login`、`__Host-mortise-oidc` |
| 审计导出格式 | `biz-audit/1` | `mortise-audit/1` |
| 演示库名 | `biz_demo` | `mortise_demo` |
| 演示 compose 项目名 | `biz02a` + 8 位十六进制 | `mortisedemo` + 8 位十六进制 |
| 演示令牌受众 `aud` | `biz-demo` | `mortise-demo` |
| 演示 Casdoor 应用 | `biz-web-a`、`biz-web-b`、`biz-mcp-a`、`biz-mcp-b` | `mortise-web-a`、`mortise-web-b`、`mortise-mcp-a`、`mortise-mcp-b` |
| 演示 OAuth 范围 | `biz.mcp` | `mortise.mcp` |
| 临时目录前缀（代码和测试） | `biz-audit-verify-`、`biz-test-*` 等 | `mortise-` 开头，其余不变 |

实现位置：`packages/core/migrations/0001_init.sql` → `mortise.approvals`
实现位置：`packages/core/sql/bootstrap-roles.sql` → `mortise_owner`
实现位置：`packages/server/src/token.ts` → `mortise-actor+jwt`
实现位置：`packages/server/src/web-security.ts` → `WEB_SESSION_COOKIE`
实现位置：`packages/core/src/audit-export.ts` → `mortise-audit/1`

### 2. 不改的
- 飞书审批定义里的 `biz_name`、`biz_type`：飞书接口自己的字段名（`packages/connectors/src/feishu-approval.ts` → 建审批定义的请求体），值已经是 `mortise`。
- 来源说明里的 `biz-agent-kit`：NOTICE、README，和从它带来的文件第一行的出处。
- 已冻结的 spec 正文、各份 log.md、evidence.md、`research/` 下的材料：只追加或不动；00 页头加一行 `Changed by`。
- 生成的 `docs/README.md`：收尾时用 `python3 .sdd/spec-check.py --index` 重新生成，里面摘自冻结 spec 的旧名留着。
- 迁移锁号 `MIGRATION_LOCK`、表名、列名、策略名、审计事件的内容。

白名单（规矩和验收 10 用）：`biz-agent-kit` 这个词；飞书审批定义里的 `biz_name`、`biz_type` 两个字段名和多语言键 `@i18n@biz`（改它要在飞书里重建审批定义）；`pnpm-lock.yaml`（完整性哈希里会碰巧出现这三个字母）；`.sdd/` 下 sdd skill 管的文件；`docs/features/**`、`docs/architecture/00-baseline/**`、`docs/architecture/master-reference.md`、生成的 `docs/README.md`。其余 git 跟踪的文件里不许有 `biz`。

### 3. 怎么改
- 0001 到 0003 三份迁移、建角色脚本、演示的 `install.sql` 原地改名（D3）。迁移运行器的校验和随之变化，旧库不能接着用。
- `packages/core/src/migrate.ts` → `migrate`：只认 `mortise_owner` 连库，只读写 `mortise.schema_migrations`。
- `packages/server/src/database-role.ts` → `assertDatabaseRole`：期望的角色、模式和策略里的角色名换成新名，查的内容不变。
- `packages/server/src/token.ts`：校验和签发都只用 `mortise-actor+jwt`（D2）。
- `packages/server/src/web-security.ts`：三个 Cookie 常量换名，`__Host-` 前缀和属性不变。
- `packages/core/src/audit-export.ts`：导出头和校验都只用 `mortise-audit/1`（D2）。
- 演示目录（`packages/server/demo/`）、`compose.demo.yaml`、`.env.example`、测试里的名字照对照表改。
- 现行文档：`docs/architecture/overview.md`、`docs/ops/runbook.md` 里的旧名同一个 PR 里改；运维手册加「改名后重建库」的步骤。

### 4. 迁移和回退
- 不是只扩不改：所有名字一次换掉。新代码读不了旧库，旧代码也读不了新库。
- 升级：删掉旧库（或旧的 Postgres 卷），用新代码跑建角色脚本和 `db:migrate`；演示环境重跑演示的 setup；Casdoor 按新模板重建。步骤写进运维手册。
- 回退：回退代码，再删库按旧代码重建。回不去的点：库删了，里面的审批单和审计记录就没了；演示数据能重新生成，审计记录不能。
- 上线不算这份的完成条件：这份合进 `main` 后，部署那几份才上线。

## 一直要成立的规矩
- 新建的库里没有名叫 `biz` 的模式，也没有 `biz_` 开头的角色。
- 每个角色对每张表、每一列的权限，和每条行级策略的名字、命令、适用角色、条件，都等于改名前的快照把名字照对照表换掉之后的样子。
- 服务只用 `mortise_app` 连库能起来，后台进程只用 `mortise_worker`，迁移只用 `mortise_owner`。
- 调用者令牌的 `typ` 只认 `mortise-actor+jwt`，别的值（含 `biz-actor+jwt`）一律按令牌无效拒绝，错误和别的错 `typ` 一样。
- 三个 Cookie 都带 `__Host-` 前缀，属性和改名前一样；只认新名。
- 审计导出头写 `mortise-audit/1`；校验只认这一个格式名。
- 同一个事件、同一把签名密钥，算出的审计哈希和签名与改名前相同。
- 仓库里 `biz`（不分大小写）只出现在白名单里（D5 选 A 时由测试守着）。

## 防谁和怎么定级
- 保护什么：角色之间的权限分隔和租户隔离（怕被改宽）；调用者令牌的校验（怕被放宽）；审计记录能离线校验（怕用不了）。
- 边界：这份不加新入口、不收新的外部输入。风险来自改名本身改漏、改错；过边界时的检查照旧由 Postgres 的授权和行级策略、`token.ts` 的令牌校验、`audit-export.ts` 的校验来做。
- 防谁：防的是实现时改错（人或 agent 把一条策略挂到错的角色上、漏改一处授权、把令牌校验改成多认一种头）。外部的人能做到的事和改名前一样，前提照 00 的「防谁和怎么定级」。
- 不防什么：改名前发出的令牌、浏览器登录、导出文件不再认，这是有意的（D2），演示环境里重新签、重新登录、用旧代码校验兜底。已删的旧库数据回不来（D3），只有演示数据。
- 资源预算：不加接收外部输入的入口，不适用。
- 定级表：
  - blocker：任一角色的权限或行级策略比改名前宽（比如 `mortise_app` 能跨租户读、跨租户读的策略挂到了 `mortise_app` 上）；令牌校验比改名前宽（旧头或任意头能过）；Cookie 丢了 `__Host-` 前缀或安全属性。
  - major：权限比改名前窄，导致功能坏；迁移在全新的库上失败；导出或校验跑不通；演示闭环跑不通；同一事件的审计哈希变了。
  - 建议：文档、注释、测试临时目录名漏改；白名单外残留的 `biz`（D5 选 B 时）。

## 验收标准
1. 在一个全新的 Postgres 上跑建角色脚本和 `db:migrate`：有 `mortise` 模式和 9 张表，有 `mortise_owner`、`mortise_app`、`mortise_worker`（和 D4 定的 `mortise_importer`）；查不到 `biz` 模式，也查不到 `biz_` 开头的角色。
2. 权限快照：从 `information_schema` 的表和列授权、`pg_policies` 里读出的全部授权和行级策略，和仓库里登记的改名前快照（名字已照对照表换掉）逐条相同，不多不少。快照在改名之前用旧代码生成，提交在测试旁边。
3. 服务用 `mortise_app` 连库能起来；换成 `mortise_worker` 或 `mortise_owner` 连库起不来，报错说角色不对。后台进程同理只认 `mortise_worker`。
4. 用 `mortise-actor+jwt` 签的调用者令牌能通过；同样内容、头是 `biz-actor+jwt` 的令牌被拒，返回的错误和头是随便一个错值时一样。
5. 网页登录后，浏览器拿到的 Cookie 名是 `__Host-mortise-session`、`__Host-mortise-login`（配了公司账号登录时还有 `__Host-mortise-oidc`），带 `Secure`、`Path=/`、没有 `Domain`，和改名前的属性一样；只带旧名 `__Host-biz-session` 的请求按没登录处理，跳到登录页。
6. `audit-export` 导出的第一行 `format` 是 `mortise-audit/1`，用 `audit-verify` 校验通过；把这一行改成 `biz-audit/1` 的文件校验失败，报格式不对。
7. 固定的一条审计事件、固定的一把测试密钥，改名后算出的哈希和签名等于改名前记下的值（值写在测试里）。
8. （D3 选 A 才有）新的 `db:migrate` 连到一个还有 `biz` 模式的库：不建任何东西，退出码非 0，报错说这是改名前的库、要删了重建；库里的模式和表都没变。
9. 演示的一键闭环（建环境、起服务、签令牌、读、写、批准、导出、校验）在全新的演示环境里跑通，用的是 `mortise_demo`、`mortise-demo`、`mortise-*` 的 Casdoor 应用和 `mortise.mcp` 范围；要起 Docker 和演示的 Casdoor。（live）
10. （D5 选 A 才有）仓库守卫：在 git 跟踪的文件里搜 `biz`（不分大小写），只命中白名单里的文件或字符串；往白名单外的任一文件加一个 `biz_app`，守卫变红。

## 开放问题
（无）

## 修订记录
