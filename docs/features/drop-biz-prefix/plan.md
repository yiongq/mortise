# drop-biz-prefix · plan

## 当前 / 需要你
当前：owner 2026-12-12 批了 ready。spec PR 只含文档，先合进 `main`；实现等它合了再从 `main` 另开分支，从步骤 4 做起。
需要你：合 spec PR（CI 绿后）。

## 步骤
- [x] 1. owner 确认档位、定 D1 到 D5；按选择改 spec（2026-12-12：heavy，D1 到 D5 全选 A）
- [x] 2. 挑刺评审（含安全、测试视角），带证据的发现修进 spec，记进 log.md；再做可测性试译，逐条处置
- [x] 3. owner 批 ready；只含文档的 spec PR 先合进 `main`，实现另开分支
- [ ] 4. 改名之前，在旧代码上单独一笔提交到 `tests/fixtures/drop-biz-prefix/`：验收 2 列的各项权限和策略的原样快照（名字不换），和一份带记录、时间戳回执的原样审计导出文件；评审在这笔提交上重拍一次，要一致
- [ ] 5. 加 `packages/core/src/legacy-names.ts`；先写验收 1 到 8、10 的测试（用例名带「drop-biz-prefix 验收 N」，旧名从 `legacy-names.ts` 取），确认是红的
- [ ] 6. 改名：迁移、建角色脚本、`migrate.ts`（含旧库检查）、`packages/core/test/postgres.ts` → `installForTest`、`database-role.ts`、`token.ts`、`web-security.ts`、`audit-export.ts`，再改演示目录、`compose.demo.yaml`、`.env.example`、测试（00 页头的 `Changed by` 起草时已加）；同一个 PR 改 `docs/architecture/overview.md`、`docs/ops/runbook.md`（加改名后重建库的步骤）
- [ ] 7. 跑 `pnpm check`、`pnpm test:pg`、`python3 .sdd/spec-check.py`；`pnpm test:oauth`、`pnpm test:browser`（CI 不跑，要起 Casdoor 和浏览器，先问 owner）；收尾时用 `--index` 重新生成 `docs/README.md`，改掉总参考「以后再说」里写旧名的条目；新上下文里按 heavy 多视角评审。不碰 feishu-approval 的 log.md
- [ ] 8. 准备走查：带 owner 看全新演示环境的一键闭环（验收 9，要起 Docker 和 Casdoor，先问 owner），和浏览器里的新 Cookie 名；其余场景都有自动测试守着，agent 先自己走通一遍
- [ ] 9. owner 验收 → 改 Status

## 交接
2026-12-12：owner 批了 ready（「drop-biz-prefix 改 ready，推上去开 PR」）。spec 分支 `claude/spec-drop-biz-prefix` 推上去开了草稿 PR；README、NOTICE 的改动在另一个分支 `claude/readme-source`、另一个 PR。半成品：无。下一步：spec PR 合进 `main` 后，实现从 `main` 另开分支，先做步骤 4（在旧代码上拍原样快照和导出夹具）。部署 spec 的 PR 也改了总参考，可能冲突，等其中一个合了再处理。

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
