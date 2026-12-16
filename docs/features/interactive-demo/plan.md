# interactive-demo · plan

## 当前 / 需要你
当前：#61、#62 已合入 main。独立分支 codex/interactive-demo 已实现两张样例的审批、写入核对和审计回看。本轮只做本地验证，规格仍为 ready。
需要你：按验收 1–12 现场走查并逐项确认。验收 12 请按 README 从启动操作到清理。
授权：本机隔离容器、合成账号和浏览器 · 本轮试跑与复测结束清理 · 「允许本轮隔离试跑和复测」

## 步骤
- [x] 1. 核实既有演示、公司登录、审批和审计，确认两张样例的可见范围，起草规格和验收矩阵。
- [x] 2. 挑刺评审、可测性试译、修订和检查。
- [x] 3a. owner 点名批准 ready。
- [x] 3b. 规格文档 PR 合入 main。
- [x] 4. 从最新 main 单开 worktree，接入隔离启动、真实登录、两单起单和清理（验收 1、2、10、11）。浏览器整轮串行，给构建留足超时，不能和占用同一端口的 test:oauth 共跑。
- [x] 5. 接好审批后原请求再提交、逐单查询与结果回看，验证权限和并发（验收 3–9）。
- [x] 6. 更新中英文入口，干净源码复测，跑项目门禁、独立评审与修复。
- [x] 7. 准备走查（验收 1–12，浏览器现场一批一拒，清理）。
- [ ] 8. owner 验收 → 改 Status

## 交接
2026-12-16 · 实现从 ef52a57e 起，原主工作树未改。#61、#62 和各自合入提交检查通过。实现尚未推送，未开 PR，CI 的旧代码验证和三组突变重放待核实。本地验证见 log.md，尚无 owner 验收结论。现场用干净源码运行 `pnpm demo:web`，按 README 在浏览器一批一拒并回看，最后执行终端给出的 `node packages/server/demo/oauth-demo.mjs down <演示目录>`。勿录入临时密码，不调飞书或线上服务。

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
