# mcp-consent · plan

## 当前 / 需要你
当前：第 8 步本机联调发现，两款客户端默认回跳均带动态端口，与厂商公布的地址不逐字相同。仅公布动态注册的隔离试验通过。当前版本仍不满足只填地址的要求，暂不上线。
需要你：确认 mcp-consent 是否改为发现接口只公布动态注册，保留逐字匹配和已有元数据校验。批准后再修订规格、实现和复测。推送、部署、真调飞书及现场验收另行确认。

## 步骤
- [x] 1. 卡定完后：补 `Changes:` 页头和对方的 `Changed by`；挑刺评审、可测性试译，修进 spec
- [x] 1a. 跑探针 P1（只读和本机实验），不过就按 D2 改用自己写，出新卡前先问 owner；等 drop-biz-prefix 的实现合进 `main`
- [x] 2. 发现和注册（验收 1、2）
- [x] 3. 授权和确认页，含加载、为空、出错三种情况（验收 3、4、5、6、7）；上游登录复用 `packages/server/src/web-oidc.ts`
- [x] 4. 换令牌、续期、访问令牌在 `/mcp` 和 HTTP 工具接口上生效（验收 8、9、10、11）
- [x] 5. 已授权的客户端页、个人取数令牌（验收 12、13）
- [x] 6. 技能包和取数脚本（验收 14）
- [x] 7. 同一个 PR 里更新文档：overview（模块和边界、信任边界、技术栈）、运维手册（签名钥匙、加密钥匙放哪、怎么换）、`.env.example`、技能包 README
- [ ] 8. 在 owner 的 Mac 上真跑：探针 P2、P3、P4，验收 15（每次用 owner 的客户端和账号前问 owner）
- [x] 9. 跑 `pnpm check`、`pnpm test:pg`、`pnpm test:oauth` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 10. 准备走查：场景是验收 3 到 7、12、13、15；确认验收 1 到 14 都有自动测试守着；agent 先自己录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-17 · 独立分支 codex/mcp-consent，基于 ca69f72f 只补联调证据和上线预案。临时环境已清理。未推送，未部署，未调飞书。无本次 PR 和 CI 结果。保留 ready，演示台暂停。

## Open
- 仅公布动态注册可让两款客户端自动接入，代价是只支持元数据网址的客户端不再自动发现该能力。现规格「发现」要求公布该能力，改动前等 owner 决定。详见 evidence.md 的 P2。
- Cursor、Mac 默认接入复测、真实公司登录、飞书读表和脚本沙箱取数仍待现场验证。上线与回退预案见 log.md 的 2026-12-17 实施记录。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 里的通用名写。突变一列等评审登记后补编号，先写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | mcp-consent 验收 1: 发现和元数据 | test | M1 |
| 2 | 集成 | mcp-consent 验收 2: 注册的限量和过期删除 | test:pg | M2 |
| 3 | 单元 | mcp-consent 验收 3: 没登录先去登录 | test | M3 |
| 4 | 单元 | mcp-consent 验收 4: 确认页的内容 | test | M4 |
| 5 | 单元 | mcp-consent 验收 5: 没工具和对不上的情况 | test | M5 |
| 6 | 单元 | mcp-consent 验收 6: 已核实和自称 | test | M6 |
| 7 | e2e | mcp-consent 验收 7: 拒绝后浏览器跳回本机 | test:browser | M7 |
| 8 | e2e | mcp-consent 验收 8: 允许后跳回本机；授权码并发只换一次、PKCE（后半在 test:pg） | test:browser | M8 |
| 9 | 集成 | mcp-consent 验收 9: 访问令牌按本人权限调用 | test:pg | M9 |
| 10 | 单元 | mcp-consent 验收 10: 令牌批不了单 | test | M10 |
| 11 | 集成 | mcp-consent 验收 11: 续期轮换和角色变化 | test:oauth | M11 |
| 12 | 集成 | mcp-consent 验收 12: 已授权客户端页和撤销 | test:pg | M12、M15 |
| 13 | 集成 | mcp-consent 验收 13: 个人取数令牌 | test:pg | M13、M16 |
| 14 | 单元 | mcp-consent 验收 14: 取数脚本只带个人取数令牌 | test | M14 |
| 15 | live | （live）Claude Code、Codex 真连 | 人工 | — |
