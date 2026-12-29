由 spec-check --index 生成，勿手改

# 入口页

## 规格一览

- [00](architecture/00-baseline/spec.md) · implemented · 记下这个项目现在的样子，和已经被别处依赖的格式；不提新设计 · 需要你：无。
- [approval-decision-channel](features/approval-decision-channel/spec.md) · implemented · 让 AI 手里的凭证批不了审批单。现在技能用的那套凭证（平台凭证加调用者本人的令牌），在调用者本人是审批人时，既能直接调审批决定接口，也能拿去登录审批页再点批… · 需要你：没有。
- [ci-replay](features/ci-replay/spec.md) · ready · 让旧代码验证、突变重放和项目测试同时开始。突变是故意改坏一处代码，验证测试能否抓住它。 · 需要你：走查验收 6，决定是否接受并行重放的实际结果。
- [connector-settings](features/connector-settings/spec.md) · implemented · 系统配置文件里每个系统现在只能写「用哪种连接器」和「权限表」。飞书连接器还要知道接哪个多维表格、哪几张表，没地方写。这次给每个系统加一项「设置」，文件加载时原… · 需要你：无。
- [deploy-tunnel](features/deploy-tunnel/spec.md) · ready · 让 Mortise 在你的 Mac 上用 docker compose 常驻，经 Cloudflare 固定隧道用两个固定子域名对外：服务域名给技能包、审批网… · 需要你：定 D10（飞书密钥能不能放本机文件，接飞书之前定）；上线前定 D8（飞书回调要不要只收飞书的地址）；告诉主会话 P1…
- [drop-biz-prefix](features/drop-biz-prefix/spec.md) · implemented · Mortise 的底座是从作者早期的项目 biz-agent-kit 演进来的，很多对外的名字还带着 `biz`：数据库模式和表、数据库角色、调用者令牌头、三… · 需要你：没有。
- [factory-demo-data](features/factory-demo-data/spec.md) · implemented · 给阶段 1 的两个技能（晨报；故障诊断并起草保养工单）造一份演示数据。数据按半导体封测厂（封装测试厂）的样子生成，不是真实数据，也不涉及前道晶圆厂。生成器按固… · 需要你：无。第 2 轮评审留的 4 条建议都按「不修」处置，记在 log.md；停机和保养之间还有几处对不上（如写「计划保养」…
- [factory-demo-feishu-load](features/factory-demo-feishu-load/spec.md) · implemented · 写一个能重跑的装载脚本，把 `demo-data/factory/` 的 9 张表装进你新建的飞书多维表格「Mortise 演示封测厂」，让晨报和保养工单两个… · 需要你：想清掉「Table」（5 行空行）和 `zz_probe`（0 行）的话在飞书里手删，留着不碍事。
- [feishu-approval](features/feishu-approval/spec.md) · implemented · AI 发起一笔要审批的写操作时，这张单同时出现在审批人飞书「审批」应用的待办里，审批人还会收到审批机器人的消息卡片；在待办或卡片上按「同意」「拒绝」就批完，M… · 需要你：无。
- [feishu-connector](features/feishu-connector/spec.md) · implemented · 加第一个真连企业系统的连接器，接飞书多维表格。在系统配置文件里写明接哪几张表、每张表有哪些列，Mortise 就为每张表生成一个「查这张表」的工具；标了可写的… · 需要你：Open 里有两条等你定。飞书测试表里的测试行要你手删（evidence.md P3、P5 列了哪几行，加上走查写的记…
- [feishu-login](features/feishu-login/spec.md) · ready · 把公司账号登录改成「用飞书登录」，登录页做成干净的一个主按钮；技能接入（mcp-consent）和审批页都走这个登录。登录用一个只管登录的飞书自建应用。Mor… · 需要你：—
- [fix-rbac-rows](features/fix-rbac-rows/spec.md) · implemented · 权限配置里的 `rows` 是行过滤规则，规定一个角色只能碰哪些行。现在一条规则里多写或写错的键不报错，被悄悄丢掉，剩下的部分照常生效。比如想写「金额小于 1… · 需要你：这份没有要你做的了。评审报的那条碰安全的既有问题（刻意构造的隐藏键能让角色失去行过滤）记在总参考「以后再说」，要不要提…
- [fix-replay-delivery-status](features/fix-replay-delivery-status/spec.md) · implemented · 修一个 bug。一笔写入执行完以后，往企业系统的投递如果当场没成，会留给后台进程接着投。现在用同一个防重值再调一次，看到的投递状态永远停在「排队中」，哪怕后台… · 需要你：无。
- [interactive-demo](features/interactive-demo/spec.md) · implemented · 在本机运行 `pnpm demo:web`，自己当主管，自己发起一张练习单、批准后重试，也可决定两条预置合成维修记录能不能写入，亲眼核对结果。 · 需要你：没有。
- [maintenance-workorder](features/maintenance-workorder/spec.md) · implemented · 做阶段 1 的第二个技能「故障诊断并起草保养工单」。设备停了，用户跟 AI 说哪台、什么症状，AI 经 Mortise 读这台设备和同型号设备的维修历史、停机… · 需要你：没有。
- [mcp-consent](features/mcp-consent/spec.md) · ready · 让任何 MCP 客户端（Claude Code、Codex、Cursor…）只填一个地址就能用员工本人的身份接 Mortise：第一次连时跳浏览器用飞书登录，… · 需要你：—
- [morning-brief](features/morning-brief/spec.md) · ready · 做第一个技能「晨报」，同时定下仓库里放技能包的格式（保养工单那份照着用）。工厂主管说「出一下昨天的晨报」，AI 经 Mortise 按他本人的权限读产线数据，… · 需要你：—
- [page-polish](features/page-polish/spec.md) · implemented · Mortise 自己的页面现在干净、统一，但更像给开发看的。这次让审批人一眼看懂要批什么，让授权页只讲三件事，补上浅色模式，改掉几处说错话的提示。只改显示，不… · 需要你：合并前确认一句：page-polish 维持 implemented，验收 13 的真手机部分按没有验证接受。不同意就…
- [restore-hooks-ci](features/restore-hooks-ci/spec.md) · implemented · 把搬迁时拿掉的两道自动检查补回来。一道在提交时跑（钩子）：格式、lint、类型检查、spec-check、提交信息格式，几秒钟。一道在 GitHub 上跑（C… · 需要你：本地临时分支 `tmp-ci-red-check` 删不删由你定。
- [skill-output-alignment](features/skill-output-alignment/spec.md) · ready · 把晨报和保养工单两个技能的产出改成上游 Claude for Manufacturing 的样子。晨报不再让模型手写一份 Markdown，改成由技能自带的脚… · 需要你：—
- [systems-config](features/systems-config/spec.md) · implemented · 现在服务接哪些系统、每个系统的权限怎么配，是写死在 `packages/server/src/systems.ts` 里的，只有一个演示系统，想接新系统或改一… · 需要你：无。一件没验证的事你知道一下：走查的第一个场景（起真的服务和数据库，文件里写的系统被接上）agent 没走通，本机 D…
- [write-entry](features/write-entry/spec.md) · implemented · 补上技能经 MCP 做写操作时缺的三处。不加通用的「提交写入」工具，每张表各自的写工具照旧。 · 需要你：无。
- [write-row-check](features/write-row-check/spec.md) · implemented · 权限配置里的行规则（`rows`）规定一个角色只能碰哪些行。写操作现在有两处没守好，这次补上。第一处：连接器没提供「写之前的那一行」（前像）时，核心拿写完返回… · 需要你：无。

## 被改过的节

- 00 §接口 ← fix-rbac-rows ← write-entry ← approval-decision-channel ← fix-replay-delivery-status ← write-row-check ← drop-biz-prefix
  实现位置：packages/core/src/index.ts → 整个文件
  实现位置：packages/core/src/types.ts → ToolResult`、`Principal`、`ToolSpec`、`ToolCall`、`Tx`、`Connector`、`OutboxDelivery`、`DeliveryOutcome`、`Governance
  实现位置：packages/core/src/governance.ts → createGovernance
  实现位置：packages/core/src/approvals.ts → ApprovalDesk`、`DecideResult
  实现位置：packages/core/src/rbac.ts → loadRbacConfig`、`RbacConfig`、`RoleRule
  实现位置：packages/core/migrations/0001_init.sql → biz.approvals`、`biz.idempotency_records`、`biz.outbox`、`biz.outbox_attempts`、`biz.audit_records`、`biz.audit_heads`、`biz.audit_anchors
  实现位置：packages/core/migrations/0002_web_sessions.sql → biz.web_sessions
  实现位置：packages/core/src/migrate.ts → migrate`（运行时建 `biz.schema_migrations`）
  实现位置：packages/core/sql/bootstrap-roles.sql → biz_owner`、`biz_app`、`biz_worker`、`biz_importer
  实现位置：packages/core/src/migrate.ts → migrate`、`MIGRATION_LOCK
  实现位置：packages/server/src/http.ts → createHttpApp
  实现位置：packages/server/src/openapi.ts → buildOpenApi
  实现位置：packages/server/src/tool-results.ts → safeToolResult
  实现位置：packages/server/src/http.ts → createHttpApp
  实现位置：packages/server/src/mcp-auth.ts → authenticateMcp
  实现位置：packages/server/src/token.ts → ActorClaims`、`verifyActorIdentity`、`TENANT_CLAIM`、`ROLE_CLAIM`、`ROLES_CLAIM
  实现位置：packages/server/src/token.ts → verifyOAuthAccessToken`、`verifyOAuthIdToken
  实现位置：packages/server/src/config.ts → RequestConfig`、`IntegrationConfig`、`IssuerConfig`、`OAuthResourceConfig`、`OAuthOrganization`、`OAuthRoleMapping`、`parseRequestConfig
  实现位置：packages/server/src/runtime-config.ts → parseServeRuntimeConfig`、`WorkerRuntimeConfig`、`loadAuditSigner
  实现位置：packages/server/src/web-security.ts → setWebCookie
  实现位置：packages/core/src/web-session.ts → createWebSessionStore`、`WebSessionRecord
  实现位置：packages/core/src/audit-chain.ts → appendAudit`、`AuditSigner
  实现位置：packages/core/src/audit-export.ts → exportAudit`、`verifyAuditExport`、`VerifyResult
  实现位置：packages/core/src/canonical-json.ts → canonicalJson
  实现位置：packages/connectors/src/index.ts → 整个文件（只导出 `createRfc3161Authority`）
  实现位置：packages/connectors/src/tsa.ts → createRfc3161Authority
  实现位置：packages/connectors/src/demo.ts → createDemoConnector
- 00 §10. 服务的配置文件 ← feishu-login ← mcp-consent
  实现位置：packages/server/src/config.ts → RequestConfig`、`IntegrationConfig`、`IssuerConfig`、`OAuthResourceConfig`、`OAuthOrganization`、`OAuthRoleMapping`、`parseRequestConfig
- 00 §1. 核心的公开入口 ← mcp-consent
  实现位置：packages/core/src/index.ts → 整个文件
  实现位置：packages/core/src/types.ts → ToolResult`、`Principal`、`ToolSpec`、`ToolCall`、`Tx`、`Connector`、`OutboxDelivery`、`DeliveryOutcome`、`Governance
  实现位置：packages/core/src/governance.ts → createGovernance
  实现位置：packages/core/src/approvals.ts → ApprovalDesk`、`DecideResult
- 00 §6. HTTP 接口 ← mcp-consent
  实现位置：packages/server/src/http.ts → createHttpApp
  实现位置：packages/server/src/openapi.ts → buildOpenApi
  实现位置：packages/server/src/tool-results.ts → safeToolResult
- 00 §9. OAuth 令牌 ← mcp-consent
  实现位置：packages/server/src/token.ts → verifyOAuthAccessToken`、`verifyOAuthIdToken
- 00 §11. 环境变量和后台进程的配置 ← systems-config
  实现位置：packages/server/src/runtime-config.ts → parseServeRuntimeConfig`、`WorkerRuntimeConfig`、`loadAuditSigner
- 00 §14. 命令行 ← systems-config
- 00 §15. 连接器包 ← systems-config
  实现位置：packages/connectors/src/index.ts → 整个文件（只导出 `createRfc3161Authority`）
  实现位置：packages/connectors/src/tsa.ts → createRfc3161Authority
  实现位置：packages/connectors/src/demo.ts → createDemoConnector
- approval-decision-channel §3. 公司账号登录要输过密码 ← feishu-login
  实现位置：packages/server/src/web-oidc.ts → createWebOidc
  实现位置：packages/server/src/token.ts → verifyOAuthIdToken
- feishu-connector §5. 写怎么执行 ← write-row-check
- feishu-connector §一直要成立的规矩 ← write-row-check
- maintenance-workorder §2. 配置样例 ← approval-decision-channel ← page-polish
- maintenance-workorder §5. 提交和审批的做法 ← approval-decision-channel ← skill-output-alignment
- maintenance-workorder §3. 流程和两个脚本 ← skill-output-alignment
- maintenance-workorder §4. 回复的格式 ← skill-output-alignment
- maintenance-workorder §一直要成立的规矩 ← skill-output-alignment
- maintenance-workorder §验收标准 ← skill-output-alignment
- mcp-consent §3. 授权和确认页 ← page-polish
- morning-brief §2. 取数脚本 ← mcp-consent
- morning-brief §3. `.mcp.json` ← mcp-consent
- morning-brief §1. 技能包格式 ← skill-output-alignment
- morning-brief §4. 晨报技能 ← skill-output-alignment
- morning-brief §验收标准 ← skill-output-alignment
- restore-hooks-ci §接口 ← deploy-tunnel ← ci-replay
- restore-hooks-ci §验收标准 ← deploy-tunnel ← ci-replay
- systems-config §2. 文件格式 ← connector-settings ← page-polish
- systems-config §3. 加载函数 ← connector-settings
  实现位置：packages/server/src/systems.ts → loadSystemsConfig`、`createRuntimeSystems`、`builtinConnectorTypes
- systems-config §4. 检查的先后和报错 ← connector-settings ← page-polish
