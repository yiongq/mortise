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

## 实施 · 2026-12-04 · 第 3 步

给 5 条验收和 7 条规矩找现有的用例，对照表在下一条。没改代码，也没改任何用例名。

- 验收 2、4：由 11 条以「00 验收 2」「00 验收 4」开头的用例直接点名，`reports/vitest.json` 里都通过。验收 4 的文字补了一句，把管 vitest 类型检查和测试配置的两条用例也包进来。
- 验收 1、3、5 是（人工）。
- 7 条规矩里，5 条在单元测试报告里有通过的用例；「依赖方向」没有测试，只有 lint；「并发下只执行一次」「读调用审计失败不给数据」只有真库用例，这次没跑。
- 报告是在 Claude 的沙箱里跑的，801 条里 799 条通过、1 条跳过、1 条失败。失败的是 `tests/server/cli.test.ts`「02 验收 11、16: 正式静默pnpm失败出口不回显参数、kid或文件路径」，原因是沙箱里 pnpm 读不到 `~/.npmrc` 多打了一行警告，和这份 spec 的验收无关；沙箱外的结果要第 4 步确认。

## 实施 · 2026-12-04 · 第 3 步 · 对照表

用例名里的「01 验收 N」「03 验收 N」是原仓库的编号，不是本 spec 的验收号。「报告」指 2026-12-04 在沙箱里跑 `pnpm test` 得到的 `reports/vitest.json`（801 条里 799 条通过）；文件名带 `.pg.` 的要真库，不在这份报告里，等验收 3 跑 `pnpm test:pg` 时看。

| 规矩 | 现有用例（路径 + 用例名） | 报告里 |
|---|---|---|
| 按调用者本人的权限判定 | `tests/core/governance.test.ts`「01 验收 17: 整条调用拒绝越权和未知角色，前像不存在与非本人逐字节相同」；`tests/core/guard.test.ts`「01 验收 17: 行级过滤只保留本人且空匹配仍返回空数组」 | 通过 |
| 没有获准的审批单就不执行 | `tests/core/governance.approval.test.ts`「01 验收 4: 整条调用驳回后返回 approval_denied，execute 没被调用且幂等表无行」 | 通过 |
| 同样的写请求只执行一次，换了请求算冲突 | `tests/core/governance.test.ts`「01 验收 5: 推进一秒后重放的firstSeenAt仍是首次执行时间」「01 验收 6: 同键换参数或换工具报冲突，别的调用者互不影响」 | 通过 |
| 同上，并发的情况 | `tests/core/governance.pg.test.ts`「01 验收 5: 同一幂等键并发两次只执行一次，24 小时后当新请求」 | 要真库，没跑 |
| 每次调用都进签名的审计链，导出后能离线校验 | `tests/core/governance.test.ts`「01 验收 25: 报错和审计里搜不到参数原文和异常原文，各类调用都有审计」；`tests/core/audit-export.test.ts`「01 验收 14: 只认外部公钥，改删调换、换钥重签、删锚定都被指出第一处」 | 通过 |
| 读调用审计写失败就不返回数据 | `tests/core/governance.pg.test.ts`「01 验收 7: 读调用写 ALLOW 审计失败不给数据」 | 要真库，没跑 |
| core、connectors、server 的依赖方向 | 没有测试。只有 `pnpm lint:deps`（`.dependency-cruiser.cjs` 的 `layer-allowed-deps`），2026-12-04 跑过，没有违规（人工） | — |
| core 不引 HTTP 框架、模型 SDK 和网络模块 | `tests/repo/core-contract.test.ts`「01 验收 20: core 运行时依赖只有 zod 和 pg，引用 HTTP 客户端 lint 失败」；`tests/repo/core-http.test.ts`「01 验收 20: core 的 HTTP 和底层网络模块引用令真实 lint 失败并逐项报出」 | 通过 |
| Cookie 不能给 `/api` 和 `/mcp` 当身份 | `tests/server/http-tools.test.ts`「03 验收 1: HTTP 身份与权限交集」下的「两入口拒绝跨租户/跨集成/坏签名/过期令牌，Cookie 不能提供身份」 | 通过 |

验收 2 和验收 4 由用例名直接点名本 spec（`tests/repo/test-discovery.test.ts`、`tests/repo/core-contract.test.ts`、`tests/repo/core-contract.test-d.ts`、`tests/repo/core-exports.test.ts` 里以「00 验收 2」「00 验收 4」开头的 11 条），报告里都通过。

## 验收 · 2026-12-04

第 4 步的检查，都在 Claude 的沙箱外、本仓库的 `9a72399` 上跑，owner 当次同意（「可以，跑吧」）。

- `pnpm check`：格式、lint（含 `lint:deps`）、类型检查通过；单元测试 57 个文件，801 条里 800 条通过、1 条跳过、0 失败，类型错误 0。沙箱里失败的那条 `tests/server/cli.test.ts`「02 验收 11、16: 正式静默pnpm失败出口不回显参数、kid或文件路径」在沙箱外通过。
- `pnpm test:pg`：用 `scripts/pg-test-up.sh` 起的本机 PostgreSQL 18.6 容器，23 个文件 110 条全部通过，没有跳过；跑完容器已删。
- 验收 2：`tests/repo/test-discovery.test.ts`「00 验收 2: 复现 Vitest 发现范围收窄，包内测试可发现且隔离目录被排除」通过。
- 验收 3：上面两套都全过。
- 验收 4：以「00 验收 4」开头的 10 条用例（`tests/repo/core-contract.test.ts`、`tests/repo/core-contract.test-d.ts`、`tests/repo/core-exports.test.ts`、`tests/repo/test-discovery.test.ts`）通过。
- 验收 5：对照表里上次标「要真库，没跑」的两条这次通过：`tests/core/governance.pg.test.ts`「01 验收 5: 同一幂等键并发两次只执行一次，24 小时后当新请求」「01 验收 7: 读调用写 ALLOW 审计失败不给数据」。「依赖方向」那条仍然只有 lint，这次 `lint:deps` 通过。
- 验收 1（人工）还没做：要 owner 或评审对着「接口」抽看样例。

## 评审 · 2026-12-04 · 审过 b271f2a
结论：不通过    评审：新派子 agent，Opus，standard 全面视角，按对抗式模板；读了评审包（基线 97558ca），另读被审提交里的代码和测试、log.md 的对照表（只当待核对项）；接口 15 项逐项对过代码；突变在临时 worktree 里跑 test、typecheck、lint、format:check，沙箱里没有 PostgreSQL，test:pg 没跑；仓库没有远程和 PR；未开自动合并：改了门禁文件（.sdd/config.json、.sdd/spec-check.py），且结论不通过
突变：15 个（M1–M14，加 M3+M4 组合），首跑存活 4 个，都在验收 4：M1、M2、M14（公开入口）和 M3+M4（关掉类型测试）；M3 单独打是等价突变；M5 测试全绿、只被 lint 拦住；其余 9 个被测试或类型检查打红。存活的 4 个只动类型或多一个导出，pg 组不做类型检查、不看入口，没跑 test:pg 不影响判定。处理：待作者补测试或改 spec
发现：
- [major] 验收 4「包的公开入口与接口第 1 项一致」只由 `tests/repo/core-exports.test.ts` 查 7 个运行时名字在不在，入口多导出、少导出类型都查不出 · 证据：存活突变 M1（`packages/core/src/index.ts` 末尾加 `export { appendAudit } from "./audit-chain.js";`，把内部的审计追加函数公开）、M2（`export type { ApprovalDesk, ApprovalView, DecideResult }` 去掉 `DecideResult`）、M14（`export type { RbacConfig, RoleRule }` 去掉 `RoleRule`），test、typecheck、lint、format:check 全绿 · 待作者处置
- [major] 验收 4「检查这些类型的类型测试确实在跑」能被 tsconfig.json 一行悄悄关掉：钉死配置的那条用例只钉了 vitest 配置和 test 脚本，没钉 `typecheck.tsconfig` 指向的 `tsconfig.json`；类型契约文件被排除后，报告里仍是 57 个文件、类型用例照样记通过、「Type Errors no errors」 · 证据：存活突变 M3+M4（`tsconfig.json` 的 `exclude` 加 `"tests/repo/**/*.test-d.ts"`，同时给 `packages/core/src/types.ts` 的 `Principal` 加 `displayName?: string`），四个门禁全绿；只打 M4 时「00 验收 4: Principal 保留身份字段和可选系统角色」变红 · 待作者处置
- [major] 验收 5 没满足：规矩「core 不依赖别的包，connectors 只依赖 core，server 可以依赖 core 和 connectors」指不到任何测试（本文件对照表自己写了「没有测试」）；ready 时 spec 写的「核对不上的挪进开放问题」在 9a72399 里删了，这处删改没记进修订记录，这条仍留在规矩里 · 证据：突变 M5（`packages/connectors/src/index.ts` 加 `export { createRuntimeSystems } from "../../server/src/systems.js";`）`pnpm test` 全绿，只有 `pnpm lint` 的 layer-allowed-deps 变红；AGENTS.md「开发」写明现在没有钩子和 CI 自动跑 lint · 待作者处置
- [major] 接口第 2 项说权限配置「不认识的键拒绝」，`rows` 的条目其实不拒绝，未知键被静默丢掉（`packages/core/src/rbac.ts` → `rowRuleSchema` 是 `z.object`，没加 `.strict()`；角色本身和 approval 条目是 strict 的）；这份 spec 要记的是现状，验收 1 要人工核对接口 · 证据：复现——在 b271f2a 上用 tsx 跑 `loadRbacConfig({ roles: { sales: { tools: ["demo_read"], rows: [{ field: "ownerId", equals: "$self.userId", op: "neq" }] } } })`，不报错，返回的 rows 是 `[{"field":"ownerId","equals":"$self.userId"}]`；同一角色上加未知键 `extra` 则被拒 · 待作者处置
- [建议] 对照表里「Cookie 不能给 /api 和 /mcp 当身份」引的是 `tests/server/http-tools.test.ts` 里带伪造 Cookie 的断言，那个夹具没有网页会话，分不出「不认 Cookie」和「认真会话 Cookie」；用真登录 Cookie 的是 `tests/server/web-routes.test.ts`「Cookie 不认证 API/MCP；…」，它没测 `/api/v1/approvals/{id}` · 无证据 · 不修：只算建议
- [建议] 接口漏了命令行的运维依赖：audit:verify 读环境变量 `OPENSSL_BIN`（`.env.example` 里有），不给 `--tsa-ca` 时读 `packages/core/tsa-roots/` 下的 .pem（`packages/core/src/cli/audit-verify.ts` → `main`）；audit-export 读 `DATABASE_URL`（`packages/server/src/cli/audit-export.ts`） · 不影响对错 · 不修：只算建议
- [建议] 依赖方向那条规矩从 ready 时的「只能是 server → connectors → core」改成「server 可以依赖 core 和 connectors」，字面上是放宽，修订记录标的是「收紧和澄清」，没有 owner 原话（AGENTS.md 核心块第 4 条要放宽先经 owner 点名批准）；代码一直是 server 直接引 core（`packages/server/src/http.ts` 引 `@mortise/core`），不影响对错，请 owner 验收时认一下。另外修订记录里两条标 b0276e2 的改动其实在 9a72399 · 不影响对错 · 不修：只算建议
既有问题：
- [既有] 权限配置的 `rows` 条目不拒绝未知键：写错或写了不支持的条件键会被静默丢掉，行过滤比写配置的人以为的宽 · 证据：上面那条的复现在 b271f2a 上做；97558ca..b271f2a 没改 `packages/`，97558ca 上是同一份 `rbac.ts`

## 实施 · 2026-12-04 · 评审 b271f2a 的处置

owner 对三件事的答复是「都按推荐」，推荐项分别是：前 3 条 major 补三条守卫测试；`rows` 丢键的既有问题记进「以后再说」并标挡上线；依赖方向那条规矩认可按代码写。

处置清单（对应「评审 · 2026-12-04 · 审过 b271f2a」的发现，按原顺序）：
- major 1（公开入口没钉住）：已修，新增 `tests/repo/baseline-guards.test.ts`「00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动」。
- major 2（类型测试能被 tsconfig.json 关掉）：已修，同文件「00 验收 4: tsconfig.json 整段钉死，类型契约文件排除不掉」。
- major 3（依赖方向没有测试，删掉的那句没记修订）：已修，同文件「00 验收 5: 包之间的引用只走 workspace-layers.json 允许的方向」；修订记录补记在 5ab0be4。
- major 4（接口第 2 项写错）：已修 5ab0be4，spec 改成按代码写。
- 建议 1（Cookie 那条引的用例偏弱）：不修：只算建议；更贴切的用例是 `tests/server/web-routes.test.ts` 里用真登录 Cookie 的那条。
- 建议 2（接口漏了三处运维依赖）：已修 5ab0be4。
- 建议 3（规矩字面放宽、修订记录的提交号写错）：已修，owner 已认可，提交号在 5ab0be4 更正。
- 既有问题（`rows` 条目丢掉不认识的键）：记进总参考「以后再说」，标挡上线。

修复交回：
- 改了哪些：只新增一个测试文件 `tests/repo/baseline-guards.test.ts`，三条用例；没动生产代码、没动已有测试、没动门禁文件。
- 每处改动的新风险：导出清单和 tsconfig 是整段钉死的，以后正常改入口或 tsconfig 也要同时改这条测试；依赖方向那条是按正则扫 `from "…"` 和 `import("…")`，拼接出来的动态路径扫不到，那部分仍然靠 `pnpm lint:deps`。
- 边界怎么验的：把评审的存活突变逐个打在工作区上跑这个文件，再还原。M1（入口多导出 `appendAudit`）、M2（少导出 `DecideResult`）、M14（少导出 `RoleRule`）让第一条变红；M3（`tsconfig.json` 的 `exclude` 加类型契约文件）让第二条变红；M5（connectors 引 `../../server/src/systems.js`）和另加的一个（core 用包名引 `@mortise/connectors`）让第三条变红；还原后三条全绿。

## 评审 · 2026-12-04 · 审过 a9baff7
结论：不通过    评审：新派子 agent，Opus，复审；增量：只看 b271f2a..a9baff7；读了上一轮的发现、修复 diff（去掉 log.md 和 plan.md）、处置清单、细则 8「发现先分类，再处置」原文，spec 没有「防谁和怎么定级」；突变在 $TMPDIR 下的临时 worktree 里跑 test、typecheck、lint、format:check，跑完已删；沙箱里 `tests/server/cli.test.ts` 那条已知失败每次都在，未改动的基线上也一样，不算变红；test:pg 没跑（沙箱里没有 PostgreSQL，这一段没改生产代码）；未开自动合并：仓库没有远程和 PR，且结论不通过
突变：13 个。重打上一轮的 M1、M2、M14、M3、M3+M4、M5，加作者另加的「core 用包名引 @mortise/connectors」，全部变红；对照组 M4 单打仍由类型测试打红。本轮新出 5 个专打新用例（N1–N5），首跑存活 4 个：N1–N3（入口换写法多导出类型）、N4（tsconfig.base.json 关掉类型检查）；N5 测试全绿，只被 lint 拦住。处理：待作者处置
发现：
- [major] 验收 4：公开入口只查 7 个运行时名字，多导出、少导出类型都查不出 · 证据：存活突变 M1、M2、M14 · 已修 a9baff7，已复审：`tests/repo/baseline-guards.test.ts`「00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动」把 M1、M2、M14 都打红；换写法多导出类型仍漏，见本轮新报的第一条
- [major] 验收 4：类型测试能被 tsconfig.json 一行悄悄关掉 · 证据：存活突变 M3+M4 · 已修 a9baff7，已复审：「00 验收 4: tsconfig.json 整段钉死，类型契约文件排除不掉」把 M3 单打和 M3+M4 都打红；它 extends 的 tsconfig.base.json 没钉，见本轮新报的第二条
- [major] 验收 5：依赖方向那条规矩指不到测试，删掉的「核对不上的挪进开放问题」没记修订 · 证据：突变 M5 只被 lint 拦住 · 已修 a9baff7，已复审：「00 验收 5: 包之间的引用只走 workspace-layers.json 允许的方向」把 M5 打红；删句已在 5ab0be4 补记进修订记录
- [major] 接口第 2 项说权限配置「不认识的键拒绝」，`rows` 条目其实静默丢键 · 证据：在 b271f2a 上复现 `loadRbacConfig` 的 rows 带未知键 `op` 不报错、被丢掉 · 已修 5ab0be4，已复审：新文字对过 `packages/core/src/rbac.ts`，只有 `rowRuleSchema` 不是 strict，角色、配置顶层、approval 条目都是 strict；同类说法在接口第 10 项，`packages/server/src/config.ts` 各层都过 `strictKeys`，没有漏；没带风险清单（只改了 spec 文字）
- [建议] Cookie 那条引的用例偏弱，夹具里没有真网页会话 · 无证据 · 不修：只算建议
- [建议] 接口漏了命令行的运维依赖 · 不影响对错 · 已修 5ab0be4，已对过 `audit-export.ts` 读 `DATABASE_URL`、`audit-verify.ts` 读 `OPENSSL_BIN` 和 `tsa-roots/`；没带风险清单（只改文字）
- [建议] 依赖方向规矩字面放宽没有 owner 原话，修订记录的提交号写错 · 不影响对错 · 已修 5ab0be4，提交号已更正；a9baff7 记了 owner 原话「都按推荐」；没带风险清单（只改文字）
- [major] 本轮新报：新的导出清单用例只认两种写法（index.ts 里的 `export {…} from` 块、types.ts 行首的 `export type|interface 名字`），换别的写法给入口多导出类型仍查不出，和用例名「多一个少一个都算改动」不符 · 证据：存活突变 N1（`packages/core/src/types.ts` 加 `export type { ZodType } from "zod";`）、N2（同文件加 `export type * from "./audit-export.js";`）、N3（`packages/core/src/index.ts` 末尾加 `import type { VerifyOptions } from "./audit-export.js";` 和 `export type { VerifyOptions };`），test、typecheck、lint、format:check 全绿；不是等价突变：打上后从核心入口 `import type { VerifyOptions, ZodType }` 能过类型检查，未打时报 TS2305 · 待作者处置
- [major] 本轮新报：类型测试仍能被一行配置悄悄关掉，新用例钉了 tsconfig.json，没钉它 extends 的 tsconfig.base.json · 证据：存活突变 N4（`tsconfig.base.json` 的 compilerOptions 加 `"noCheck": true`，同时给 `packages/core/src/types.ts` 的 `Principal` 加 `displayName?: string`），四个门禁全绿，报告仍是「Type Errors no errors」；只打后一半时「00 验收 4: Principal 保留身份字段和可选系统角色」变红。三个包的 tsconfig 也 extends 它，这一行同时让 `pnpm typecheck` 什么都不查 · 待作者处置
- [建议] 本轮新报：依赖方向用例的正则只认单双引号，不带插值的模板字符串动态引入扫不到；作者列的新风险只写了「拼接出来的动态路径」 · 证据：突变 N5（`packages/connectors/src/index.ts` 加 ``export const loadServerSystems = () => import(`../../server/src/systems.js`);``）test 全绿，只有 lint:deps 变红，不算存活；规矩已有通过的测试，lint 也拦得住，不影响验收 5 · 不修：只算建议

## 实施 · 2026-12-04 · 复审 a9baff7 的处置

处置清单（对应「评审 · 2026-12-04 · 审过 a9baff7」的新发现）：
- major（导出清单的用例只认两种写法，N1、N2、N3 存活）：已修，改 `tests/repo/baseline-guards.test.ts`「00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动」。
- major（没钉 tsconfig.base.json，N4 存活）：已修，同文件第二条用例，名字改成「00 验收 4: tsconfig.json 和它继承的 tsconfig.base.json 整段钉死，类型契约文件排除不掉」。
- 建议（N5：模板字符串的动态 import 抓不到）：已修，同文件第三条用例的正则把反引号也算进去。

修复交回：
- 改了哪些：只改 `tests/repo/baseline-guards.test.ts`。第一条用例加了三处断言：入口 `packages/core/src/index.ts` 里不许有行首的 `import`；行首的 `export` 个数必须等于「带 from 的花括号转出」的个数加一；`packages/core/src/types.ts` 里行首的 `export` 个数必须等于 9 个就地声明，并且不许出现 `export {`、`export type {`、`export *`、`export type *`。第二条用例加钉 `tsconfig.base.json` 整个文件和三个包的 `tsconfig.json` 整个文件。第三条用例的引号集合加了反引号。没动生产代码、已有测试和门禁文件。
- 每处改动的新风险：入口和 types.ts 的写法被限制得更死，以后在入口里写 `import`、在 types.ts 里转出别的模块的类型，都要先改这条测试；`export` 是按「行首」数的，写在一行中间的 `export` 数不到，但那种写法过不了格式检查（oxfmt 会拆行），而且同一行的 `import` 或花括号转出另有断言拦着；五份 tsconfig 整段钉死，正常调整编译选项也要同时改测试；带插值的模板字符串动态 import 仍然扫不到，那部分靠 `pnpm lint:deps`。
- 边界怎么验的：先确认未改动的代码上三条全绿，再把突变逐个打在工作区上跑这个文件、跑完还原。复审的 N1（types.ts 转出 `ZodType`）、N2（types.ts 整体转出 `./audit-export.js`）、N3（入口先 import 再不带 from 转出 `VerifyOptions`）让第一条变红；N4（base 加 `noCheck`）和另加的「core 包的 tsconfig 加 `noCheck`」让第二条变红；N5 让第三条变红。上一轮的 M1、M2、M14、M3、M5 仍然变红。另加四个同类写法也变红：types.ts 加 `export default`、入口加 `export const`、入口同一行里先 import 再转出、types.ts 同一行里转出。共 15 个，还原后三条全绿。
- 中途出过一次错：第一版用 `\bexport\b` 数个数，把路径 `./audit-export.js` 里的 export 也数了进去，未改动的代码上就是红的；那一轮的突变结果作废，改成按行首数之后从绿的基线重跑，上面写的是重跑的结果。

## 评审 · 2026-12-04 · 审过 74ca652
结论：不通过    评审：新派子 agent，Opus 5.5（claude-opus-5-5），复审；增量：只看 a9baff7..74ca652；读了上一轮的发现、修复 diff（去掉 log.md 和 plan.md，只动了 `tests/repo/baseline-guards.test.ts`）、处置清单、细则 8「发现先分类，再处置」原文，spec 没有「防谁和怎么定级」；突变在 $TMPDIR 下 git archive 出的临时副本里跑 test、typecheck、lint、format:check，跑完已删；未改动的副本上 test 就有 3 条失败（已知的 `tests/server/cli.test.ts` 那条，加 `tests/server/http-tools.test.ts`、`tests/server/http-tools-core.test.ts` 的两条「03 验收 3」，是副本环境造成的，主工作区同一提交上通过），失败集合和未改动副本一样的算没被打红；主工作区 74ca652 上 `pnpm test` 802 条通过、1 条跳过，只有已知的 cli 那条失败；test:pg 没跑（这一段没改生产代码）；未开自动合并：仓库没有远程和 PR，且结论不通过；这是第 3 轮，剩下的按停止规则交 owner 定
突变：22 个。重打上一轮的 M1、M2、M14、M3、M3+M4、M5 和 N1–N5 共 11 个，全部被 `tests/repo/baseline-guards.test.ts` 打红；对照组 M4 单打仍被「00 验收 4: Principal 保留身份字段和可选系统角色」打红；作者另加的两个（types.ts 加 `export default {};`、入口加 `export const extra = 1;`）重打也红。本轮新出 8 个专打新断言：C3（types.ts 同一行块注释后转出 `ZodType`）、C5（入口同一行块注释后带 from 转出 `appendAudit`）、C6（入口行首 `export type VerifyOptions = import(…).VerifyOptions;`）、D2（带插值的模板字符串动态引入 server）被打红；C1、C2、C4 首跑存活，四个门禁全绿；D1 测试全绿、只被 lint:deps 拦住，不算存活。处理：待作者处置
发现：
- [major] 验收 4：公开入口只查 7 个运行时名字，多导出、少导出类型都查不出 · 证据：存活突变 M1、M2、M14 · 已修 a9baff7，已复审：本轮在 74ca652 上重打 M1、M2、M14，仍被「00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动」打红
- [major] 验收 4：类型测试能被 tsconfig.json 一行悄悄关掉 · 证据：存活突变 M3+M4 · 已修 a9baff7，已复审：本轮重打 M3、M3+M4，仍被第二条用例打红
- [major] 验收 5：依赖方向那条规矩指不到测试，删掉的「核对不上的挪进开放问题」没记修订 · 证据：突变 M5 只被 lint 拦住 · 已修 a9baff7，已复审：本轮重打 M5，仍被「00 验收 5: 包之间的引用只走 workspace-layers.json 允许的方向」打红
- [major] 接口第 2 项说权限配置「不认识的键拒绝」，`rows` 条目其实静默丢键 · 证据：在 b271f2a 上复现 `loadRbacConfig` 的 rows 带未知键 `op` 不报错、被丢掉 · 已修 5ab0be4，已复审（第 2 轮核对过，本轮增量没碰）
- [建议] Cookie 那条引的用例偏弱，夹具里没有真网页会话 · 无证据 · 不修：只算建议
- [建议] 接口漏了命令行的运维依赖 · 不影响对错 · 已修 5ab0be4，已复审（第 2 轮）
- [建议] 依赖方向规矩字面放宽没有 owner 原话，修订记录的提交号写错 · 不影响对错 · 已修 5ab0be4，已复审（第 2 轮）
- [major] 第 2 轮报：导出清单的用例只认两种写法，换别的写法给入口多导出类型仍查不出 · 证据：存活突变 N1、N2、N3 · 没修好：N1、N2、N3 本轮重打都变红，但同类写法仍漏。export 前面同一行放一个块注释，新加的行首计数（`^\s*export\b`、`^\s*import\b`）和就地声明的正则（`^export\s+(?:type|interface)`）都数不到。存活突变 C1（`packages/core/src/index.ts` 末尾加两行 `/** 额外 */ import type { VerifyOptions } from "./audit-export.js";` 和 `/** 额外 */ export type { VerifyOptions };`）、C2（`packages/core/src/types.ts` 末尾加 `/** 额外 */ export type Extra = ZodType;`）、C4（入口末尾加 `/** 额外 */ export type VerifyOptions = import("./audit-export.js").VerifyOptions;`），format:check、lint、typecheck、test 全绿；不是等价突变：打上后在 server 包里 `import type { VerifyOptions } from "@mortise/core"`（C1、C4）、`import type { Extra } from "@mortise/core"`（C2）不再报 TS2305，未打时报。作者交回的新风险写「写在一行中间的 `export` 数不到，但那种写法过不了格式检查（oxfmt 会拆行）」，不成立：oxfmt 保留同一行的前导块注释，C1、C2、C4 都过了 format:check · 待作者处置
- [major] 第 2 轮报：类型测试仍能被一行配置关掉，没钉 tsconfig.json 继承的 tsconfig.base.json · 证据：存活突变 N4 · 已修 74ca652，已复审：本轮重打 N4，被「00 验收 4: tsconfig.json 和它继承的 tsconfig.base.json 整段钉死，类型契约文件排除不掉」打红；新钉的三个包的 tsconfig 和现有文件一致，未改动时全绿
- [建议] 第 2 轮报：依赖方向用例的正则不认反引号，模板字符串动态引入扫不到 · 证据：突变 N5 只被 lint:deps 拦住 · 已修 74ca652，已复审：本轮重打 N5 变红，带插值的 D2 也变红
- [建议] 本轮新报：依赖方向用例只扫 `.ts`、`.mts`、`.mjs`，包里放一个 `.js` 文件跨层引用，测试扫不到 · 证据：突变 D1（新建 `packages/connectors/src/leak.js`，内容 `export { createRuntimeSystems } from "../../server/src/systems.js";`）test、typecheck、format:check 全绿，只有 lint:deps 的 layer-allowed-deps 变红，不算存活；和 N5 同样定级：规矩已有通过的测试，lint 拦得住，不影响验收 5 · 不修：只算建议

## 实施 · 2026-12-04 · 复审 74ca652 的处置

第三轮不通过之后，owner 2026-12-04 在对话里说「用编译器重写再审」，所以这次改完再审一轮（第四轮）。

处置清单（对应「评审 · 2026-12-04 · 审过 74ca652」）：
- major（导出清单的用例数行首的 `export`，前面带块注释就数不到，C1、C2、C4 存活）：已修，改 `tests/repo/baseline-guards.test.ts`「00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动」。
- 建议（依赖方向的用例不扫 `.js`）：不修：只算建议，`pnpm lint:deps` 拦得住。

修复交回：
- 改了哪些：只改 `tests/repo/baseline-guards.test.ts` 的第一条用例。原来用正则在 `packages/core/src/index.ts` 和 `packages/core/src/types.ts` 的源码里认 `export`，现在全部去掉，改成用 TypeScript 7 自带的编译器接口（`typescript/unstable/sync` → `API`）打开 `packages/core/tsconfig.json`，对这两个文件各调一次 `Checker.getExportsOfModule`，拿到的名字整体比对：入口的清单必须等于 9 个运行时导出加 15 个类型加 types.ts 的 9 个契约类型；types.ts 的清单必须等于那 9 个。值和类型的区分仍然靠 `Object.keys(core)` 等于 9 个运行时导出。没加依赖（typescript 本来就在根 `package.json` 里），没动生产代码、别的测试和门禁文件。
- 每处改动的新风险：`typescript/unstable/*` 是 TypeScript 7 还没定稿的接口，升级 TypeScript 时这条用例可能要跟着改，用例里写了注释；这条用例会起一个编译器子进程，在本机多花不到 1 秒；编译器按 `packages/core/tsconfig.json` 看文件，别的包里写的模块扩充（`declare module "@mortise/core"`）不在这个范围里，那种写法只对写它的那个包生效，不改 core 自己的入口。
- 边界怎么验的：未改动的代码上三条全绿。然后把 17 个突变逐个打在工作区上跑这个文件、跑完还原，第一条用例全部变红：复审的 C1（块注释后 import 再转出）、C2（types.ts 里块注释后就地声明）、C4（块注释后用 `import()` 类型声明）；之前的 M1、M2、M14、N1、N2、N3；另加 8 个：types.ts 加 `export default`、入口加 `export const`、用 `as` 改名、入口整体转出别的模块、`export * as` 转出、在 core 里另一个文件扩充入口模块、在另一个文件扩充 types.ts、types.ts 里转出整个 zod 命名空间。还原后三条全绿。第二、三条用例没动。

## 评审 · 2026-12-04 · 审过 685e7a5
结论：不通过    评审：新派子 agent，Opus 5.5（claude-opus-5-5），复审；增量：只看 74ca652..685e7a5；第 4 轮是 owner 在第 3 轮之后点名加的（上面处置记录里的原话「用编译器重写再审」）；读了上一轮的发现、修复 diff（去掉 log.md 和 plan.md，只动了 `tests/repo/baseline-guards.test.ts` 第一条用例）、作者的处置清单、细则 8「发现先分类，再处置」原文，spec 没有「防谁和怎么定级」；突变在 $TMPDIR 下 git archive 出的临时副本里跑，每个突变一份，先跑 `tests/repo/baseline-guards.test.ts`，仍绿的再跑 format:check、lint、typecheck、test，跑完已删；未改动的副本上 test 有 4 条失败（已知的 `tests/server/cli.test.ts` 那条、上一轮记过的两条 http-tools「03 验收 3」，加 `tests/repo/core-exports.test.ts`，后者是副本里 workspace 软链指回主工作区造成的），失败集合和它相同的算没打红；两份副本并行跑全量时 `tests/server/openapi.test.ts`、`tests/repo/core-http.test.ts` 偶发超时，单独重跑全过，不当杀死证据；主工作区 685e7a5 上 format:check、lint、typecheck 通过，`pnpm test` 802 条通过、1 条跳过，只有已知的 cli 那条失败；test:pg 没跑（没改生产代码）；未开自动合并：仓库没有远程和 PR，且结论不通过；已过三轮，剩下的按停止规则交 owner 定
突变：18 个，另有 5 个编译器接口的失败探针。重打上一轮存活的 C1、C2、C4，和更早的 M1、M2、M14、N1、N2、N3（旧断言整段换掉了，一并重打），9 个全被「00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动」打红，失败信息都是清单多一个或少一个。本轮新出 9 个：E1（入口加 `export declare const hidden: number;`）、E2（入口加只含类型的 `export namespace Extra`）、E3（入口把 `createAnchorer` 改成 `type createAnchorer`，运行时少一个）、E5（core 里新文件用 `declare module "@mortise/core"` 加一个类型）被打红；E4、E7、E9（types.ts 里给已有契约类型合并声明）、E8（approvals.ts 里给 `ApprovalDesk` 合并 namespace）、E6（core 的 package.json 加子路径导出）首跑存活，四个门禁全绿。对照：E4、E7、E9 在 74ca652 上被旧断言 `typesSource.match(/^\s*export\b/gm)` 长度为 9 打红（得到 10 或 11）；E6、E8 在 74ca652 上同样存活。处理：待作者处置
发现：
- [major] 验收 4：公开入口只查 7 个运行时名字，多导出、少导出类型都查不出 · 证据：存活突变 M1、M2、M14 · 已修 a9baff7，已复审：本轮在 685e7a5 上重打 M1、M2、M14，仍被「00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动」打红
- [major] 验收 4：类型测试能被 tsconfig.json 一行悄悄关掉 · 证据：存活突变 M3+M4 · 已修 a9baff7，已复审（第 2、3 轮；本轮增量没碰第二条用例）
- [major] 验收 5：依赖方向那条规矩指不到测试，删掉的「核对不上的挪进开放问题」没记修订 · 证据：突变 M5 只被 lint 拦住 · 已修 a9baff7，已复审（第 2、3 轮；本轮增量没碰第三条用例）
- [major] 接口第 2 项说权限配置「不认识的键拒绝」，`rows` 条目其实静默丢键 · 证据：在 b271f2a 上复现 `loadRbacConfig` 的 rows 带未知键 `op` 不报错、被丢掉 · 已修 5ab0be4，已复审（第 2 轮）
- [建议] Cookie 那条引的用例偏弱，夹具里没有真网页会话 · 无证据 · 不修：只算建议
- [建议] 接口漏了命令行的运维依赖 · 不影响对错 · 已修 5ab0be4，已复审（第 2 轮）
- [建议] 依赖方向规矩字面放宽没有 owner 原话，修订记录的提交号写错 · 不影响对错 · 已修 5ab0be4，已复审（第 2 轮）
- [major] 第 2 轮报：导出清单的用例只认几种写法，换写法给入口多导出类型查不出 · 证据：存活突变 N1、N2、N3，第 3 轮又有 C1、C2、C4 存活 · 已修 685e7a5，已复审：本轮重打 C1、C2、C4、N1、N2、N3 都变红，另出的 E1、E2、E3、E5 四种顶层多导出、少导出也变红，顶层名字清单现在由编译器整体给出、写法认不全的问题没有了。作者列的三条新风险核对属实：① `typescript/unstable/sync` 在本仓库的 TypeScript 7.0.2 下稳定可跑，这个文件连跑 10 次全绿，7 次全量（未改动副本、5 个突变副本、主工作区）里它都没失败；故意弄坏时都变红、没有悄悄变绿：配置路径写错（拿不到 project）、文件不在程序里、子进程立即退出（报 EOF）、缺平台包（`new API()` 同步抛「Unable to resolve @typescript/typescript-darwin-arm64」）；只有传一个不存在的 `tsserverPath` 让 spawn 失败时，整个进程组收到 SIGTERM、没有报告但退出码非零，用例不传这个参数，碰不到。② 整个文件约 0.6 秒。③ 别的包里的模块扩充不进 core 的程序，和 TypeScript 的规则一致，没另测；core 自己文件里的扩充（E5）会变红。改写丢掉的一块覆盖见本轮新报第一条
- [major] 第 2 轮报：类型测试仍能被一行配置关掉，没钉 tsconfig.json 继承的 tsconfig.base.json · 证据：存活突变 N4 · 已修 74ca652，已复审（第 3 轮；本轮增量没碰第二条用例）
- [建议] 第 2 轮报：依赖方向用例的正则不认反引号 · 证据：突变 N5 只被 lint:deps 拦住 · 已修 74ca652，已复审（第 3 轮）
- [建议] 第 3 轮报：依赖方向用例只扫 `.ts`、`.mts`、`.mjs`，包里放 `.js` 跨层引用测试扫不到 · 证据：突变 D1 只被 lint:deps 拦住 · 不修：只算建议，`pnpm lint:deps` 拦得住（按细则 8 默认不修，理由属实：规矩已有通过的测试，D1 只有 layer-allowed-deps 变红）
- [major] 本轮新报（这次修复引入）：改写把 types.ts 的「行首 export 恰好 9 个、不许转出」几条断言换成了编译器给的顶层名字清单；给已有契约类型合并声明（namespace、同名值）不新增顶层名字，清单不变，入口却多带出类型，契约类型也和接口第 1 项不一致；旧断言拦得住，新的拦不住，`core-contract.test-d.ts` 的 `toEqualTypeOf` 只比类型形状、也不管 · 证据：存活突变 E4（`packages/core/src/types.ts` 末尾加 `export namespace Principal {` / `export type Leaked = import("./audit-chain.js").AuditRecord;` / `}`）、E9（加 `export namespace ToolResult {` / `export type Kind = ToolResult["kind"];` / `}`）、E7（加 `export declare const Principal: unique symbol;`），format:check、lint、typecheck、test 全绿；不是等价突变：在 `packages/core/test/` 下放一个文件 `import type { Principal, ToolResult } from "../src/index.js"`，写 `Principal.Leaked`、`ToolResult.Kind`、`typeof Principal`，未打时 core 的 tsc 报 TS2702、TS2693，打上后通过（`Principal.Leaked` 就是内部的 `AuditRecord`）；三个在 74ca652 上都被删掉的那条长度断言打红 · 待作者处置
- [major] 本轮新报（增量之外，不是这次修复引入的，第 1 轮起就漏了）：验收 4 的「包的公开入口」只由 `tests/repo/core-exports.test.ts` 查 `"."` 解析到 index.ts，`packages/core/package.json` 的 `exports` 多一个子路径查不出，等于给 core 开了第二个公开入口，后果和第 1 轮的 M1 一样 · 证据：存活突变 E6（`exports` 加 `"./internal": "./src/audit-chain.ts"`），format:check、lint、typecheck、test 全绿；把副本里 connectors 的 `@mortise/core` 链到副本自己的 core 后，`core-exports.test.ts` 仍通过；不是等价突变：打上后在 connectors 里 `require.resolve("@mortise/core/internal")` 得到 `src/audit-chain.ts`，运行时能导入 `appendAudit`，未打时报 ERR_PACKAGE_PATH_NOT_EXPORTED；74ca652 上同样存活 · 待作者处置
既有问题：
- [既有] 权限配置的 `rows` 条目不拒绝未知键，写错的条件键被静默丢掉 · 证据：第 1 轮在 b271f2a 上复现，97558ca 上是同一份 `rbac.ts`
- [既有] 非契约类型上合并声明，入口能多带出类型而名字清单不变：approvals.ts 末尾加 `export namespace ApprovalDesk { export type Leaked = import("./audit-chain.js").AuditRecord; }`（E8）后，从入口能写 `ApprovalDesk.Leaked`（未打时 TS2702），四个门禁全绿；`ApprovalDesk` 不在验收 4 列的契约类型里，它的形状本来也没有测试钉 · 证据：在 74ca652 上同样存活

## 实施 · 2026-12-04 · 复审 685e7a5 的处置

第四轮不通过之后，owner 2026-12-04 在对话里说「补上再审一次」，所以这次改完再审一轮（第五轮）。

处置清单（对应「评审 · 2026-12-04 · 审过 685e7a5」）：
- major（改用编译器后只比名字，给已有契约类型合并同名声明查不出，E4、E7、E9 存活）：已修，改 `tests/repo/baseline-guards.test.ts`「00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动」。
- major（core 的 `package.json` 的 `exports` 加子路径没有测试拦，E6 存活）：已修，同文件新加一条用例「00 验收 4: 各包 package.json 的对外入口整段钉死，加不了通到内部文件的子路径」。
- 既有（E8：在 `approvals.ts` 里给 `ApprovalDesk` 合并 namespace）：已修，和第一条是同一处改动，入口的每个导出都查了。

修复交回：
- 改了哪些：只改 `tests/repo/baseline-guards.test.ts`。第一条用例里的 `exportsOf` 现在对每个导出取它背后的符号（是转出的就用 `Checker.getAliasedSymbol` 找到原处），把「名字 + 声明处数」一起比，入口的 33 个导出和 types.ts 的 9 个导出都必须恰好 1 处声明。新加的一条用例读三个包的 `package.json`，把 `exports`、`main`、`module`、`types`、`typesVersions` 五个字段钉死：core 和 connectors 的 `exports` 只有 `"."` 指向 `./src/index.ts`，server 没有 `exports`，其余四个字段三个包都没有。没动生产代码、别的测试和门禁文件。
- 每处改动的新风险：以后给公开的函数加重载、给公开的接口分两处声明，声明处数会变成 2，这条用例会红，要同时改测试；三个包的入口字段钉死，以后要给 connectors 加子路径（比如把演示连接器导出去）也要同时改测试；server 没有 `exports` 也没有 `main`，按包名引它的内部文件 Node 是不拦的，现在靠依赖方向那条用例和 `pnpm lint:deps` 保证没有包引 server。
- 边界怎么验的：未改动的代码上四条全绿。把 26 个突变逐个打在工作区上跑这个文件、跑完还原，全部变红。复审的 E4（`export namespace Principal`）、E9（`export namespace ToolResult`）、E7（`export declare const Principal`）、E8（approvals.ts 里合并 `ApprovalDesk`）让第一条变红；E6（core 的 exports 加 `./internal`）让新用例变红。另加的同类：types.ts 里再声明一次 `interface Principal`（第一条红）；connectors 的 exports 加子路径、core 把 `exports` 换成 `main`、server 加通配的 `exports`（新用例红）。上一轮的 17 个仍然全红。还原后四条全绿。

## 评审 · 2026-12-04 · 审过 b40ce3f
结论：不通过    评审：新派子 agent，Opus 5.5（claude-opus-5-5），复审；增量：只看 685e7a5..b40ce3f；第 4、5 轮是 owner 在第 3 轮之后点名加的（处置记录里的原话「用编译器重写再审」「补上再审一次」）；读了上一轮的发现、修复 diff（去掉 log.md 和 plan.md，只动了 `tests/repo/baseline-guards.test.ts`）、作者的处置清单、细则 8「发现先分类，再处置」原文，spec 没有「防谁和怎么定级」；突变在 $TMPDIR 下 git archive 出的临时副本里跑，每个突变一份，node_modules 整目录软链，先跑 `tests/repo/baseline-guards.test.ts`，仍绿的再跑 format:check、lint、typecheck 和全量 unit，跑完已删；未改动副本上 unit 有 4 条失败（已知的 cli 那条、两条 http-tools「03 验收 3」、`tests/repo/core-exports.test.ts`，都是副本环境造成的，前几轮记过），失败集合相同的算没打红；第一次在副本里跑 vitest 没关缓存，经软链往主工作区 `node_modules/.vitest-cache`、`node_modules/.vite/vitest` 写进了缓存文件（git 不跟踪，没删），之后都加 `--no-cache --no-fsModuleCache --configLoader runner`，核对过没再写；主工作区 b40ce3f 上 `tests/repo` 12 个文件全过、Type Errors no errors；test:pg 没跑（没改生产代码）；未开自动合并：仓库没有远程和 PR，且结论不通过；已过三轮，剩下的按停止规则交 owner 定
突变：20 个。重打上一轮存活的 E4、E9、E7、E8、E6，和更早的 M1、M2、C1、E5，9 个全红：E4、E7 报「Principal 有 2 处声明」，E9 报「ToolResult 有 2 处声明」，E8 报「ApprovalDesk 有 2 处声明」，E6 被「00 验收 4: 各包 package.json 的对外入口整段钉死，加不了通到内部文件的子路径」打红。本轮新出 11 个：F5（core 另一个文件用 `declare module "./types.js"` 给 `Principal` 合并 namespace）、F6（anchor.ts 给运行时导出 `createAnchorer` 合并 namespace）、G1（给 `loadRbacConfig` 加一条重载）、P1（connectors 的 exports 加 `./demo`）、P2（server 加通配的 exports）、P3（core 的 exports 换成条件导出加通配）被 baseline-guards 打红；F2（approvals.ts 的 `ApprovalDesk` 换成 `declare class`）、F3（types.ts 的 `Governance` 换成 `declare abstract class`）这个文件仍绿，被 typecheck 打红；F1、F1b、F4 首跑存活，四个门禁全绿。对照：F1、F2、F3 在 685e7a5 上同样存活；F1、F1b、F3、F4 在 74ca652 上被旧的正则断言打红。处理：待作者处置
发现：
- [major] 验收 4：公开入口只查 7 个运行时名字，多导出、少导出类型都查不出 · 证据：存活突变 M1、M2、M14 · 已修 a9baff7，已复审：本轮在 b40ce3f 上重打 M1、M2，仍被「00 验收 4: core 公开入口的导出清单整段钉死，多一个少一个都算改动」打红
- [major] 验收 4：类型测试能被 tsconfig.json 一行悄悄关掉 · 证据：存活突变 M3+M4 · 已修 a9baff7，已复审（第 2、3 轮；本轮增量没碰这条用例）
- [major] 验收 5：依赖方向那条规矩指不到测试，删掉的「核对不上的挪进开放问题」没记修订 · 证据：突变 M5 只被 lint 拦住 · 已修 a9baff7，已复审（第 2、3 轮；本轮增量没碰这条用例）
- [major] 接口第 2 项说权限配置「不认识的键拒绝」，`rows` 条目其实静默丢键 · 证据：在 b271f2a 上复现 `loadRbacConfig` 的 rows 带未知键 `op` 不报错、被丢掉 · 已修 5ab0be4，已复审（第 2 轮）
- [建议] Cookie 那条引的用例偏弱，夹具里没有真网页会话 · 无证据 · 不修：只算建议
- [建议] 接口漏了命令行的运维依赖 · 不影响对错 · 已修 5ab0be4，已复审（第 2 轮）
- [建议] 依赖方向规矩字面放宽没有 owner 原话，修订记录的提交号写错 · 不影响对错 · 已修 5ab0be4，已复审（第 2 轮）
- [major] 第 2 轮报：导出清单的用例只认几种写法，换写法给入口多导出类型查不出 · 证据：存活突变 N1、N2、N3，第 3 轮又有 C1、C2、C4 存活 · 已修 685e7a5，已复审（第 4 轮）；本轮重打 C1、E5 仍红
- [major] 第 2 轮报：类型测试仍能被一行配置关掉，没钉 tsconfig.json 继承的 tsconfig.base.json · 证据：存活突变 N4 · 已修 74ca652，已复审（第 3 轮；本轮增量没碰这条用例）
- [建议] 第 2 轮报：依赖方向用例的正则不认反引号 · 证据：突变 N5 只被 lint:deps 拦住 · 已修 74ca652，已复审（第 3 轮）
- [建议] 第 3 轮报：依赖方向用例只扫 `.ts`、`.mts`、`.mjs`，包里放 `.js` 跨层引用测试扫不到 · 证据：突变 D1 只被 lint:deps 拦住 · 不修：只算建议，`pnpm lint:deps` 拦得住（第 4 轮核对过理由属实）
- [major] 第 4 轮报：改用编译器后只比名字，给已有契约类型合并同名声明（namespace、同名值）查不出 · 证据：存活突变 E4、E7、E9 · 已修 b40ce3f，已复审：本轮重打 E4、E7、E9 都被第一条用例打红；另出的 F5（从 core 另一个文件合并）、F6（合并到经转出的运行时导出上）也红，说明 `getAliasedSymbol` 确实追到了原处。作者列的三条新风险核对属实：① 给公开函数加重载会让用例红，G1 让第一条变红；② 三个包的入口字段整段钉死，P1、P2、P3 都让新用例变红；③ server 没有 `exports` 时 Node 不拦按包名引它的子路径，属实；现在 core、connectors 的 node_modules 里没有 `@mortise/server` 的链接，要引先得加依赖，依赖方向那条用例拦得住。只补了「合并」这一半，换声明种类的同类写法漏了，见本轮新报
- [major] 第 4 轮报：core 的 `package.json` 的 `exports` 多一个子路径查不出，等于开了第二个公开入口 · 证据：存活突变 E6 · 已修 b40ce3f，已复审：本轮重打 E6，被新用例「00 验收 4: 各包 package.json 的对外入口整段钉死，加不了通到内部文件的子路径」打红；同类的 P1、P2、P3 也红
- [major] 本轮新报（同类漏修：685e7a5 改用编译器后丢掉的覆盖，b40ce3f 只补回了合并声明那一半）：第一条用例比的是「名字 + 声明处数」，不看声明的种类；把纯数据的契约接口整个换成一处声明的 `declare class`，名字和处数都不变，入口的 `Principal` 却多出值的含义，还能经静态成员把内部类型带出入口，和接口第 1 项的 `interface Principal` 不一致；`core-contract.test-d.ts` 的 `toEqualTypeOf` 只比实例形状，也不管。定级：spec 没有「防谁和怎么定级」，按底线「违反验收至少 major」，和第 4 轮的 E4、E7 同级 · 证据：存活突变 F1（`packages/core/src/types.ts` 的 `export interface Principal {` 改成 `export declare class Principal {`）、F1b（同处改成 `export declare class Principal {`，下一行加 `static leaked: import("./audit-chain.js").AuditRecord;`）、F4（core 新建 `src/shadow.ts`，写一个同形状的 `export declare class Principal implements P {…}`，P 是 types.ts 的 `Principal`；入口末尾加 `export type { Principal } from "./shadow.js";`），format:check、lint、typecheck 全绿，全量 unit 的失败集合和未改动副本相同；不是等价突变：在 `packages/core/test/` 下放一个文件 `import type { Principal } from "../src/index.js"`，写 `typeof Principal` 和 `(typeof Principal)["leaked"]`，未打时 core 的 tsc 报 TS2693，打 F1b 后通过，而且 `(typeof Principal)["leaked"]` 和内部的 `AuditRecord` 互相可赋值；F4 下 `typeof Principal` 同样通过；F1、F1b、F4 在 74ca652 上都被旧的正则断言打红，F1 在 685e7a5 上同样存活。对照：带方法的接口换成类（F2 `ApprovalDesk`、F3 `Governance`）会被 typecheck 打红，漏的是 `Principal` 这类纯数据接口 · 待作者处置
既有问题：
- [既有] 权限配置的 `rows` 条目不拒绝未知键，写错的条件键被静默丢掉 · 证据：第 1 轮在 b271f2a 上复现，97558ca 上是同一份 `rbac.ts`
- [既有] 非契约类型上合并声明（E8：approvals.ts 给 `ApprovalDesk` 合并 namespace），入口能多带出类型 · 证据：在 74ca652 上同样存活；作者在 b40ce3f 一并补上，本轮重打 E8 变红（「ApprovalDesk 有 2 处声明」），换成 `declare class` 的 F2 被 typecheck 打红

## 实施 · 2026-12-04 · 复审 b40ce3f 的处置，按 sdd 2.5.0 收口

五轮评审没有收口之后，owner 让先查别家的做法、改 skill 的评审规则（sdd 2.5.0，改了什么见 skill 的 CHANGELOG），再回来收这一份。项目在 9fd4a26 升到 2.5.0。

owner 回复：全部 · 「升级完后 00 按新规则收口」（2026-12-04，对话）

处置清单（对应「评审 · 2026-12-04 · 审过 b40ce3f」）：
- major（第 5 轮新报：第一条用例只比「名字 + 声明处数」，把纯数据的契约接口换成 `declare class` 查不出，存活突变 F1、F1b、F4）：不修：按 2.5.0 核心细则第 8 条，这是要专门构造才写得出来的改法（把 `interface` 整个换成 `declare class`，或另建一个同形状的类再转出），只算建议；记进总参考「以后再说」，修法是在 `tests/repo/baseline-guards.test.ts` 的 `exportsOf` 里把符号的种类也一起比，或者换成 API Extractor 的接口报告。
- 第 5 轮核对过的其余各条：照评审记录，都是「已修，已复审」或「不修：只算建议」，不变。

按 2.5.0 的规则，这份基线本来只该核对「写的和代码对不对得上」，不出突变、不为它补新测试。这一点在第 1 轮评审里已经做过：接口第 2 项写错（`rows` 条目静默丢键）被查出，5ab0be4 改了 spec，第 2 轮核对过。这几轮里新写的 `tests/repo/baseline-guards.test.ts`（四条用例）留着：全绿，作者跑过的 26 个改坏写法都能变红，以后改公开入口、tsconfig、包的 `exports` 或依赖方向时会提醒。

不再开第六轮。最后一条评审记录的结论仍是「不通过」，那是按 2.4.0 的标准写的；收口的依据是上面 owner 的原话。

## 验收 · 2026-12-04 · owner 验收

owner 在对话里说「00 改 implemented」。验收 2、4 有点名的测试，在报告里通过；验收 1、3、5 是人工项：验收 3 的依据是前面「验收」那条记录里沙箱外跑的 `pnpm check` 和 `pnpm test:pg`，验收 1、5 由 owner 自己看 spec 定，没有做带录制的走查。

改 implemented 时一起做的：spec 的两条开放问题、plan 的 Open 里三个没定去处的小问题，都挪进总参考「以后再说」；总参考阶段表的状态改成 implemented。
