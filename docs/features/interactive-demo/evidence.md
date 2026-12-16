# interactive-demo · 依据

## 事实

### E1 · 已有本地环境和登录

结论：现有演示能生成本地登录配置和合成账号，demo-org 的 approver 映射到 reviewer。会话主体由签发方和 subject 生成，不能拿显示名或字符串 mgr-a 直接比较。实现时须用本轮合成用户的实际 subject 验证绑定，无法核实就停止启动。
一手来源：`packages/server/demo/oauth-demo.mjs` → `writeServeConfig`，`packages/server/demo/casdoor.mjs` → `writeKeys`，`packages/server/src/token.ts` → `casdoorPrincipal`，`tests/server/casdoor.oauth.test.ts` → `approveInBrowser`。
核查：2026-12-16 读 d3a67e9d 和基线测试。旧测试用的是测试回调配置，新命令的实际地址需另验。
什么时候重核：更换登录镜像、账号模板或登录映射时。

### E2 · 决定与执行分开

结论：列表只查待批，详情可逐单查询。原提交入口已校验公司登录、表单和来源，核心区分本次已决定和未生效。批准后需要原请求再次调用才会写入。拒绝无需再调用。
一手来源：`packages/server/src/web-routes.ts` → `createWebRoutes`，`packages/core/src/approvals.ts` → `createApprovalDesk`、`approvalGate`，`packages/core/src/governance.ts` → `createGovernance`。
核查：2026-12-16 读 d3a67e9d。决定提交与再次调用是两次事务，审批成功不能用作写入证明。
什么时候重核：调整审批消费、时效或重试规则时。

### E3 · 写入和审计可校对

结论：演示主管没有业务工具。写入行包括合成私有字段，不能把原始行返回给主管。调用和决定事件都能关联单号，但前者的发起人字段是 user_id，后者是 initiator_id。需按租户与单号过滤并按数值序号排序。
一手来源：`packages/server/src/systems.ts` → `demoBinding`，`packages/connectors/src/demo.ts` → `createDemoConnector`，`packages/core/src/call-audit.ts` → `callAuditEvent`，`packages/core/src/approvals.ts` → `approvalDecisionEvent`。
核查：2026-12-16 读 d3a67e9d 及演示建表脚本 `packages/server/demo/install.sql` 中的 demo.records。
什么时候重核：审计格式、连接器或角色改变时。

## 探针

### P1 · 现有交互路径

如果真实登录和批准后同参再提交不能通过，先定位基线差异，再决定是否能复用。
2026-12-16 在临时 Postgres 和本机隔离容器跑 `python3 .sdd/spec-check.py --run test:oauth`，2 文件 24 例通过，无跳过。含真实浏览器登录、批准及原发起端再提交后仅写一行（12 验收 14）。已清理。未测新命令、回看或拒绝展示。

### P2 · 决定、刷新、到期和执行

按 research/ordering.md 中的命令枚举。如有未批准写入或多写，重定触发条件。2026-12-16 推演 648 个符合先后约束的排列，未决定和拒绝各 180 个均无写入，批准后过期未写和有效期内写入各 144 个。复审补充了调用前、调用中和提交后到期与新单处理的 18 种排列，均通过。模型不证明数据库行为。
