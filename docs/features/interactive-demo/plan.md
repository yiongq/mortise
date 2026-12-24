# interactive-demo · plan

## 当前 / 需要你
当前：2026-12-24 owner 选了先合这份再做 page-polish。实现合进了最新 `main` 的分支 `claude/interactive-demo-merge`，冲突已解，四套门禁和独立评审通过，按 owner「门禁和评审都过了就推送开 PR」推送。规格仍为 ready。
需要你：
- 按 README.zh-CN.md「在浏览器里自己审批」现场走查。批准练习单后重试，核对仍只有 1 行和四步时间线，另做两张预置单的一批一拒、回看并清理。验收后由你决定状态。
- PR 改了浏览器测试的配置，不开自动合并，由你合。
- 知道一下：这份的评审记录超过三轮，多出来的几轮是分块评审和这次合并。

## 步骤
- [x] 1. 核实既有演示、公司登录、审批和审计，确认两张样例的可见范围，起草规格和验收矩阵。
- [x] 2. 挑刺评审、可测性试译、修订和检查。
- [x] 3a. owner 点名批准 ready。
- [x] 3b. 规格文档 PR 合入 main。
- [x] 4. 从最新 main 单开 worktree，接入隔离启动、真实登录、两单起单和清理（验收 1、2、10、11）。浏览器整轮串行，给构建留足超时，不能和占用同一端口的 test:oauth 共跑。
- [x] 5. 接好审批后原请求再提交、逐单查询与结果回看，验证权限和并发（验收 3–9）。
- [x] 6. 更新中英文入口，干净源码复测，跑项目门禁、独立评审与修复。
- [x] 6a. 给待批样例补充表单时效和重新打开入口，用独立自动演示生成离线结果页（验收 13、14）。
- [x] 7. 准备走查（验收 1–14，浏览器现场一批一拒，清理，独立运行自动演示看报告）。
- [x] 7a. 从演示台发起、审批、查看真实写入，指定练习单重试一次，核实脱敏时间线。
- [x] 7b. 更新文档，隔离试跑、回归检查和独立评审。
- [x] 7c. 合进 #63 到 #66 之后的 `main`，解冲突、重跑全部门禁、评审合并
- [ ] 8. owner 验收 → 改 Status

## 交接
2026-12-24 · `claude/interactive-demo-merge` 从 f696ea08 起，合入 `codex/demo-console`（a467b4f3）。冲突在 http.ts、web-routes.ts、web-views.ts，两边的功能都保留；页面开关从三个布尔参数改成带名字的一组。CI 不跑浏览器和真实登录两套，本机结果见 log。隔离环境用完已清理，没调线上和飞书。

## Open
（无）

## 验收矩阵
| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | e2e | interactive-demo 验收 1: 从干净源码启动且不输出密码 | test:browser | M1 |
| 2 | e2e | interactive-demo 验收 2: 主管登录看到两条待批 | test:browser | M2 |
| 3 | 集成 | interactive-demo 验收 3: 批准后只写原发起人的一行 | test:pg | M3 |
| 4 | 集成 | interactive-demo 验收 4: 拒绝不再调用也不写入 | test:pg | M4 |
| 5 | 集成 | interactive-demo 验收 5: 一批一拒回看逐单真实审计 | test:pg | M5 |
| 6 | 集成 | interactive-demo 验收 6: 竞争决定刷新和过期不多写 | test:pg | M6 |
| 7 | 集成 | interactive-demo 验收 7: 决定与写入分别核实及读失败恢复 | test:pg | M7 |
| 8 | 集成 | interactive-demo 验收 8: 会话和本轮样例共同限制展示 | test:pg | M8 |
| 9 | 集成 | interactive-demo 验收 9: 审批拒绝条件和角色权限不变 | test:pg | M9 |
| 10 | 单元 | interactive-demo 验收 10: 普通入口不启用且错误配置拒绝启动 | test | M10 |
| 10 | e2e | interactive-demo 验收 10: 旧 OAuth 演示和自动演示独立通过 | test:browser | — |
| 11 | 单元 | interactive-demo 验收 11: 启动被打断时回收，清理失败保留可重试命令 | test | M11 |
| 11 | e2e | interactive-demo 验收 11: 清理只涉及本轮且可重开 | test:browser | — |
| 12 | 你用 | （人工） | — | — |
| 13 | 集成 | interactive-demo 验收 13 复现: 表单过期无副作用，重新打开后只写一行 | test:pg | M12 |
| 13 | 集成 | interactive-demo 验收 13: 来源错误只对演示入口提示恢复，链接只含合法单号 | test:pg | — |
| 14 | 单元 | interactive-demo 验收 14: 自动演示报告只接受核实过的字段 | test | M13 |
| 14 | e2e | interactive-demo 验收 14: 离线打开本轮自动演示报告 | test:browser | — |
| 15 | e2e | interactive-demo 验收 15: 主管发起练习、批准、重试并回看四步时间线 | test:browser | — |
| 15 | 集成 | interactive-demo 验收 15、17: 拒绝练习单只留发起和拒绝，待批与拒绝都不能重试 | test:pg | M14 |
| 16 | 集成 | interactive-demo 验收 16: 并发发起和重试各调用一次，只展示本次真实重放 | test:pg | M15 |
| 17 | 集成 | interactive-demo 验收 17: 两个新增入口复核公司主管、来源、表单路径、参数和时效 | test:pg | M16 |
