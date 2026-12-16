# interactive-demo · plan

## 当前 / 需要你
当前：2026-12-16 已批准 ready。步骤 3 等待规格文档合入 main。尚未实现。
需要你：检查通过后合入规格文档 PR。自动演示快捷入口另有独立 PR，验收 10 需要它。

## 步骤
- [x] 1. 核实既有演示、公司登录、审批和审计，确认两张样例的可见范围，起草规格和验收矩阵。
- [x] 2. 挑刺评审、可测性试译、修订和检查。
- [x] 3a. owner 点名批准 ready。
- [ ] 3b. 规格文档 PR 合入 main。
- [ ] 4. 从最新 main 单开 worktree，接入隔离启动、真实登录、两单起单和清理（验收 1、2、10、11）。浏览器整轮串行，给构建留足超时，不能和占用同一端口的 test:oauth 共跑。
- [ ] 5. 接好审批后原请求再提交、逐单查询与结果回看，验证权限和并发（验收 3–9）。
- [ ] 6. 更新中英文入口，干净源码复测，跑项目门禁、独立评审与修复。
- [ ] 7. 准备走查（验收 1–12，浏览器现场一批一拒，清理）。
- [ ] 8. owner 验收 → 改 Status

## 交接
2026-12-16 · codex/interactive-demo-spec 基于 d3a67e9d，仅文档。owner 已批准 ready 和两个分支分别推送开草稿 PR，合入后从更新的 main 新建独立实现 worktree。验收 1–12 按 heavy 现场走查，未验收。现有测试结果见 log.md，勿当作新功能通过。自动演示快捷入口在独立的 codex/local-quickstart（38ed0aa8），实现前核实合入状态。隔离试跑和复测已获准，用完清理，不调飞书或线上服务。

## Open
（无）

## 验收矩阵
| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | e2e | interactive-demo 验收 1: 从干净源码启动且不输出密码 | test:browser | — |
| 2 | e2e | interactive-demo 验收 2: 主管登录看到两条待批 | test:browser | — |
| 3 | 集成 | interactive-demo 验收 3: 批准后只写原发起人的一行 | test:pg | — |
| 4 | 集成 | interactive-demo 验收 4: 拒绝不再调用也不写入 | test:pg | — |
| 5 | 集成 | interactive-demo 验收 5: 一批一拒回看逐单真实审计 | test:pg | — |
| 6 | 集成 | interactive-demo 验收 6: 竞争决定刷新和过期不多写 | test:pg | — |
| 7 | 集成 | interactive-demo 验收 7: 决定与写入分别核实及读失败恢复 | test:pg | — |
| 8 | 集成 | interactive-demo 验收 8: 会话和本轮样例共同限制展示 | test:pg | — |
| 9 | 集成 | interactive-demo 验收 9: 审批拒绝条件和角色权限不变 | test:pg | — |
| 10 | 集成 | interactive-demo 验收 10: 普通入口不启用且错误配置拒绝启动 | test | — |
| 10 | e2e | interactive-demo 验收 10: 旧 OAuth 演示和自动演示独立通过 | test:browser | — |
| 11 | e2e | interactive-demo 验收 11: 清理只涉及本轮且可重开 | test:browser | — |
| 12 | 你用 | （人工） | — | — |
