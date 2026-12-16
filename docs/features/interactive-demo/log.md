# interactive-demo · log

## 实施 · 2026-12-16

- 基线 d3a67e9d，已核对本地分支及远端合并记录，原有变更 #59、#60 已合入，主线检查通过。此分支尚无 PR 或 CI。
- owner 确认 heavy 起草范围和两单展示边界，授权本轮本机隔离试跑与复测。未批准状态变更。
- 已完成基线核实和时序推演，结果见 evidence.md 的 P1、P2。没有新功能验收结论。

## 挑刺评审 · 2026-12-16 · 审过 d2deb755

结论：新上下文独立评审发现 3 项 major 和 1 项建议，未发现有证据的 blocker。已逐项核实并修订。
突变：无（审 spec）
怎么复跑：见 research/ordering.md。原 648 种排列外，补跑到期和新单处理 18 种排列，通过。
- major · 验收 1、2、10、11 · `packages/server/demo/oauth-test.sh` 在测试前已占用登录端口。完整演示移到独占端口的浏览器门禁，旧自动演示另跑，装配单测保留。
- major · 验收 6 · `tests/core/governance.approval.test.ts` 的「01 验收 7」证明执行前过期会另起单。写明新单按普通审批处理，不进演示、不补写。
- major · 验收 2、7、12 · `packages/server/src/web-views.ts` 的 `renderApprovalDetail` 会提示手动重试。演示详情替换冲突指示，验收查整页。
- 建议 · 验收 8 · 增加同租户另一位主管真实提交的反例，单独检查批准后的再次调用次数。
