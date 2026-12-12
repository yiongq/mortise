# drop-biz-prefix · plan

## 当前 / 需要你
当前：在步骤 8。实现已由 yiongq/mortise#40 合进 `main`（e494768a）。走查了场景 1 到 3（验收 1、2、3、6、7、8、10），owner 逐个说对，记录在 log.md「验收 · 2026-12-12」。还差补验：验收 9 的演示闭环、验收 5 的 Cookie、验收 4 的旧令牌头，等 deploy-tunnel 修好镜像构建（去掉 `Dockerfile` 的 `COPY adapters`）。
需要你：现在没有。deploy-tunnel 修好镜像并合进 `main` 之后，看补验，再点名批 implemented。

## 步骤
- [x] 1. owner 确认档位、定 D1 到 D5；按选择改 spec（2026-12-12：heavy，D1 到 D5 全选 A）
- [x] 2. 挑刺评审（含安全、测试视角），带证据的发现修进 spec，记进 log.md；再做可测性试译，逐条处置
- [x] 3. owner 批 ready；只含文档的 spec PR 先合进 `main`，实现另开分支
- [x] 4. 改名之前，在旧代码上单独一笔提交到 `tests/fixtures/drop-biz-prefix/`：验收 2 列的各项权限和策略的原样快照（名字不换），和一份带记录、时间戳回执的原样审计导出文件；评审在这笔提交上重拍一次，要一致
- [x] 5. 加 `packages/core/src/legacy-names.ts`；先写验收 1 到 8、10 的测试（用例名带「drop-biz-prefix 验收 N」，旧名从 `legacy-names.ts` 取），确认是红的
- [x] 6. 改名：迁移、建角色脚本、`migrate.ts`（含旧库检查）、`packages/core/test/postgres.ts` → `installForTest`、`database-role.ts`、`token.ts`、`web-security.ts`、`audit-export.ts`，再改演示目录、`compose.demo.yaml`、`.env.example`、测试（00 页头的 `Changed by` 起草时已加）；同一个 PR 改 `docs/architecture/overview.md`、`docs/ops/runbook.md`（加改名后重建库的步骤）
- [x] 7. 跑 `pnpm check`、`pnpm test:pg`、`python3 .sdd/spec-check.py`；`pnpm test:oauth`、`pnpm test:browser`（CI 不跑，要起 Casdoor 和浏览器，先问 owner）；收尾时用 `--index` 重新生成 `docs/README.md`，改掉总参考「以后再说」里写旧名的条目；新上下文里按 heavy 多视角评审。不碰 feishu-approval 的 log.md
- [ ] 8. 准备走查：带 owner 看全新演示环境的一键闭环（验收 9，要起 Docker 和 Casdoor，先问 owner），和浏览器里的新 Cookie 名；其余场景都有自动测试守着，agent 先自己走通一遍
- [ ] 9. owner 验收 → 改 Status

## 交接
2026-12-12：步骤 7 做完，步骤 8 走了一半。收尾分支 `claude/close-drop-biz-prefix`，草稿 PR 停着等 deploy-tunnel，Status 保持 ready。半成品：无。录制只在本机 worktree `biz-rename-87545d` 的 `.sdd/local/walkthrough/drop-biz-prefix/`，改 implemented 之前别删这个 worktree。下一步：deploy-tunnel 的实现合进 `main` 后，把 `main` 合进这个分支，起演示补验 9、5 的 Cookie、4 的旧令牌头，照样录制、请 owner 逐个说对或不对，记进 log.md；owner 点名后改 Status 和 Approved，按收尾 PR 的做法派一次独立评审。

## Open
（无）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | drop-biz-prefix 验收 1: 全新库只有 mortise 模式和角色 | test:pg | M75（门禁 test，pglite 建库那一步杀死） |
| 2 | 单元 | drop-biz-prefix 验收 2: pglite 上授权和行级策略等于改名前快照（真库另有「drop-biz-prefix 验收 2: 授权和行级策略等于改名前快照」，test:pg） | test | M69–M72、M76–M78 |
| 3 | 单元 | drop-biz-prefix 验收 3: pglite 上别的角色当服务角色用会被拒（真库另有「drop-biz-prefix 验收 3: 服务和后台进程只认各自的新角色」，test:pg） | test | M26、M27、M74、M55–M57 |
| 4 | 单元 | drop-biz-prefix 验收 4: 只认 mortise-actor+jwt 令牌头 | test | M1–M3、M50 |
| 5 | 单元 | drop-biz-prefix 验收 5: Cookie 用新名且属性不变，旧名按没登录 | test | M4–M6、M52–M54 |
| 6 | 单元 | drop-biz-prefix 验收 6: 导出头是 mortise-audit/1，旧头校验失败 | test | M7–M10、M51 |
| 7 | 单元 | drop-biz-prefix 验收 7: 改名前导出的文件换头后照样校验通过 | test | M7 |
| 8 | 单元 | drop-biz-prefix 验收 8: pglite 上迁移运行器拒绝改名前的旧库；drop-biz-prefix 验收 8: db:migrate 命令碰到旧库原样打印、退出码非 0（真库另有「drop-biz-prefix 验收 8: 迁移运行器拒绝改名前的旧库」，test:pg） | test | M66–M68、M73、M79、M80 |
| 9 | live | （live）演示一键闭环用新名字跑通 | — | — |
| 10 | 单元 | drop-biz-prefix 验收 10: 仓库守卫 | test | M12–M15、M17、M18、M58–M60 |
