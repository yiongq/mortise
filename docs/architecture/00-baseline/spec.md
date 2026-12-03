# 00 · baseline

Status: ready
Tier: standard — 记的是别处要依赖的格式（接口、数据库表、导出文件、配置）
Phase: 0
Approved: ready · 2026-12-04 · 「00 改 ready」· 对话

## 给你看的一页
做什么：记下这个项目现在的样子，和已经被别处依赖的格式；不提新设计
你会看到：一份清单，列出技能、客户端和运维会依赖的每一种格式，各自在代码的哪里；外加一组现在就成立的规矩，每条都对得上已有的测试
不做：改任何代码，提任何新设计
代价和已知限制：只写现状，可能和实际有出入，请 owner 看哪里写错了。下面「接口」只列了格式的名字和出处，具体样例要等批了之后在第 1、2 步对着代码补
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
现在只列出格式和出处，样例在 plan 第 2 步补进来。

```text
1. 核心的公开入口（server 和 connectors 依赖它）
   实现位置：packages/core/src/index.ts → createGovernance、GovernanceOptions、loadRbacConfig、
            IdempotencyConflictError、ApprovalDesk、exportAudit、verifyAuditExport、
            createOutboxWorker、createAnchorer、createWebSessionStore、createFailedDeliveryReader
   实现位置：packages/core/src/types.ts → Principal、ToolSpec、ToolCall、ToolResult、Tx、Connector、
            OutboxDelivery、DeliveryOutcome、Governance

2. 数据库表（biz 模式）和角色
   biz.approvals、biz.idempotency_records、biz.outbox、biz.outbox_attempts、
   biz.audit_records、biz.audit_heads、biz.audit_anchors、biz.web_sessions
   实现位置：packages/core/migrations/0001_init.sql、0002_web_sessions.sql
   实现位置：packages/core/sql/bootstrap-roles.sql

3. HTTP 接口
   POST /api/v1/tools/{tool}
   GET  /api/v1/approvals/{id}、POST /api/v1/approvals/{id}/decision
   GET  /api/openapi-3.1.json、/api/openapi-3.0.json
   GET  /health/live、/health/ready
   GET  /.well-known/oauth-protected-resource
   实现位置：packages/server/src/http.ts → createHttpApp
   实现位置：packages/server/src/openapi.ts → buildOpenApi

4. MCP 端点 /mcp
   实现位置：packages/server/src/http.ts → createHttpApp
   实现位置：packages/server/src/mcp-auth.ts

5. 调用者令牌里的声明
   urn:mortise:tenant、urn:mortise:role、urn:mortise:roles
   实现位置：packages/server/src/token.ts → TENANT_CLAIM、ROLE_CLAIM、ROLES_CLAIM、ActorClaims

6. 服务和后台进程的配置
   环境变量名见 .env.example
   实现位置：packages/server/src/config.ts → RequestConfig、parseRequestConfig
   实现位置：packages/server/src/runtime-config.ts → ServeRuntimeConfig、WorkerRuntimeConfig

7. 审计导出文件（JSONL）
   实现位置：packages/core/src/audit-export.ts → exportAudit、verifyAuditExport、VerifyResult

8. 网页会话 Cookie
   实现位置：packages/server/src/web-auth.ts
```

## 一直要成立的规矩
下面几条来自 README 的项目说明，每条对应哪个测试在 plan 第 3 步核对；核对不上的挪进「开放问题」。

- 读写企业系统的调用都经过核心，按调用者本人的权限判定。
- 写操作在需要审批时，没有获准的审批单就不执行。
- 同样的写请求只执行一次，重放返回第一次的结果。
- 每一步都追加进签名的审计链，导出后能离线校验。
- 包之间的依赖方向只能是 server → connectors → core。

## 验收标准
验收 2 和验收 4 的编号沿用了原仓库的旧编号：搬过来的测试里已有 11 条用例名写着「00 验收 2」「00 验收 4」，内容正好是这两条，所以不改测试名。

1. 每一个被别处依赖的格式，现有代码都能读出「接口」里给的样例（人工）
2. `tests/` 下各包的测试都在 vitest 的发现范围内，隔离目录被排除
3. `pnpm test` 和 `pnpm test:pg` 在沙箱外全部通过（人工）
4. 核心的契约类型（`ToolResult`、`Principal`、`ToolSpec`、`ToolCall`、`Connector`、`Governance`）、包的公开入口和 core 的依赖边界，与「接口」第 1 项一致
5. 「一直要成立的规矩」每一条都指到一个现有的测试，这些测试在报告里是通过的（人工）

## 开放问题
- 数据流的细节是从原仓库的架构总览摘来的，还没逐条对过本仓库的代码。什么时候定：plan 第 1 步盘点时。
- README「搬迁时暂时拿掉的东西」列的五项（分层守卫测试、提交钩子和 CI、Python 检查、`biz_importer` 角色、登录部分的独立评审）这份不处理。什么时候定：owner 定它们各自写成哪份 spec，或者记进总参考的「以后再说」。
- 数据库角色 `biz_importer` 还在 `packages/core/sql/bootstrap-roles.sql` 里，对应的导入器已经不在。它算不算「现状的格式」要不要记进接口，凭 owner 一句话定。

- 搬过来的测试里有 545 条用例名带着原仓库的 spec 编号（01、02、03、04、12 的「验收 N」）。本仓库以后的 spec 如果用到这几个编号，这些用例会被当成在点名新 spec 的验收，检查会拦。两条路：新 spec 避开这几个编号，或者先把这些用例名改掉。什么时候定：写第一份新 spec 之前，owner 定。

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
