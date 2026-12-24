# mcp-consent · plan

## 当前 / 需要你
当前：PR #64 已在 2026-12-22 合进 main。第 9a 步在本地分支 `claude/consent-login-ticket` 上：没登录的人不再占授权名额，没推送、没开 PR。线上是否已换成 #64 的版本未核实。
需要你：
- 认一下 spec 第 3 节换掉的那句：「授权请求先存在服务端」改成登录前放签名 Cookie、登录成功后才存，新增验收 16。你对修法说明答过「开始吧」，修订记录已引。
- 说一声这个分支能不能推送、开 PR。
- 第 8 步还等你：是否撤销 12-20 的临时 Codex 授权，何时用 Claude Code 真连。部署和每次真实飞书调用另问。
授权：本轮界面隔离测试 · 本次会话 · 「允许本轮隔离验证和复测」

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
- [ ] 9a. 没登录的请求不占授权名额（验收 16），跑全部门禁和独立评审
- [ ] 10. 准备走查：场景是验收 3 到 7、12、13、15；确认验收 1 到 14、16 都有自动测试守着；agent 先自己录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-24 · `claude/consent-login-ticket` 从 2f04f516 起。授权请求并进公司登录的签名 Cookie，登录回跳通过后才在内存里占一个名额；多个组织的选择页改成不存东西的链接。实施和检查结果见 log。下一步：owner 同意后推送开 PR，看 CI 的旧代码验证和突变；上线后正在登录的人要重新点一次授权（旧 Cookie 格式不再认）。第 8 步剩的两项真连不变。

## Open
- 真实客户端撤销后的重新授权提示、Claude Code、Cursor 和沙箱取数待验证。个人令牌签发在生产环境仍关闭。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 里的通用名写。突变一列等评审登记后补编号，先写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | mcp-consent 验收 1: 发现和元数据 | test | M1 |
| 2 | 集成 | mcp-consent 验收 2: 注册的限量和过期删除 | test:pg | M2 |
| 3 | 单元 | mcp-consent 验收 3: 没登录先去登录 | test | M3 |
| 4 | 单元 | mcp-consent 验收 4: 确认页的内容 | test | M4 |
| 5 | 单元 | mcp-consent 验收 5: 没工具和对不上的情况 | test | M5 |
| 6 | 单元 | mcp-consent 验收 6: 已核实域名与客户端填写的名称 | test | M6 |
| 7 | e2e | mcp-consent 验收 7: 拒绝后浏览器跳回本机 | test:browser | M7 |
| 8 | e2e | mcp-consent 验收 8: 允许后跳回本机；授权码并发只换一次、PKCE（后半在 test:pg） | test:browser | M8 |
| 9 | 集成 | mcp-consent 验收 9: 访问令牌按本人权限调用 | test:pg | M9 |
| 10 | 单元 | mcp-consent 验收 10: 令牌批不了单 | test | M10 |
| 11 | 集成 | mcp-consent 验收 11: 续期轮换和角色变化 | test:oauth | M11 |
| 12 | 集成 | mcp-consent 验收 12: 已授权客户端页和撤销 | test:pg | M12、M15 |
| 13 | 集成 | mcp-consent 验收 13: 个人取数令牌 | test:pg | M13、M16 |
| 14 | 单元 | mcp-consent 验收 14: 取数脚本只带个人取数令牌 | test | M14 |
| 15 | live | （live）Claude Code、Codex 真连 | 人工 | — |
| 16 | 单元 | mcp-consent 验收 16 复现: 没登录的人打开三个入口六百次，员工仍能拿到授权码；mcp-consent 验收 16: 登录前的凭条代替不了登录，换进别的授权请求不放行，太长时显示错误页 | test | — |
