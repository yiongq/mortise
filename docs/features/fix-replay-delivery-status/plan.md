# fix-replay-delivery-status · plan

## 当前 / 需要你
当前：spec 起草完，还是 draft，没写代码。
需要你：一是确认档位 standard（理由：修的是核心里防重重放返回的投递状态，技能和客户端都在用；不动权限判定、凭据和表结构）；二是回决策卡 D1（decisions.md，推荐 A：再调时现查发件箱）；三是读 spec 开头的「给你看的一页」，没问题就回一句「fix-replay-delivery-status 改 ready」。

## 步骤
- [x] 1. 读代码确认根因，起草 spec、plan、决策卡
- [ ] 2. owner 确认档位、回 D1、批 ready
- [ ] 3. 先写复现测试（验收 1，用例名带「fix-replay-delivery-status 验收 1」和「复现」），看它红
- [ ] 4. 实现：`packages/core/src/governance.ts` → `lookupWrite` 重放时现查发件箱；补验收 2 到 7 的测试
- [ ] 5. 跑项目的检查和 `python3 .sdd/spec-check.py`；碰数据库，另跑 `pnpm test:pg`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 6. 准备走查：带 owner 看一个场景，确认有自动测试守着。本机起服务，让一笔写入的投递当场失败、后台随后投成，用同一个防重值再调，看到状态从「排队中」变成「已投递」并带回执（验收 1）。agent 先自己开着录制走通一遍
- [ ] 7. owner 验收 → 改 Status

## 交接
2026-12-06：步骤 1 做完。根因：投递状态只在执行后当场投递那一次写进防重记录，后台进程投递不回写，重放照存的返回（见 spec「外部依据」）。这个问题是保养工单那份 spec 的评审发现的，owner 定了「记下，另开 spec」。代码没动。下一步：等 owner 回 D1、批 ready。

## Open
（无）
