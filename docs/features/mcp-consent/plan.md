# mcp-consent · plan

## 当前 / 需要你
当前：spec 已批 ready（2026-12-12）。6 张卡已定（2026-12-12）；补了 `Changes:` 页头和两份的 `Changed by`；挑刺评审和可测性试译做完、处置完，记在 log.md。
需要你：P2 到时要用你装的客户端。

## 步骤
- [x] 1. 卡定完后：补 `Changes:` 页头和对方的 `Changed by`；挑刺评审、可测性试译，修进 spec
- [ ] 1a. 跑探针 P1（只读和本机实验），不过就按 D2 改用自己写，出新卡前先问 owner；等 drop-biz-prefix 的实现合进 `main`
- [ ] 2. 发现和注册（验收 1、2）
- [ ] 3. 授权和确认页，含加载、为空、出错三种情况（验收 3、4、5、6、7）；上游登录复用 `packages/server/src/web-oidc.ts`
- [ ] 4. 换令牌、续期、访问令牌在 `/mcp` 和 HTTP 工具接口上生效（验收 8、9、10、11）
- [ ] 5. 已授权的客户端页、个人取数令牌（验收 12、13）
- [ ] 6. 技能包和取数脚本（验收 14）
- [ ] 7. 同一个 PR 里更新文档：overview（模块和边界、信任边界、技术栈）、运维手册（签名钥匙、加密钥匙放哪、怎么换）、`.env.example`、技能包 README
- [ ] 8. 在 owner 的 Mac 上真跑：探针 P2、P3、P4，验收 15（每次用 owner 的客户端和账号前问 owner）
- [ ] 9. 跑 `pnpm check`、`pnpm test:pg`、`pnpm test:oauth` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 10. 准备走查：场景是验收 3 到 7、12、13、15；确认验收 1 到 14 都有自动测试守着；agent 先自己录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-12：owner 批了 ready（「mcp-consent 改 ready」），spec PR #37 推上去等合；drop-biz-prefix 的 spec 已合进 main（PR #39）。没有代码改动。下一步：spec PR #37 和 drop-biz-prefix 的实现都合进 main 后，从 main 起实现分支，做 plan 里下一个没勾的步骤。

## Open
- 依赖：feishu-login 的登录配置；真跑要 deploy-tunnel 上线。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 里的通用名写。突变一列等评审登记后补编号，先写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | mcp-consent 验收 1: 发现和元数据 | test | — |
| 2 | 集成 | mcp-consent 验收 2: 注册的限量和过期删除 | test:pg | — |
| 3 | 单元 | mcp-consent 验收 3: 没登录先去登录 | test | — |
| 4 | 单元 | mcp-consent 验收 4: 确认页的内容 | test | — |
| 5 | 单元 | mcp-consent 验收 5: 没工具和对不上的情况 | test | — |
| 6 | 单元 | mcp-consent 验收 6: 已核实和自称 | test | — |
| 7 | e2e | mcp-consent 验收 7: 拒绝后浏览器跳回本机 | test:browser | — |
| 8 | e2e | mcp-consent 验收 8: 允许后跳回本机；授权码并发只换一次、PKCE（后半在 test:pg） | test:browser | — |
| 9 | 集成 | mcp-consent 验收 9: 访问令牌按本人权限调用 | test:pg | — |
| 10 | 单元 | mcp-consent 验收 10: 令牌批不了单 | test | — |
| 11 | 集成 | mcp-consent 验收 11: 续期轮换和角色变化 | test:oauth | — |
| 12 | 集成 | mcp-consent 验收 12: 已授权客户端页和撤销 | test:pg | — |
| 13 | 集成 | mcp-consent 验收 13: 个人取数令牌 | test:pg | — |
| 14 | 单元 | mcp-consent 验收 14: 取数脚本只带个人取数令牌 | test | — |
| 15 | live | （live）Claude Code、Codex 真连 | 人工 | — |
