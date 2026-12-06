# approval-decision-channel · plan
## 当前 / 需要你
当前：spec 已批 ready（2026-12-06），挑刺评审、可测性试译、独立评审已做，处置记在 log.md；D1 到 D3 owner 已按推荐定（2026-12-06），P4 之后 D3 又确认选 A，D1 也再次确认保持 A；之后补了 D4、D5（对话里叫 E1、E2），owner 都选 A（2026-12-06）；feishu-approval 的实现（PR 18）已合进 `main`（c5f23aa9），批 ready 后实现从 `main` 另开分支。
需要你：复审通过后合 spec PR yiongq/mortise#22（只改文档）；合进去之后，实现从 `main` 另开分支，从步骤 1 起。
## 步骤
- [ ] 1. 写复现的失败测试：P1 的三条路和 P2 的「访问令牌走完公司登录」都还能批，用例名带「复现」和验收号（验收 1、2、6、14）
- [ ] 2. 去掉 `POST /api/v1/approvals/{id}/decision` 路由和它的日志标签（验收 1、2、3、4）
- [ ] 3. 审批页：认出两种会话；令牌会话详情页去掉表单、换提示，提交入口先拒（验收 5、6、7、8）
- [ ] 4. 公司账号登录的回调核 `auth_time`；夹具能单独控制 `auth_time`；演示 Casdoor 配置的守卫（验收 13、14、15）
- [ ] 5. 启动检查：`pageOnly` 的工具在没有公司账号登录的租户里也会起单时，serve 起不来（验收 16）
- [ ] 6. 演示闭环改用 `approve-as-operator.mjs` 批；改受影响的旧测试，每条在 log.md 记「测试改动」（验收 10）
  - [ ] 6.1 `packages/server/demo/smoke.mjs`、`tests/server/demo.pg.test.ts`
  - [ ] 6.2 调 REST 决定接口的：`tests/server/http.test.ts`、`request-isolation.pg.test.ts`、`oauth-mcp.pg.test.ts`
  - [ ] 6.3 用令牌会话批单的：`tests/server/web-routes.test.ts`、`web-routes.pg.test.ts`、`web-auth.test.ts`、`tests/browser/security.spec.ts`、`workflow.spec.ts`、`casdoor.oauth.test.ts` 里涉及的用例，改用 `tests/server/oidc-fixture.ts` 的公司会话；`tests/server/oauth-web.test.ts`「12 验收 15: 成功时先撤旧会话…」改给新鲜的 `auth_time`
- [ ] 7. 仓库守卫测试和飞书回调回归（验收 9、11）
- [ ] 8. 同一个 PR 里改文档：overview「信任边界」和「数据流」、README 接口表、运维手册（spec「接口」第 6 节）
- [ ] 9. 跑 `pnpm check`、`pnpm test:pg`、`pnpm test:oauth`、`python3 .sdd/spec-check.py`；多视角评审
- [ ] 10. 真模型走查（验收 12，跑之前问 owner）
- [ ] 11. 准备走查：带 owner 走验收 5、6、8、12、14；确认 5、6、8、14 有自动测试守着，自己先录一遍
- [ ] 12. owner 验收 → 改 Status
## 交接
2026-12-06 起草会话：spec、plan、decisions、evidence 写好，探针 P1 到 P3 跑过（程序和输出在 `research/`），挑刺评审和可测性试译的处置在 log.md。下一个会话先看 owner 对 D1 到 D3 的回答；没按推荐选的，要重写「接口」和验收。PR 18 已合进 `main`（c5f23aa9），spec 的代码位置已对过。
## Open
- 没配公司账号登录也没配飞书审批、却会起单的调用者令牌租户，写操作会卡到过期：启动要不要也报错（扩大第 7 节的检查，新增机制），等 owner 定；不定就照现在的「不报警、写进运维手册」。
- maintenance-workorder 的跑法（主管在审批页批）在本 spec 实现后要改成在飞书批：请做那份的会话改 spec、记修订记录。
## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | approval-decision-channel 验收 1: 复现 REST 决定接口加调用者令牌批不了 | test | — |
| 2 | 集成 | approval-decision-channel 验收 2: 复现 服务账号只凭平台凭证批不了 | test | — |
| 3 | 集成 | approval-decision-channel 验收 3: OAuth 令牌和无凭证都是 404 | test | — |
| 4 | 集成 | approval-decision-channel 验收 4: 审批单只读接口照旧 | test | — |
| 5 | 集成 | approval-decision-channel 验收 5: 令牌会话详情页只读并提示 | test | — |
| 6 | 集成 | approval-decision-channel 验收 6: 复现 令牌会话提交被拒且单子不变 | test | — |
| 7 | 集成 | approval-decision-channel 验收 7: 升级前的令牌会话也只读 | test:pg | — |
| 8 | 集成 | approval-decision-channel 验收 8: 公司账号会话照旧能批且核心规则不变 | test | — |
| 9 | 集成 | approval-decision-channel 验收 9: 飞书回调照旧能批 | test | — |
| 10 | 集成 | approval-decision-channel 验收 10: 演示闭环改用运维脚本批 | test:pg | — |
| 11 | 单元 | approval-decision-channel 验收 11: 只有两处调 decide 且 MCP 无决定工具 | test | — |
| 12 | live | （live）（人工） | — | — |
| 13 | 单元 | approval-decision-channel 验收 13: 身份令牌没有新鲜 auth_time 时登录失败 | test | — |
| 14 | 集成 | approval-decision-channel 验收 14: 复现 真 Casdoor 上访问令牌走不完公司登录 | test:oauth | — |
| 15 | 单元 | approval-decision-channel 验收 15: 演示 Casdoor 不开设备码授权和设备登录 | test | — |
| 16 | 集成 | approval-decision-channel 验收 16: pageOnly 碰上没有公司账号登录的租户时起不来 | test | — |
