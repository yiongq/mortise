# drop-biz-prefix · evidence

这里放这份 spec 依赖的事实。E1 到 E5 来自本仓库代码（2026-12-12，提交 8603010b 上读的），E6 来自 PostgreSQL 文档。旧名的全量清单（2026-12-12，`git grep -i biz`：150 个文件、约 1200 行）不进仓库，实现时重新搜一遍为准。

## 事实

### E1 · 迁移运行器把模式名、角色名写死，还校验已执行迁移的摘要
`packages/core/src/migrate.ts` → `migrate`：要求 `current_user` 是 `biz_owner`；用 `to_regclass('biz.schema_migrations')` 判断记录表在不在，表由运行器自己建；已执行过的迁移文件，SHA-256 变了就报 `applied migration checksum changed`。所以原地改 0001 到 0003 以后，旧库不能接着迁。
什么时候重核：这份开工前；改 `migrate.ts` 的别的 spec 合进来时。

### E2 · 签名和哈希的输入里没有 `biz`，只有令牌头例外
`packages/core/src/audit-chain.ts` → `appendAudit`：哈希是事件规范化 JSON 的 SHA-256，起点 `GENESIS` 是 64 个 0，事件里没有模式名或格式名。`packages/server/src/web-security.ts` 的登录和表单令牌（`issueMacToken`）HMAC 的输入是用途、来源、租户、会话摘要、路径这些字段加过期时间和随机数，不含 Cookie 名。`packages/core/src/audit-export.ts` → 导出头 `{"format":"biz-audit/1",…}` 不进哈希也不签名，只被校验时按字面比对。例外是调用者令牌：JWT 头（含 `typ: "biz-actor+jwt"`）在签名范围里，`packages/server/src/token.ts` 校验时按字面比对 `typ`，签发时写死同一个值；令牌最长 3600 秒。
所以：改名后旧的审计记录内容照样能验（只是导出头的名字变了），旧令牌一定失效。
什么时候重核：这份开工前。

### E3 · 跨租户的行级策略按角色名挂
`packages/core/migrations/0001_init.sql`：`outbox`、`audit_heads`、`audit_anchors` 上有 `USING (true)` 的策略，只挂给 `biz_worker`；`biz_app` 只有按 `app.tenant_id` 过滤的 `tenant` 策略。`packages/server/src/database-role.ts` → `assertDatabaseRole` 启动时按角色名核对 `web_sessions` 的属主和策略。改名时把一条 `USING (true)` 的策略挂错角色，就是跨租户读。这是这份定成 heavy、要有权限快照验收（验收 2）的原因。
什么时候重核：这份开工前；加新表或新策略的 spec 合进来时。

### E4 · `biz_importer` 没有表权限，也没人用它连库
`packages/core/sql/bootstrap-roles.sql`：注释写着它是早期项目「工厂交期」的受控导入器；只拿到 `GRANT USAGE ON SCHEMA biz`。除了建角色脚本，只有 `packages/core/test/postgres.ts` 和 `tests/core/install.pg.test.ts` 提到它。
什么时候重核：这份开工前。

### E5 · 演示环境每次都是新库，Casdoor 的名字来自模板
`packages/server/demo/setup.mjs` 每次随机起一个 compose 项目名（`biz02a` + 8 位十六进制），`packages/server/demo/compose-command.mjs` 用正则认这个名字；库名 `biz_demo` 在 `compose.demo.yaml`。Casdoor 的应用名、`clientId`、OAuth 范围都在 `packages/server/demo/casdoor/init-data.template.json` 和 `oauth.template.json`，服务代码里没有写死 `biz.mcp`。
什么时候重核：这份开工前。

### E6 · Postgres 的角色是整个实例共有的；MD5 密码在角色改名时会被清掉
PostgreSQL 文档「Database Roles」：角色在整个数据库集群（实例）范围内全局有效，不属于某一个库（https://www.postgresql.org/docs/current/user-manag.html）。「ALTER ROLE」：MD5 加密的密码用角色名做盐，所以角色改名会清掉 MD5 密码（https://www.postgresql.org/docs/current/sql-alterrole.html）。这两句是按记忆引的文档原意，起草时没有重新打开这两页核对。第一句 D3 选 A 也要靠它：只删库会留下旧角色，所以升级步骤要删角色、迁移运行器也要查旧角色；开工前打开原文核对一次。第二句只在改角色名时用得上，这份不改角色名（删了重建）。
什么时候重核：这份开工前；升级 Postgres 大版本时。

## 探针
（无。D3 选了 A，不改模式名和角色名，用不着实测改名的行为。）
