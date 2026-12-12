# drop-biz-prefix（对外名字去掉 biz 前缀）

Status: implemented
Approved: ready · 2026-12-12 · 「drop-biz-prefix 改 ready」 · 对话
Approved: implemented · 2026-12-13 · 「drop-biz-prefix 改 implemented，推到 #41」 · 对话
Tier: heavy — 碰权限和凭据：要改数据库角色的授权和行级策略、调用者令牌头的校验、登录 Cookie 名，改漏或改错一处就可能让权限变宽或登录失效
Phase: 1
Changes: 00-baseline §接口（增补）

## 给你看的一页
做什么：Mortise 的底座是从作者早期的项目 biz-agent-kit 演进来的，很多对外的名字还带着 `biz`：数据库模式和表、数据库角色、调用者令牌头、三个登录 Cookie、审计导出格式、演示用的客户端编号和 OAuth 范围。上线之前把它们一次换成 `mortise` 一族，之后就不再动。现在没有真实用户和数据，演示库能重建，所以不做数据迁移。部署的三份 spec（deploy-tunnel、feishu-login、mcp-consent）等这份做完再上线。
你会看到：
- 新建的库里是 `mortise` 模式、`mortise.approvals` 这些表；连库用的角色叫 `mortise_owner`、`mortise_app`、`mortise_worker`。
- 调用者令牌头写 `mortise-actor+jwt`；浏览器里的 Cookie 叫 `__Host-mortise-session` 这一族；导出的审计文件第一行写 `mortise-audit/1`。
- 演示环境：库叫 `mortise_demo`，Casdoor 里的应用叫 `mortise-web-a`、`mortise-mcp-a` 这些，OAuth 范围叫 `mortise.mcp`。
- 仓库里搜 `biz`，只剩来源说明（NOTICE、README）、飞书接口自己的字段名，和不再改的历史记录（已冻结的 spec 正文、log、调研材料）。有一条守卫测试守着，以后有人带回旧名它会变红。
不做：
- 不改任何行为：权限、租户隔离、审批规则、审计记录的内容和签名都和现在一样，只换名字。
- 不改已冻结的 spec 正文和 log 里的旧名，只在 00 的页头加一行指到这份。
- 不改飞书接口自己的字段名（`biz_name`、`biz_type`）。
- 不给已有的库做迁移：旧库删了重建，新的迁移运行器见到旧库会停下提示。
代价和已知限制：
- 本机已有的库（演示库、走查用的库）要删掉重建，里面的审批单、审计记录会丢；演示数据能用生成器和演示脚本重新生成。数据库角色是整个 Postgres 实例共有的，只删库不够，旧角色也要删（运维手册写步骤），否则新的迁移运行器会停下提示。
- 改名之前发出的调用者令牌、浏览器里的登录、导出的审计文件都不再认，不留兼容期：令牌最长 1 小时本来就会过期，重新签；浏览器要重新登录；旧的导出文件要用旧版本的代码去校验。
- 演示的 Casdoor 要按新模板重建一次；你本机 AI 客户端里要是按 `biz-mcp-a` 这类编号配过 OAuth，要按新编号重配。
- 登录和浏览器的两组测试（`test:oauth`、`test:browser`）CI 不跑，改名后要在本机起 Casdoor 和浏览器跑一遍，跑之前先问你。
- 已冻结的 00 里写的「实现位置」还是旧名，`spec-check` 在这份的 PR 里会报几条「找不到」的警告，不拦；读的时候按「接口」第 1 节的对照表换名。
- feishu-approval 的 log.md 里登记过几条突变，原文带 `biz` 旧名，改名后对不上。突变只在它所属的 spec 是 PR 的主角时重放；实现 PR 不碰那份 log，它就不会重放。真要撤销，另开一个只改文档的 PR。
- 这份要在部署上线之前合进 `main`；部署那几份里写到 `biz` 模式、`biz-web-*` 的地方，要按对照表跟着改（mcp-consent 新加的表会建在 `mortise` 模式下）。
要你定的：5 张卡都定了，全按推荐（2026-12-12）；D1、D3 选错难退。agent 自定原有 6 项你没推翻；挑刺评审后改了 1 项、新增 3 项，列在 decisions.md，请一并看。
怎么算做完：
1. 全新的库里只有新模式、新角色，没有 `biz`（验收 1）
2. 每个角色的权限、每条行级策略和改名前一模一样，只是换了名（验收 2、3）
3. 令牌、Cookie、导出文件只认新名，旧名按出错处理（验收 4、5、6）
4. 改名前导出的审计文件，只换第一行的格式名就能用新代码校验通过（验收 7）
5. 新的迁移运行器碰到改名前的库或旧角色会停下来、叫你清掉重建（验收 8）
6. 演示一键闭环用新名字跑通（验收 9）
7. 仓库里除了白名单搜不到 `biz`（验收 10）

## 外部依据
见 evidence.md：E1 到 E5 是本仓库代码里的事实，E6 是 PostgreSQL 文档里关于角色和改名的事实。

## 接口

### 1. 新旧名字对照表
部署那几份 spec 和以后读旧文档的人，都按这张表换名。新名字的取法见 D1，`mortise_importer` 那一行看 D4。

| 东西 | 旧名 | 新名 |
|---|---|---|
| 数据库模式 | `biz` | `mortise` |
| 表（9 张，表名不变：`approvals`、`idempotency_records`、`outbox`、`outbox_attempts`、`audit_records`、`audit_heads`、`audit_anchors`、`web_sessions`，加运行时建的 `schema_migrations`） | `biz.<表名>` | `mortise.<表名>` |
| 数据库角色 | `biz_owner`、`biz_app`、`biz_worker`、`biz_importer` | `mortise_owner`、`mortise_app`、`mortise_worker`、`mortise_importer` |
| 调用者令牌头 `typ` | `biz-actor+jwt` | `mortise-actor+jwt` |
| 网页 Cookie | `__Host-biz-session`、`__Host-biz-login`、`__Host-biz-oidc` | `__Host-mortise-session`、`__Host-mortise-login`、`__Host-mortise-oidc` |
| 审计导出格式 | `biz-audit/1` | `mortise-audit/1` |
| 演示库名 | `biz_demo` | `mortise_demo` |
| 演示 compose 项目名 | `biz02a` + 8 位十六进制 | `mortisedemo` + 8 位十六进制 |
| 演示运行目录前缀（`setup.mjs`、`verify.mjs`、`compose-command.mjs` 三处一致） | `biz-02a-demo-` | `mortise-demo-` |
| 演示令牌受众 `aud` | `biz-demo` | `mortise-demo` |
| 演示 Casdoor 应用 | `biz-web-a`、`biz-web-b`、`biz-mcp-a`、`biz-mcp-b` | `mortise-web-a`、`mortise-web-b`、`mortise-mcp-a`、`mortise-mcp-b` |
| 演示 OAuth 范围 | `biz.mcp` | `mortise.mcp` |
| 测试证书名 | `biz-test-root`、`biz-test-tsa` | `mortise-test-root`、`mortise-test-tsa` |
| 浏览器测试的令牌受众 | `biz` | `mortise` |
| 其余临时目录前缀、测试里拼的临时名 | `biz-audit-verify-`、`biz-browser-`、`biz_missing_` 等 | 把 `biz` 换成 `mortise`，其余不变 |

实现位置：`packages/core/migrations/0001_init.sql` → `mortise.approvals`
实现位置：`packages/core/sql/bootstrap-roles.sql` → `mortise_owner`
实现位置：`packages/core/src/legacy-names.ts` → `LEGACY_SCHEMA`
实现位置：`packages/server/src/token.ts` → `mortise-actor+jwt`
实现位置：`packages/server/src/web-security.ts` → `WEB_SESSION_COOKIE`
实现位置：`packages/core/src/audit-export.ts` → `mortise-audit/1`

### 2. 不改的
- 飞书审批定义里的 `biz_name`、`biz_type` 和多语言键 `@i18n@biz`（`packages/connectors/src/feishu-approval.ts` → 建审批定义的请求体）：前两个是飞书接口的字段名；第三个改了要在飞书里重建审批定义。
- 来源说明里的 `biz-agent-kit`。
- 已冻结的 spec 正文、各份 log.md、evidence.md、`research/` 下的材料：只追加或不动。
- 生成的 `docs/README.md`：收尾时用 `python3 .sdd/spec-check.py --index` 重新生成，里面摘自冻结 spec 的旧名留着。
- 迁移锁号 `MIGRATION_LOCK`、表名、列名、策略名、审计事件的内容。

### 3. 旧名只写在一处，守卫怎么判
改名前的名字只写在 `packages/core/src/legacy-names.ts` 一个文件里，导出五个常量：`LEGACY_SCHEMA`（模式名）、`LEGACY_ROLES`（四个角色名的数组）、`LEGACY_ACTOR_TYP`（令牌头）、`LEGACY_COOKIES`（三个 Cookie 名的数组）、`LEGACY_AUDIT_FORMAT`（导出格式名）。迁移运行器的旧库检查、测试辅助的清理、点名本 spec 验收的测试都从这里取，别处不直接写旧名。现有测试里的旧名一律换成新名（比如 `tests/server/oauth-token.test.ts` 里「typ 是调用者令牌的」那条用 `mortise-actor+jwt`）。

守卫（规矩和验收 10 用）对每个 git 跟踪、git 认作文本的文件这样判：路径在「整份放过」里就跳过；其余文件先把它允许的字面量（区分大小写、逐字匹配）换成一个空格，再不分大小写搜 `biz`，搜到就算一条违规（路径加行号）。判断写成纯函数：输入是一组「路径 + 内容」，输出是违规清单；读 git 文件列表的那一层另写。
- 整份放过：`NOTICE`、`README.md`、`README.zh-CN.md`、`pnpm-lock.yaml`（完整性哈希里会碰巧出现这三个字母）、`.sdd/**`、`packages/core/src/legacy-names.ts`、`tests/fixtures/drop-biz-prefix/**`（改名前的原样快照）、`docs/architecture/00-baseline/**`、生成的 `docs/README.md`、本 spec 的整个目录；`docs/features/**` 下除 spec.md 以外的所有文件，以及页头 `Status:` 行是 implemented 或以 superseded 开头的 spec.md（没有这一行、draft、ready 的都不放过）。
- 所有文件都允许的字面量：`biz-agent-kit`、`drop-biz-prefix`（本 spec 的名字，点名验收的测试、总参考和别的 spec 都要写它）。
- 只在 `packages/connectors/src/feishu-approval.ts` 和路径匹配 `tests/**/feishu-approval*` 的测试文件里允许：`biz_name`、`biz_type`、`@i18n@biz`。
- `docs/architecture/master-reference.md` 不整份放过：收尾 PR 里改掉「以后再说」里写旧名的条目。

### 4. 怎么改
- 0001 到 0003 三份迁移、建角色脚本、演示的 `install.sql` 原地改名。迁移运行器的校验和随之变化，旧库不能接着用。
- `packages/core/src/migrate.ts` → `migrate`：连上库以后、查当前角色之前，先查旧库：当前库里有 `biz` 模式，或者实例里有对照表左列的任一个角色，就抛 `MigrationError`，文字以 `Pre-rename database or roles found` 开头、提示按运维手册清掉旧模式和旧角色再重建，什么都不建；命令行照现在的做法原样打印、退出码非 0。之后只认 `mortise_owner`（别的角色照现在报 `Migrations require current_user mortise_owner`），只读写 `mortise.schema_migrations`。
- `packages/server/src/database-role.ts` → `assertDatabaseRole`：期望的角色、模式和策略里的角色名换成新名，查的内容不变。
- `packages/server/src/token.ts`：校验和签发都只用 `mortise-actor+jwt`。
- `packages/server/src/web-security.ts`：三个 Cookie 常量换名，`__Host-` 前缀和属性不变。
- `packages/core/src/audit-export.ts`：导出头和校验都只用 `mortise-audit/1`。
- `packages/core/test/postgres.ts` → `installForTest`：开头除了清 `mortise` 模式和新角色，也清残留的 `biz` 模式和旧角色（名字从 `legacy-names.ts` 取），免得共用的测试库里旧代码留下的东西让整组真库测试停下。
- 演示目录（`packages/server/demo/`）、`compose.demo.yaml`、`.env.example`、测试里的名字照对照表改。
- 现行文档：`docs/architecture/overview.md`、`docs/ops/runbook.md` 同一个 PR 里改；运维手册写升级、回退的步骤，旧名照本 spec「迁移和回退」写法引用，不在手册里直接写旧名。

### 5. 迁移和回退
- 不是只扩不改：所有名字一次换掉。新代码读不了旧库，旧代码也读不了新库。
- 角色是整个实例共有的（E6），只删库会留下旧角色。升级最省事是删掉整个 Postgres 卷重建；不删卷的话，以超级用户在每个用过旧角色的库里 `DROP OWNED BY biz_owner, biz_app, biz_worker, biz_importer`，删掉旧库，再 `DROP ROLE` 这四个角色。然后用新代码跑建角色脚本和 `db:migrate`；演示环境重跑演示的 setup；Casdoor 按新模板重建。
- 回退：回退代码，按同样的办法清掉 `mortise` 模式和 `mortise_*` 角色，再按旧代码重建。回不去的点：库删了，里面的审批单和审计记录就没了；演示数据能重新生成，审计记录不能。
- 上线不算这份的完成条件：这份合进 `main` 后，部署那几份才上线。

## 对 00 的增补
00「接口」一节里写到的模式名、表的前缀、四个角色名（第 3、4、5 节）、调用者令牌头（第 8 节）、环境变量说明里的角色名（第 11 节）、三个 Cookie 名（第 12 节）、导出格式名（第 13 节），一律按本 spec「接口」第 1 节的对照表读成新名。名字以外的约定都不变。

## 一直要成立的规矩
- 全新的 Postgres 实例跑完建角色脚本和迁移以后，没有名叫 `biz` 的模式，实例里也没有 `biz_` 开头的角色。
- 验收 2 列的每一项权限和策略，都等于改名前在旧代码上拍的原样快照、照对照表换名后的样子。
- 服务只用 `mortise_app` 连库能起来，后台进程只用 `mortise_worker`，迁移只用 `mortise_owner`。
- 迁移运行器碰到当前库有 `biz` 模式、或实例里有旧角色，在查当前角色之前就停下，不建任何东西。
- 调用者令牌的 `typ` 只认 `mortise-actor+jwt`，别的值（含 `biz-actor+jwt`）一律按令牌无效拒绝，错误和别的错 `typ` 一样。
- 三个 Cookie 都带 `__Host-` 前缀，属性串和改名前一样（`Path=/; Secure; HttpOnly; SameSite=Lax`，没有 `Domain`）；只认新名。
- 审计导出头写 `mortise-audit/1`；校验只认这一个格式名，别的值和缺这个键都按格式错误拒。
- 改名前导出的审计文件，只把第一行的格式名换成新名，新代码校验通过。
- 旧名只出现在第 3 节守卫允许的地方。

## 防谁和怎么定级
- 保护什么：角色之间的权限分隔和租户隔离（怕被改宽）；调用者令牌的校验（怕被放宽）；审计记录能离线校验（怕用不了）。
- 边界：这份不加新入口、不收新的外部输入。风险来自改名本身改漏、改错；过边界时的检查照旧由 Postgres 的授权和行级策略、`token.ts` 的令牌校验、`audit-export.ts` 的校验来做。
- 防谁：防的是实现时改错（人或 agent 把一条策略挂到错的角色上、漏改一处授权、关掉一张表的行级安全、把令牌校验改成多认一种头）。外部的人能做到的事和改名前一样，前提照 00 的「防谁和怎么定级」。
- 不防什么：改名前发出的令牌、浏览器登录、导出文件不再认，这是有意的（D2），演示环境里重新签、重新登录、换头校验兜底。已删的旧库数据回不来（D3），只有演示数据。
- 资源预算：不加接收外部输入的入口，不适用。
- 定级表：
  - blocker：任一角色的权限、行级策略、表的行级安全开关、角色属性比改名前宽（比如 `mortise_app` 能跨租户读、跨租户读的策略挂到了 `mortise_app` 上）；令牌校验比改名前宽（旧头或任意头能过）；Cookie 丢了 `__Host-` 前缀或安全属性；快照不是改名前原样拍的。
  - major：权限比改名前窄，导致功能坏；迁移在全新的库上失败；旧库检查漏判；导出或校验跑不通；演示闭环跑不通；守卫漏拦。
  - 建议：文档、注释漏改（守卫管不到的地方）。

## 验收标准
1. 用真库测试辅助（`packages/core/test/postgres.ts`）在本机一次性 Postgres 上跑建角色脚本和 `db:migrate`：有 `mortise` 模式和 9 张表，有 `mortise_owner`、`mortise_app`、`mortise_worker`、`mortise_importer`；查不到 `biz` 模式，实例里也查不到 `biz_` 开头的角色（按字面前缀查，`rolname LIKE 'biz\_%'`）。
2. 权限快照：在同一个测试库上跑完建角色脚本、迁移和演示 `install.sql`，用 `pg_catalog`（不用按当前角色过滤的 `information_schema`）读出下面各项，排序后当集合，和 `tests/fixtures/drop-biz-prefix/` 里改名前的原样快照（JSON）逐条相同，不多不少；比较前只把快照里的名字照对照表换掉（模式名、角色名、表达式里的 `biz.` 前缀），别的字一个不动。各项是：表和列的授权（含给 PUBLIC 的）；模式的授权；每张表的属主、行级安全开没开、是否强制；每条行级策略的名字、命令、适用角色、`USING`、`WITH CHECK`；四个角色的 `LOGIN`、`SUPERUSER`、`CREATEDB`、`CREATEROLE`、`REPLICATION`、`BYPASSRLS`；这个库上 PUBLIC 有没有 `TEMP`。`schema_migrations` 的授权和属主也算。原样快照在改名之前用旧代码拍，名字不换，单独一笔提交（怎么核对它真是改名前拍的，见 plan 步骤 4）。
3. 照现有 `database-role` 测试的判法（直接调 `assertDatabaseRole`）：服务要的角色只有 `mortise_app` 通过，后台进程只有 `mortise_worker` 通过；另外三个新角色和旧角色一律报角色不对。
4. 照现有调用者令牌测试的签法：`typ` 是 `mortise-actor+jwt` 的令牌通过；其余内容不变，`typ` 换成 `biz-actor+jwt`、`MORTISE-ACTOR+JWT`、`x` 或者不带 `typ`，都被拒，HTTP 状态和错误码彼此相同。
5. 照现有网页路由测试的做法（令牌登录、假的公司账号登录提供方，不用真 Casdoor）：登录页、登录、公司账号登录开始、登出几个响应里设的 Cookie 名是 `__Host-mortise-session`、`__Host-mortise-login`、`__Host-mortise-oidc`，每条名值之后逐字是 `Max-Age=<秒数>; Path=/; Secure; HttpOnly; SameSite=Lax`（和改名前一样，没有 `Domain`）；请求 `/approvals` 时只带三个旧名的 Cookie（值是合法的），按没登录处理，303 跳到 `/login?returnTo=…`。
6. 照现有导出测试的做法：`audit-export` 导出的第一行 `format` 是 `mortise-audit/1`，`audit-verify` 校验通过；只把这个值换成 `biz-audit/1`、`mortise-audit/2`、或去掉这个键，其余字节不动，三种都校验失败，失败的种类和别的格式错误一样。
7. 一份改名前用旧代码导出的审计文件（原样提交在 `tests/fixtures/drop-biz-prefix/`，带记录和时间戳回执，连同当时的审计公钥和时间戳根证书；证书里的旧名不换）：用这份公钥和根证书，只把第一行的格式名换成 `mortise-audit/1`，新代码的 `audit-verify` 校验通过；不换头的原样文件校验失败。
8. 测试以本机测试管理员建场景，新的 `db:migrate` 碰到下面三种情形，报错文字都以 `Pre-rename database or roles found` 开头（不是角色不对的那句），退出码非 0；前后比对这个库 `pg_class` 里的对象清单，迁移运行器没建任何东西：（a）当前库里有 `biz` 模式，用 `mortise_owner` 连；（b）库里没有 `biz` 模式，实例里只剩一个能登录的旧角色 `biz_app`，用 `mortise_owner` 连；（c）库里没有 `biz` 模式，实例里只剩能登录的 `biz_owner`，用它连。另外没有旧库时用 `mortise_app` 连，报的是角色不对。
9. 演示的一键闭环（`packages/server/demo/` 的 setup 建环境，verify 跑起服务、签令牌、读、写、批准、导出、校验）在全新的演示环境里跑通，verify 退出码 0；签出的令牌 `aud` 是 `mortise-demo`，库名是 `mortise_demo`；Casdoor 演示（`test:oauth`）拿到的令牌范围是 `mortise.mcp`、客户端是 `mortise-*` 应用。要起 Docker 和演示的 Casdoor。（live）
10. 仓库守卫：按「接口」第 3 节的判法，当前仓库没有违规；纯函数用合成输入测：白名单外的文件里加一个 `biz_app` 报违规；同一行里既有允许的 `biz_type` 又有 `biz_app` 报违规；`feishu-approval.ts` 以外的文件里出现 `biz_type` 报违规；`Status: ready` 的 spec.md 里有 `biz` 报违规；`BIZ` 大写也报违规。

## 开放问题
（无）

## 修订记录
2026-12-12 · 「接口」第 3 节 · 守卫放过字面量 `drop-biz-prefix`：本 spec 的名字带旧前缀，按原文判有 14 个文件违规（heavy 评审 major，交 owner）；这是放宽，owner 点名批：主会话提议「drop-biz-prefix 放过 drop-biz-prefix 这个词；pg 突变先试 pglite，不行再加 CI 数据库」，问「照推荐定吗？」，owner 答「照推荐定」（2026-12-12，主会话对话） · 实现分支 claude/impl-drop-biz-prefix
