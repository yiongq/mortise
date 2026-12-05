# fix-replay-delivery-status · plan

## 当前 / 需要你
当前：只剩 owner 验收。实现、独立评审（复审通过，审过 4370f25）、走查（owner：「场景对」）都做完。分支 `delivery-status-spec` 只在本地，没推，没有 PR。
需要你：验收，点名说这份 spec 改 implemented；说要不要推送、开 PR。

## 步骤
- [x] 1. 读代码确认根因，起草 spec、plan、决策卡
- [x] 2. owner 确认档位、回 D1、批 ready
- [x] 3. 先写复现测试（验收 1，用例名带「fix-replay-delivery-status 验收 1」和「复现」），看它红
- [x] 4. 实现：`packages/core/src/governance.ts` → `lookupWrite` 重放时现查发件箱；补验收 2 到 7 的测试
- [x] 5. 跑项目的检查和 `python3 .sdd/spec-check.py`；碰数据库，另跑 `pnpm test:pg`；新上下文里独立评审，带证据的问题按细则分类处置
- [x] 6. 准备走查：带 owner 看一个场景，确认有自动测试守着。本机起服务，让一笔写入的投递当场失败、后台随后投成，用同一个防重值再调，看到状态从「排队中」变成「已投递」并带回执（验收 1）。agent 先自己开着录制走通一遍
- [ ] 7. owner 验收 → 改 Status

## 交接
2026-12-06：步骤 3 到 5 做完。实现在 803acac（`lookupWrite` 重放时在同一个只读事务里现查发件箱），第一轮评审不通过（两条 major 都是测试缺口），4370f25 只补测试，复审通过（记录在 log.md，d176a4e）。`pnpm check` 沙箱外全绿，`pnpm test:pg` 119 条全绿，`spec-check` 拦 0 条。测试用的 Postgres 容器已删，再跑 pg 测试要重新 `bash scripts/pg-test-up.sh`。保养工单那份 spec 已知道这份的正式名，合进 main 之前它不依赖这里的行为。步骤 6 走查做完，owner 说「场景对」。下一步：等 owner 验收；改 implemented 的提交里顺手补 Open 第 1 条。

## Open
- 改 implemented 的那个 PR 里，给 docs/architecture/overview.md「写调用」的「重放旧结果」补半句：`writes` 的投递状态是现查的（评审建议）。
- 用例「规矩 4」断言的是重放只发一句碰 `biz.outbox` 的 SQL、参数里带 outboxId；以后改成逐条查或 JOIN，它会误报成红，到时候改用例（复审建议，不影响结论）。
