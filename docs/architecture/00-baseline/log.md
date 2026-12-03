# 00-baseline · log

只往后追加，不改旧条目，也不删行。实施、验收、评审的记录，以及放宽测试的理由，都写在这里。

## 实施 · 2026-12-04

第 1 步：盘点。派了三个只读子 agent 分别读 `packages/core`、`packages/server` 加 `packages/connectors`、数据库与审计格式，主 agent 抽查了其中十条（Dockerfile 的 COPY、connectors 的入口、`biz.schema_migrations`、几个带 `biz` 的名字、serve 对 `WORKER_DATABASE_URL` 的处理、审计失败的报错、锚定的默认值、旧「00 验收」用例名、`.env.example` 的变量），都对得上。没改代码。

### 被别处依赖的格式

1. 核心的公开入口。`packages/core/src/index.ts` 导出：`types.ts` 的九个类型（`ToolResult`、`Principal`、`ToolSpec`、`ToolCall`、`Tx`、`Connector`、`OutboxDelivery`、`DeliveryOutcome`、`Governance`）；`createGovernance`、`GovernanceOptions`、`loadRbacConfig`、`IdempotencyConflictError`、`RbacConfig`、`RoleRule`、`SystemBinding`、`AuditSigner`、`ApprovalDesk`、`ApprovalView`、`DecideResult`、`createFailedDeliveryReader`、`FailedDeliveryReader`、`FailedDeliveryView`、`createWebSessionStore`、`WebSessionRecord`、`WebSessionStore`、`exportAudit`、`verifyAuditExport`、`VerifyResult`、`createOutboxWorker`、`RetryPolicy`、`createAnchorer`、`TimestampAuthority`。
   - `ToolResult` 有五种：ok、refusal、pending、replayed、error。refusal 的原因只有 `unknown_role`、`tool_not_allowed`、`row_denied`、`approval_denied`。
   - 公开函数的参数类型里有两个没从入口导出：`VerifyOptions`（`packages/core/src/audit-export.ts`）、`InFlightLimits`（`packages/core/src/in-flight.ts`）。
2. 权限配置。`packages/core/src/rbac.ts` → `loadRbacConfig`：`{ roles: Record<角色名, RoleRule> }`，`RoleRule` 有 `tools`、`rows`、`mask`、`approval`、`approver`。
3. 数据库。`packages/core/migrations/0001_init.sql` 建七张表（`biz.approvals`、`biz.idempotency_records`、`biz.outbox`、`biz.outbox_attempts`、`biz.audit_records`、`biz.audit_heads`、`biz.audit_anchors`），`0002_web_sessions.sql` 建 `biz.web_sessions`；`packages/core/src/migrate.ts` → `migrate` 运行时再建第九张 `biz.schema_migrations`。八张业务表都强制行级安全，按会话变量 `app.tenant_id` 过滤。没有函数和触发器；审计记录不可改靠的是授权（运行角色对 `biz.audit_records` 只有 SELECT、INSERT）。
4. 数据库角色。`packages/core/sql/bootstrap-roles.sql` 建 `biz_owner`、`biz_app`、`biz_worker`、`biz_importer`。`biz_importer` 只有模式的 USAGE，没有任何表权限；除了这个文件，只有测试辅助 `packages/core/test/postgres.ts` 和 `tests/core/install.pg.test.ts` 提到它。
5. 迁移规则。`packages/core/src/migrate.ts` → `migrate`：必须以 `biz_owner` 连接；文件名 `四位数字_名字.sql`；已执行的文件被删或内容变了（SHA-256 对不上）就拒绝；每个文件一个事务；会话级咨询锁 `MIGRATION_LOCK`；没有回退迁移。
6. HTTP 接口。`packages/server/src/http.ts` → `createHttpApp`：
   - `POST /api/v1/tools/{tool}`：平台 Bearer 加 `X-Actor-Token`（或集成配置的服务账号）。ok、refusal、pending、replayed 都是 200，error 是 500，幂等冲突 409。写工具可带 `Idempotency-Key`（1 到 128 个可见 ASCII 字符，不含逗号）。
   - `GET /api/v1/approvals/{id}`、`POST /api/v1/approvals/{id}/decision`。
   - `GET /api/openapi-3.1.json`、`/api/openapi-3.0.json`：只要平台 Bearer，按集成生成，只含工具调用。
   - `GET /health/live`、`/health/ready`：不要身份，但 Host 要在白名单里。ready 只查服务已启动、没在停、数据库连接身份是 `biz_app`。
   - `/.well-known/oauth-protected-resource` 和 `/.well-known/oauth-protected-resource/mcp`：配了 OAuth 才有。
   - 错误体统一是 `{"code","message":"Request failed","traceId"}`。
7. MCP 端点 `/mcp`。无状态的 Streamable HTTP，只收 POST。`packages/server/src/mcp-auth.ts` → `authenticateMcp`：配了 OAuth 时，三段式 Bearer 只走 OAuth 访问令牌验证，其余走平台凭证。MCP 上没有 `Idempotency-Key`，写调用一律用核心派生的键。
8. 调用者令牌。`packages/server/src/token.ts` → `verifyActorIdentity`、`ActorClaims`：JWT，头里 `typ` 必须是 `biz-actor+jwt`，算法 ES256 或 RS256，公钥来自启动时读入的本地 JWKS 文件；声明含 `urn:mortise:tenant`、`urn:mortise:role`、可选的 `urn:mortise:roles`；有效期最长 3600 秒。
9. OAuth 令牌。`packages/server/src/token.ts` → `verifyOAuthAccessToken`、`verifyOAuthIdToken`：Casdoor 签发，本地公钥验签，不联网；按配置把 Casdoor 的组织映射成租户、角色映射成本系统的角色。
10. 服务的配置文件。`packages/server/src/config.ts` → `RequestConfig`、`parseRequestConfig`：严格 JSON，不认识的键拒绝。字段：`integrations`、`issuers`、`allowedHosts`、`allowedOrigins`、`approvalBaseUrl`、可选的 `web`、`oauth`。
11. 环境变量和后台进程的配置。`packages/server/src/runtime-config.ts` → `parseServeRuntimeConfig`、`WorkerRuntimeConfig`。服务读 `SERVER_CONFIG_FILE`、`DATABASE_URL`、`SERVER_HOST`、`SERVER_PORT`、`SERVER_DEMO_ENABLED`、`OTLP_ENDPOINT`、`AUDIT_SIGNING_KEY_FILE`、`AUDIT_SIGNING_KEY_ID`；环境里只要设了 `WORKER_DATABASE_URL`，服务就拒绝启动。后台进程读 `WORKER_CONFIG_FILE`、`WORKER_DATABASE_URL`、`WORKER_HEALTH_FILE` 和两个签名密钥变量。这些名字和 `.env.example` 一致。
12. 网页的 Cookie。`packages/server/src/web-security.ts`：`__Host-biz-session`、`__Host-biz-login`、`__Host-biz-oidc`。会话 Cookie 只是定位用的，内容是 `v1.<租户>.<随机 sid>`；服务端存 sid 的哈希，最长 15 分钟，不续期。
13. 审计记录和导出文件。`packages/core/src/audit-chain.ts` → `appendAudit`：每个租户一条链，哈希是规范化 JSON 的 SHA-256，Ed25519 对哈希签名。`packages/core/src/audit-export.ts` → `exportAudit`：JSONL，第一行是头 `{"format":"biz-audit/1","tenantId","keyIds"}`，然后是 `type: "record"` 的行，最后是 `type: "anchor"` 的行；文件里不带公钥。
14. 命令行。`packages/server/src/cli/`：`serve`、`worker run|health`、`audit-export`、`generate-credential`、`keygen`、`mint-token`。`packages/core/src/cli/`：`db:migrate`（读 `MIGRATION_DATABASE_URL`）、`audit:verify`（读 `OPENSSL_BIN`，要求 OpenSSL 3 以上）。
15. 连接器包。`packages/connectors/src/index.ts` 只导出 `createRfc3161Authority`。演示连接器 `packages/connectors/src/demo.ts` → `createDemoConnector` 没从入口导出，`packages/server/src/systems.ts` 按相对路径引它；它声明 `demo_read`、`demo_write` 两个工具，只在 `SERVER_DEMO_ENABLED=true` 时注册。演示关着时，服务里一个工具都没有。

### overview「数据流」逐条核对的结果

读调用、写调用的顺序、待批和驳回、获准后单事务执行、提交后当场投递、后台重试、审计链、导出与校验，都对得上代码。和原文有出入、已在 overview 里改掉的四处：

- 「依赖方向只能是 server → connectors → core」不准：`config/workspace-layers.json` 也允许 server 直接依赖 core。
- 「由 `pnpm lint:deps` 检查」是真的，但没有钩子也没有 CI，只有有人跑 `pnpm lint` 时才查；也没有测试守着这条分层规则（core 不许引网络和框架那条有测试）。
- 「离线校验（OpenSSL）」说得太窄：哈希链和签名是 Node 自己验的，OpenSSL 只用来验时间戳回执。
- 锚定和重试的定时循环在 `packages/server/src/worker.ts`，核心的 `createAnchorer`、`createOutboxWorker` 只提供跑一轮的 `runOnce`。

### 盘点时发现、这份不处理的问题

- `Dockerfile` 里 `COPY LICENSE NOTICE ./` 和 `COPY adapters ./adapters` 指向的三样东西仓库里都没有，镜像应该构建不出来（没实际跑 `docker build`，是从文件不存在推断的）。演示 compose 依赖这个镜像。
- 对外的名字里还留着原仓库的 `biz` 前缀：令牌头 `biz-actor+jwt`、三个 Cookie 名、导出格式 `biz-audit/1`、数据库模式 `biz` 和四个角色名。它们已经是格式的一部分，改了就是破坏性变更。
- `.dependency-cruiser.cjs` 里有几条规则指向本仓库没有的目录（`adapters/`、`clients/`、`packages/domain-*`、`packages/eval`），现在是空转。
- 核心的公开函数用到的 `VerifyOptions`、`InFlightLimits` 没从入口导出。
- 写调用撞了幂等键时，核心是抛 `IdempotencyConflictError`，不是返回一种 `ToolResult`；HTTP 上是 409，MCP 上只是一条普通的错误结果，分不出来。
- 搬来的测试里「00 验收 4」不只指核心契约：`tests/repo/test-discovery.test.ts` 里还有两条用例管 vitest 的类型检查和测试配置。spec 的验收 4 现在的写法没覆盖到，第 3 步要对齐。

## 实施 · 2026-12-04 · 第 2 步

把上一条的 15 项格式写进 spec 的「接口」：每项带出处，类型对着 `packages/core/src/types.ts`、`packages/core/src/approvals.ts`、`packages/server/src/token.ts`、`packages/server/src/config.ts`、`packages/server/src/runtime-config.ts` 逐字核过再抄。「一直要成立的规矩」从 5 条改成 7 条：依赖方向那条改准，补了「core 不引网络和框架」「Cookie 不能给 /api 和 /mcp 当身份」「读调用审计失败不返回数据」。没改代码。

前四条规矩对应的现有用例（子 agent 列的，第 3 步再逐条确认）：
- 按本人权限判定：`tests/core/governance.test.ts`「01 验收 17: 整条调用拒绝越权和未知角色，前像不存在与非本人逐字节相同」；`tests/core/guard.test.ts`「01 验收 17: 行级过滤只保留本人且空匹配仍返回空数组」
- 没批不执行：`tests/core/governance.approval.test.ts`「01 验收 4: 整条调用驳回后返回 approval_denied，execute 没被调用且幂等表无行」
- 只执行一次：`tests/core/governance.pg.test.ts`「01 验收 5: 同一幂等键并发两次只执行一次，24 小时后当新请求」；`tests/core/governance.test.ts`「01 验收 6: 同键换参数或换工具报冲突，别的调用者互不影响」
- 签名审计链、离线校验：`tests/core/audit-export.test.ts`「01 验收 14: 只认外部公钥，改删调换、换钥重签、删锚定都被指出第一处」；`tests/core/audit-chain.pg.test.ts`「01 验收 13: 新租户上两个实例并发写 200 条，链不分叉不缺号」
