# drop-biz-prefix · plan

## 当前 / 需要你
当前：spec、决策卡、evidence 起草完，停在决策卡；挑刺评审和可测性试译等卡定了再做。
需要你：确认档位（建议 heavy，理由见页头）；定 D1 到 D5（每张都标了推荐，D1、D3 选错难退），看一眼 decisions.md 里 6 项 agent 自定。定了以后再请你批 ready。

## 步骤
- [x] 1. owner 确认档位、定 D1 到 D5；按选择改 spec（2026-12-12：heavy，D1 到 D5 全选 A）
- [ ] 2. 挑刺评审（含安全、测试视角），带证据的发现修进 spec，记进 log.md；再做可测性试译，逐条处置
- [ ] 3. owner 批 ready；只含文档的 spec PR 先合进 `main`，实现另开分支
- [ ] 4. 改名之前：用旧代码在全新库上生成权限快照（授权、列授权、行级策略），名字照对照表换好，提交到测试旁边；记下验收 7 用的固定事件的哈希和签名
- [ ] 5. 先写验收 1 到 8、10 的测试（用例名带「drop-biz-prefix 验收 N」），确认是红的
- [ ] 6. 改名：迁移、建角色脚本、`migrate.ts`、`database-role.ts`、`token.ts`、`web-security.ts`、`audit-export.ts`，再改演示目录、`compose.demo.yaml`、`.env.example`、测试（00 页头的 `Changed by` 起草时已加）；同一个 PR 改 `docs/architecture/overview.md`、`docs/ops/runbook.md`（加改名后重建库的步骤）
- [ ] 7. 跑 `pnpm check`、`pnpm test:pg`、`python3 .sdd/spec-check.py`；收尾时用 `--index` 重新生成 `docs/README.md`；新上下文里按 heavy 多视角评审；在 feishu-approval 的 log.md 末尾追加撤销那几条带旧名的突变
- [ ] 8. 准备走查：带 owner 看全新演示环境的一键闭环（验收 9，要起 Docker 和 Casdoor，先问 owner），和浏览器里的新 Cookie 名；其余场景都有自动测试守着，agent 先自己走通一遍
- [ ] 9. owner 验收 → 改 Status

## 交接
2026-12-12：起草完 spec.md、decisions.md、evidence.md 和这份 plan，停在决策卡，等 owner 定档位和 D1 到 D5。同一分支上另有三笔只改文档的提交（README 中英文对齐、来源说法、README 一处小修），和这份无关；推送时建议分成两个 PR，因为 NOTICE 不是 .md，和这份放在一个 PR 里 spec-check 会按「不是只改文档」要评审记录。半成品：无。下一步：owner 回卡后按步骤 1 改 spec，再做步骤 2。

## Open
（无）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | drop-biz-prefix 验收 1: 全新库只有 mortise 模式和角色 | test:pg | — |
| 2 | 集成 | drop-biz-prefix 验收 2: 授权和行级策略等于改名前快照 | test:pg | — |
| 3 | 集成 | drop-biz-prefix 验收 3: 服务和后台进程只认各自的新角色 | test:pg | — |
| 4 | 单元 | drop-biz-prefix 验收 4: 只认 mortise-actor+jwt 令牌头 | test | — |
| 5 | 单元 | drop-biz-prefix 验收 5: Cookie 用新名且属性不变，旧名按没登录 | test | — |
| 6 | 单元 | drop-biz-prefix 验收 6: 导出头是 mortise-audit/1，旧头校验失败 | test | — |
| 7 | 单元 | drop-biz-prefix 验收 7: 审计哈希和签名不因改名变化 | test | — |
| 8 | 集成 | drop-biz-prefix 验收 8: 迁移运行器拒绝改名前的旧库 | test:pg | — |
| 9 | live | （live）演示一键闭环用新名字跑通 | — | — |
| 10 | 单元 | drop-biz-prefix 验收 10: 白名单外搜不到 biz | test | — |
