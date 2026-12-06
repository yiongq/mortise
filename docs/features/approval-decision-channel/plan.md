# approval-decision-channel · plan
## 当前 / 需要你
当前：spec 是 draft，挑刺评审和可测性试译已做、处置记在 log.md；等 owner 定 D1、D2 并批 ready。实现要等 feishu-approval 的实现（草稿 PR 18）合进 `main` 后，从 `main` 另开分支。
需要你：读 spec 开头的「给你看的一页」和 decisions.md 的 D1、D2；回一句点名这份 spec 的话，比如「approval-decision-channel 按推荐，改 ready」；顺带说一句仓库外有没有在调 REST 决定接口。
## 步骤
- [ ] 1. 写复现的失败测试：P1 的三条路（REST 加调用者令牌、只带平台凭证的服务账号、令牌登录后提交）都还能批，用例名带「复现」和验收号（验收 1、2、6）
- [ ] 2. 去掉 `POST /api/v1/approvals/{id}/decision` 路由（验收 1、2、3、4）
- [ ] 3. 审批页：认出两种会话；令牌会话详情页去掉表单、换提示，提交入口先拒（验收 5、6、7、8）
- [ ] 4. 演示闭环改成运维脚本批；改调 REST 决定接口的旧测试，每条在 log.md 记「测试改动」（验收 10）
  - [ ] 4.1 `packages/server/demo/smoke.mjs`、`tests/server/demo.pg.test.ts`
  - [ ] 4.2 `tests/server/http.test.ts`「02 验收 9」、`tests/server/request-isolation.pg.test.ts`、`tests/server/oauth-mcp.pg.test.ts` 里调决定接口的断言
- [ ] 5. 仓库守卫测试和飞书回调回归（验收 9、11）
- [ ] 6. 同一个 PR 里改文档：overview「信任边界」和「数据流」、README 接口表、运维手册（spec「接口」第 5 节）
- [ ] 7. 跑 `pnpm check`、`pnpm test:pg`、`python3 .sdd/spec-check.py`；多视角评审
- [ ] 8. 真模型走查（验收 12，跑之前问 owner）
- [ ] 9. 准备走查：带 owner 走验收 5、6、8、12；确认 5、6、8 有自动测试守着，自己先录一遍
- [ ] 10. owner 验收 → 改 Status
## 交接
2026-12-06 起草会话：spec、plan、decisions、evidence 写好，探针 P1 跑过（程序和输出在 `research/`）。下一个会话先看 owner 对 D1、D2 的回答；选了 B、C 或 D 要重写「接口」和验收。动手前确认 PR 18 已合进 `main`。
## Open
- 仓库外有没有在调 REST 决定接口：批 ready 时问 owner。
- 和 feishu-approval 的先后：PR 18 合进 `main` 后才开实现分支；PR 18 要是改了 `approval(c, "decide")` 或审批页提交入口，开工前重读并按需改「接口」第 1、2 节。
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
