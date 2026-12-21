# 00 · baseline

Status: implemented
Tier: standard — 记的是别处要依赖的格式（接口、数据库表、导出文件、配置）
Phase: 0
Approved: ready · 2026-12-04 · 「00 改 ready」· 对话
Approved: implemented · 2026-12-04 · 「00 改 implemented」 · 对话
Changed by: fix-rbac-rows（§接口）
Changed by: mcp-consent（§1. 核心的公开入口）
Changed by: mcp-consent（§6. HTTP 接口）；mcp-consent（§9. OAuth 令牌）；mcp-consent（§10. 服务的配置文件）
Changed by: write-entry（§接口）
Changed by: fix-replay-delivery-status（§接口）
Changed by: systems-config（§11. 环境变量和后台进程的配置）；systems-config（§14. 命令行）；systems-config（§15. 连接器包）
Changed by: approval-decision-channel（§接口）
Changed by: drop-biz-prefix（§接口）
Changed by: write-row-check（§接口）
Changed by: feishu-login（§10. 服务的配置文件）

## 给你看的一页
做什么：记下这个项目现在的样子，和已经被别处依赖的格式；不提新设计
你会看到：一份清单，列出技能、客户端和运维会依赖的每一种格式，各自在代码的哪里；外加一组现在就成立的规矩，每条都对得上已有的测试
不做：改任何生产代码，提任何新设计（owner 批准过补三条守卫测试，见修订记录）
代价和已知限制：只写现状，可能和实际有出入，请 owner 看哪里写错了。「接口」里的类型是从代码里抄的，代码以后改了，这份不会跟着变
要你定的：无
怎么算做完：
1. 每一个被别处依赖的格式都在「接口」里写出了出处，样例能被现有代码读出来（验收 1）
2. 各包的测试都能被测试工具找到，隔离目录里的不会被误跑（验收 2）
3. 全量单元测试和真库测试在沙箱外全过（验收 3）
4. 核心对外的类型、公开入口和依赖边界，和「接口」第 1 项写的一致（验收 4）
5. 「一直要成立的规矩」每一条都指到一个现有的、通过的测试（验收 5）

## 外部依据
无外部依赖，未调研。这份只记现状，不依赖第三方行为。

## 接口
共 15 项。类型从代码里原样抄来，只去掉了注释；盘点和核对的过程见同目录 log.md 的「实施 · 2026-12-04」。

### 1. 核心的公开入口

实现位置：`packages/core/src/index.ts` → 整个文件
实现位置：`packages/core/src/types.ts` → `ToolResult`、`Principal`、`ToolSpec`、`ToolCall`、`Tx`、`Connector`、`OutboxDelivery`、`DeliveryOutcome`、`Governance`

```ts
type ToolResult =
  | { kind: "ok"; data: unknown; maskedFields: string[]; writes?: WriteRef[] }
  | { kind: "refusal"; reason: "unknown_role" | "tool_not_allowed" | "row_denied" | "approval_denied"; rule: string }
  | { kind: "pending"; reason: "approval_required"; approvalId: string; approvalUrl: string; expiresAt: string }
  | { kind: "replayed"; data: unknown; firstSeenAt: string; writes?: WriteRef[] }
  | { kind: "error"; message: string; traceId: string };
// WriteRef 是这里为了排版起的名字，代码里是内联写的：
// { outboxId: string; system: string; status: "delivered" | "queued" | "failed"; response?: unknown }

interface Principal { tenantId: string; userId: string; role: string; rolesBySystem?: Record<string, string>; via: string }
interface ToolSpec { name: string; description: string; input: ZodType; output: ZodType; effect: "read" | "write" }
interface ToolCall { tool: string; args: Record<string, unknown>; idempotencyKey?: string; traceId: string }
interface Tx {
  readonly tenantId: string;
  readonly readOnly: boolean;
  query<R = Record<string, unknown>>(text: string, params: readonly unknown[]): Promise<{ rows: R[]; rowCount: number }>;
  enqueue(m: { system: string; operation: string; payload: unknown }): Promise<{ outboxId: string }>;
}
interface Connector {
  system: string;
  tools(): ToolSpec[];
  preimage?(c: ToolCall, p: Principal, tx: Tx): Promise<unknown>;
  approvalSignals?(c: ToolCall, p: Principal, tx: Tx): Promise<Record<string, number>>;
  execute(c: ToolCall, p: Principal, tx: Tx): Promise<{ data: unknown }>;
  deliver?(m: OutboxDelivery, o: { deadline: Date; signal: AbortSignal }): Promise<DeliveryOutcome>;
}
interface OutboxDelivery { outboxId: string; tenantId: string; system: string; operation: string; payload: unknown; idempotencyKey: string; attempt: number }
type DeliveryOutcome =
  | { kind: "delivered"; response: unknown }
  | { kind: "retryable"; message: string; response?: unknown }
  | { kind: "rejected"; message: string; response?: unknown };
interface Governance {
  allowedTools(c: Connector, p: Principal): ToolSpec[];
  invoke(c: Connector, p: Principal, call: ToolCall): Promise<ToolResult>;
}
```

入口另外导出：`createGovernance`、`GovernanceOptions`、`loadRbacConfig`、`IdempotencyConflictError`、`RbacConfig`、`RoleRule`、`SystemBinding`、`AuditSigner`、`ApprovalDesk`、`ApprovalView`、`DecideResult`、`createFailedDeliveryReader`、`FailedDeliveryReader`、`FailedDeliveryView`、`createWebSessionStore`、`WebSessionRecord`、`WebSessionStore`、`exportAudit`、`verifyAuditExport`、`VerifyResult`、`createOutboxWorker`、`RetryPolicy`、`createAnchorer`、`TimestampAuthority`。

实现位置：`packages/core/src/governance.ts` → `createGovernance`
实现位置：`packages/core/src/approvals.ts` → `ApprovalDesk`、`DecideResult`

```ts
function createGovernance(o: GovernanceOptions): Governance & ApprovalDesk
interface ApprovalDesk {
  getApproval(p: Principal, id: string, options?: { approversOnly?: boolean }): Promise<ApprovalView | null>;
  listPending(p: Principal, options?: { approversOnly?: boolean }): Promise<ApprovalView[]>;
  decide(p: Principal, id: string, decision: "approved" | "denied"): Promise<DecideResult>;
}
type DecideResult =
  | { kind: "decided"; approval: ApprovalView }
  | { kind: "refusal"; reason: "not_found" | "not_approver" | "self_approval" | "not_pending" | "expired" };
```

写调用撞了幂等键（同一个键、不同的请求）时，`invoke` 抛 `IdempotencyConflictError`，不返回 `ToolResult`。

### 2. 权限配置

实现位置：`packages/core/src/rbac.ts` → `loadRbacConfig`、`RbacConfig`、`RoleRule`

```text
RbacConfig = { roles: { <角色名>: RoleRule } }
RoleRule   = { tools: "*" 或工具名数组, rows: [{ field, equals }], mask: [字段名], approval: [...], approver: 布尔 }
```

`rows`、`mask`、`approval` 不写就是空数组，`approver` 不写就是 false。角色上不认识的键拒绝；`rows` 的条目例外，里面不认识的键不报错，被悄悄丢掉（`rowRuleSchema` 没设成严格模式）。

### 3. 数据库表

实现位置：`packages/core/migrations/0001_init.sql` → `biz.approvals`、`biz.idempotency_records`、`biz.outbox`、`biz.outbox_attempts`、`biz.audit_records`、`biz.audit_heads`、`biz.audit_anchors`
实现位置：`packages/core/migrations/0002_web_sessions.sql` → `biz.web_sessions`
实现位置：`packages/core/src/migrate.ts` → `migrate`（运行时建 `biz.schema_migrations`）

```text
主键：
  biz.approvals            (tenant_id, id)
  biz.idempotency_records  (tenant_id, caller_id, key)
  biz.outbox               (tenant_id, id)，另有唯一约束 (tenant_id, idempotency_key)
  biz.outbox_attempts      (tenant_id, outbox_id, attempt, phase)
  biz.audit_records        (tenant_id, seq)
  biz.audit_heads          (tenant_id)
  biz.audit_anchors        (tenant_id, seq, authority)
  biz.web_sessions         (tenant_id, sid_hash)
  biz.schema_migrations    (name)
```

前八张表都强制行级安全，按会话变量 `app.tenant_id` 过滤；`biz.schema_migrations` 没有。迁移里没有函数和触发器。

### 4. 数据库角色

实现位置：`packages/core/sql/bootstrap-roles.sql` → `biz_owner`、`biz_app`、`biz_worker`、`biz_importer`

```text
biz_owner     拥有 biz 模式和所有表；迁移用它连
biz_app       服务用它连；对各表只有 SELECT / INSERT / UPDATE，没有 DELETE；对 biz.audit_records 只有 SELECT、INSERT
biz_worker    后台进程用它连；能跨租户读写发件箱、读链头、写锚定
biz_importer  只有 biz 模式的 USAGE，没有任何表权限
```

### 5. 迁移规则

实现位置：`packages/core/src/migrate.ts` → `migrate`、`MIGRATION_LOCK`

```text
文件名：四位数字_名字.sql，按文件名顺序执行，每个文件一个事务
必须以 biz_owner 连接
已执行的文件被删、或内容的 SHA-256 变了：拒绝
新文件排在已执行的最后一个之前：拒绝
没有回退迁移
```

### 6. HTTP 接口

实现位置：`packages/server/src/http.ts` → `createHttpApp`
实现位置：`packages/server/src/openapi.ts` → `buildOpenApi`
实现位置：`packages/server/src/tool-results.ts` → `safeToolResult`

```text
POST /api/v1/tools/{tool}             平台 Bearer + X-Actor-Token（或集成配置的服务账号）
GET  /api/v1/approvals/{id}           同上
POST /api/v1/approvals/{id}/decision  同上；请求体 {"decision":"approved"|"denied"}
GET  /api/openapi-3.1.json            只要平台 Bearer
GET  /api/openapi-3.0.json            只要平台 Bearer
GET  /health/live                     不要身份
GET  /health/ready                    不要身份
GET  /.well-known/oauth-protected-resource       配了 OAuth 才有
GET  /.well-known/oauth-protected-resource/mcp   配了 OAuth 才有

工具调用的结果 → 状态码：ok、refusal、pending、replayed 都是 200；error 是 500；幂等冲突是 409
错误体：{"code":"<错误码>","message":"Request failed","traceId":"<32 位十六进制>"}
写工具可带 Idempotency-Key：1 到 128 个可见 ASCII 字符，不含逗号；读工具忽略这个头
```

所有路由（包括健康检查）都要求 Host 在配置的白名单里。

### 7. MCP 端点

实现位置：`packages/server/src/http.ts` → `createHttpApp`
实现位置：`packages/server/src/mcp-auth.ts` → `authenticateMcp`

```text
路径 /mcp，无状态的 Streamable HTTP，只收 POST
配了 OAuth 时：三段式的 Bearer 只走 OAuth 访问令牌验证，失败不回落到平台凭证或服务账号；其余的 Bearer 走平台凭证
没有 Idempotency-Key，写调用一律用核心派生的键
```

### 8. 调用者令牌

实现位置：`packages/server/src/token.ts` → `ActorClaims`、`verifyActorIdentity`、`TENANT_CLAIM`、`ROLE_CLAIM`、`ROLES_CLAIM`

```ts
// JWT 头：typ 必须是 "biz-actor+jwt"；alg 是 ES256 或 RS256；kid 必填
interface ActorClaims {
  iss: string; aud: string; sub: string; iat: number; exp: number; nbf?: number; jti: string; client_id: string;
  "urn:mortise:tenant": string;
  "urn:mortise:role": string;
  "urn:mortise:roles"?: Record<string, string>;
}
```

公钥来自启动时读入的本地 JWKS 文件，不联网；有效期最长 3600 秒。

### 9. OAuth 令牌

实现位置：`packages/server/src/token.ts` → `verifyOAuthAccessToken`、`verifyOAuthIdToken`

```text
Casdoor 签发；本地公钥验签，不联网、不做在线校验
访问令牌：tokenType 是 "access-token"，aud 等于配置的资源地址，scope 里要有配置的 requiredScope
按配置把 Casdoor 的组织映射成租户，把 Casdoor 的角色映射成本系统的角色（按配置里的顺序取第一个匹配的）
```

### 10. 服务的配置文件

实现位置：`packages/server/src/config.ts` → `RequestConfig`、`IntegrationConfig`、`IssuerConfig`、`OAuthResourceConfig`、`OAuthOrganization`、`OAuthRoleMapping`、`parseRequestConfig`

```ts
interface RequestConfig {
  integrations: IntegrationConfig[];
  issuers: IssuerConfig[];
  allowedHosts: string[];
  allowedOrigins: string[];
  approvalBaseUrl: string;
  web?: { origin: string; csrfKeyFile: string };
  oauth?: OAuthResourceConfig;
}
interface IntegrationConfig {
  id: string; credentialSha256: string; tenantIds: string[]; tools: string[]; issuers: string[];
  serviceAccount?: { tenantId: string; userId: string; role: string; rolesBySystem?: Record<string, string> };
}
interface IssuerConfig { issuer: string; audience: string; jwksFile: string }
interface OAuthResourceConfig {
  id: string; resource: string; issuer: string; jwksFile: string; requiredScope: string;
  maxTokenLifetimeSeconds?: number;
  organizations: Record<string, OAuthOrganization>;
  tools: string[];
  web?: { authorizationEndpoint: string; tokenEndpoint: string };
}
interface OAuthOrganization { tenantId: string; clients: string[]; webClientId?: string; kids: string[]; roles: OAuthRoleMapping[] }
interface OAuthRoleMapping { casdoor: string; role: string; rolesBySystem?: Record<string, string> }
```

严格的 JSON，不认识的键拒绝。

### 11. 环境变量和后台进程的配置

实现位置：`packages/server/src/runtime-config.ts` → `parseServeRuntimeConfig`、`WorkerRuntimeConfig`、`loadAuditSigner`

```text
服务读：SERVER_CONFIG_FILE、DATABASE_URL、SERVER_HOST（只能是 127.0.0.1 或 0.0.0.0）、SERVER_PORT、
        SERVER_DEMO_ENABLED、OTLP_ENDPOINT、AUDIT_SIGNING_KEY_FILE、AUDIT_SIGNING_KEY_ID
        环境里只要设了 WORKER_DATABASE_URL，服务就拒绝启动
后台进程读：WORKER_CONFIG_FILE、WORKER_DATABASE_URL、WORKER_HEALTH_FILE、AUDIT_SIGNING_KEY_FILE、AUDIT_SIGNING_KEY_ID
```

```ts
interface WorkerRuntimeConfig {
  authorities: { name: string; url: string }[];
  deliveryIntervalMs: number;
  anchorIntervalMs: number;
  demoEnabled: boolean;
}
```

### 12. 网页的 Cookie

实现位置：`packages/server/src/web-security.ts` → `setWebCookie`
实现位置：`packages/core/src/web-session.ts` → `createWebSessionStore`、`WebSessionRecord`

```text
__Host-biz-session   会话，值是 v1.<租户>.<随机 sid>；服务端只存 sid 的哈希，最长 15 分钟，不续期
__Host-biz-login     登录页的防跨站令牌，300 秒
__Host-biz-oidc      公司账号登录的中间状态，600 秒；配了公司账号登录才有
三个都是 Path=/; Secure; HttpOnly; SameSite=Lax
```

### 13. 审计记录和导出文件

实现位置：`packages/core/src/audit-chain.ts` → `appendAudit`、`AuditSigner`
实现位置：`packages/core/src/audit-export.ts` → `exportAudit`、`verifyAuditExport`、`VerifyResult`
实现位置：`packages/core/src/canonical-json.ts` → `canonicalJson`

```text
每个租户一条链。哈希 = 对「事件 + seq + prev_hash」的规范化 JSON 取 SHA-256；签名 = Ed25519 对哈希的 32 个字节签
导出是 JSONL，三种行，按这个顺序：
  {"format":"biz-audit/1","tenantId":"...","keyIds":["..."]}
  {"seq":1,"prev_hash":"<64 位十六进制>","hash":"<64 位十六进制>","key_id":"...","sig":"<base64>","event":{...},"type":"record"}
  {"seq":1,"head_hash":"<64 位十六进制>","authority":"...","gen_time":"<ISO 时间>","response":"<base64>","type":"anchor"}
文件里不带公钥，校验时由外部提供
```

### 14. 命令行

实现位置：`packages/server/src/cli/serve.ts`、`worker.ts`、`audit-export.ts`、`generate-credential.ts`、`keygen.ts`、`mint-token.ts`
实现位置：`packages/core/src/cli/migrate.ts`、`audit-verify.ts`

```text
serve                                                    起服务
worker run | health                                      起后台进程 / 查它是否健康
audit-export --tenant <id> --output <文件>               导出一个租户的审计链
generate-credential --output <文件>                      生成平台凭证
keygen --private-key <文件> --jwks <文件> --kid <id>     生成签发调用者令牌用的密钥
mint-token --config … --private-key … --kid … --claims … --output … [--ttl 秒]   签发调用者令牌
audit-export 读 DATABASE_URL；audit:verify 读 OPENSSL_BIN，不给 --tsa-ca 时用 packages/core/tsa-roots/ 下的 .pem
db:migrate                                               读 MIGRATION_DATABASE_URL，执行迁移
audit:verify <导出文件> --pubkey <keyId>=<PEM> … [--expect <seq>:<hash>] [--tsa-ca <PEM> …] [--allow-unanchored]
                                                         离线校验；要求 OpenSSL 3 以上，通过退出 0，否则退出 1
```

### 15. 连接器包

实现位置：`packages/connectors/src/index.ts` → 整个文件（只导出 `createRfc3161Authority`）
实现位置：`packages/connectors/src/tsa.ts` → `createRfc3161Authority`
实现位置：`packages/connectors/src/demo.ts` → `createDemoConnector`

```ts
function createRfc3161Authority(o: { name: string; url: string; timeoutMs?: number }): TimestampAuthority
function createDemoConnector(): Connector   // 系统名 "demo"，工具 demo_read（读）、demo_write（写，要审批）
```

演示连接器没从包的入口导出，`packages/server/src/systems.ts` 按相对路径引它，只在 `SERVER_DEMO_ENABLED=true` 时注册。演示关着时，服务里一个工具都没有。

## 一直要成立的规矩
每条对应哪个测试，见同目录 log.md 的「实施 · 2026-12-04 · 第 3 步 · 对照表」。

- 读写企业系统的调用都经过核心，按调用者本人的权限判定：角色不认识、工具不在白名单、行不是本人的，都拒绝。
- 写操作在需要审批时，没有获准的审批单就不执行。
- 同样的写请求只执行一次，重放返回第一次的结果；同一个键换了请求算冲突。
- 每次调用都追加进签名的审计链；读调用的审计写失败，就不返回数据。导出后能离线校验。
- core 不依赖别的包，connectors 只依赖 core，server 可以依赖 core 和 connectors。
- core 不引 HTTP 框架、模型 SDK 和网络模块。
- 浏览器的 Cookie 不能给 `/api` 和 `/mcp` 当身份。

## 验收标准
验收 2 和验收 4 的编号沿用了原仓库的旧编号：搬过来的测试里已有 11 条用例名写着「00 验收 2」「00 验收 4」，内容正好是这两条，所以不改测试名。

1. 每一个被别处依赖的格式，现有代码都能读出「接口」里给的样例（人工）
2. `tests/` 下各包的测试都在 vitest 的发现范围内，隔离目录被排除
3. `pnpm test` 和 `pnpm test:pg` 在沙箱外全部通过（人工）
4. 核心的契约类型（`ToolResult`、`Principal`、`ToolSpec`、`ToolCall`、`Connector`、`Governance`）、包的公开入口和 core 的依赖边界，与「接口」第 1 项一致；检查这些类型的类型测试确实在跑，测试配置和 `test` 脚本没被改动
5. 「一直要成立的规矩」每一条都指到一个现有的测试，这些测试在报告里是通过的（人工）

规矩和现有用例的对照表在同目录 log.md 的「实施 · 2026-12-04 · 第 3 步 · 对照表」。

## 开放问题
（无）

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。

- 2026-12-04 · 接口 · 把第 1 步盘点出的 15 项格式连同出处和类型写进来，原来只有 8 项的名字（澄清，不改范围） · 6d9262f
- 2026-12-04 · 一直要成立的规矩 · 依赖方向那条原来写成一条直链，对代码后改准；按盘点结果补了三条现在就成立的规矩，并把前四条写得能对上测试（收紧和澄清） · 6d9262f
- 2026-12-04 · 开放问题 · 去掉两条已经有结论的（数据流已对过代码；`biz_importer` 按现状记进接口第 4 项），加两条第 3 步要定的 · 6d9262f
- 2026-12-04 · 给你看的一页 · 「代价和已知限制」原来说样例以后补，现在已经补了，改成说明类型是抄来的
- 2026-12-04 · 验收标准 · 验收 4 补上「类型测试确实在跑、测试配置没被改动」，因为已有两条点名「00 验收 4」的用例管的是这件事（澄清）；规矩和现有用例的对照表放在 log.md · b0276e2
- 2026-12-04 · 开放问题 · 去掉两条第 3 步已经定了的，加两条：依赖方向没有测试；两条规矩只有真库用例 · b0276e2
- 2026-12-04 · 接口 · 评审指出第 2 项写错：`rows` 的条目不拒绝不认识的键，改成按代码写；第 14 项补上三处运维依赖（澄清） · 5d2516f 的评审记录
- 2026-12-04 · 修订记录 · 更正：上面标 b0276e2 的「验收标准」「开放问题」两行，改动其实在 9a72399；同一个提交还删了「一直要成立的规矩」开头的一句「核对不上的挪进开放问题」，当时没记
- 2026-12-04 · 给你看的一页、开放问题 · owner 批准把范围从「不改任何代码」放到「可以补三条守卫测试，不动生产代码」，原话「都按推荐」，答的是评审 5d2516f 前 3 条 major 的处置（推荐项：补三条守卫测试）；去掉两条已解决的开放问题
- 2026-12-04 · 一直要成立的规矩 · owner 认可依赖方向那条按代码写成「server 可以依赖 core 和 connectors」，原话同上「都按推荐」（推荐项：认，按代码写）；这一条字面上比 ready 时宽
- 2026-12-04 · 开放问题 · 改 implemented 之前，把没解决的两条（README 列的五项怎么处理、545 条带旧 spec 编号的用例名）挪进总参考「以后再说」 · 28df511
