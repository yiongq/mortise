# feishu-login · plan

## 当前 / 需要你
当前：spec 已批 ready（2026-12-12）。6 张卡都定了（2026-12-12），挑刺评审和可测性试译做完、处置完，记在 log.md。实现要等 drop-biz-prefix（`docs/features/drop-biz-prefix/`，spec 已 ready、已合进 `main`，PR #39）的实现先合进 `main`，再等 deploy-tunnel 的 setup。
需要你：告诉主会话 P1、P2、P3、P5 能不能跑（要在飞书后台新建登录专用应用、加重定向地址、开权限、发版）。

## 步骤
- [x] 1. 卡定完后：补 `Changes:` 页头；挑刺评审、可测性试译，修进 spec
- [ ] 2. 先修好一直红着的 `tests/server/casdoor.oauth.test.ts`（期望的工具清单没算 `mortise_approval_status`，见「以后再说」），让 `pnpm test:oauth` 全绿，后面的真 Casdoor 测试才可信
- [ ] 3. 上线用的 Casdoor 初始化模板和 setup 填密钥（验收 1、9、10、11）；依赖 deploy-tunnel 第 3 步的 setup
- [ ] 4. 没角色的账号被拒、加角色生效（验收 4、5）；审批页提示文案；只存编号的测试（验收 6）
- [ ] 5. 上线模板上跑 approval-decision-channel 的真 Casdoor 测试（验收 8）
- [ ] 6. 同一个 PR 里更新运维手册、`.env.example`、overview「信任边界」的说法（验收 12）
- [ ] 7. 在 owner 的 Mac 上真跑：探针 P1、P2、P3、P5，验收 2、3、7、13（每次改飞书后台前问 owner）
- [ ] 8. 跑 `pnpm check`、`pnpm test:oauth`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 9. 准备走查：场景是验收 1、2、3、7、12、13；确认验收 4、5、6、8、9、10、11 有自动测试守着；agent 先自己录制走通一遍
- [ ] 10. owner 验收 → 改 Status

## 交接
2026-12-12：owner 批了 ready（「feishu-login 改 ready」），spec PR #37 推上去等合；drop-biz-prefix 的 spec 已合进 main（PR #39）。没有代码改动。下一步：spec PR #37 和 drop-biz-prefix 的实现都合进 main 后，从 main 起实现分支，做 plan 里下一个没勾的步骤。

## Open
- 依赖：真跑要 deploy-tunnel 的登录域名和上线 compose；本机先用 `127.0.0.1` 端口试也行（飞书的重定向地址允许本机地址，要 P1 实测）。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 里的通用名写。突变一列等评审登记后补编号，先写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | feishu-login 验收 1: 上线模板的登录页开关（另有人工看样子） | test | — |
| 2 | live | （live）企业里的人用飞书登录 | 人工 | — |
| 3 | live | （live）企业外、范围外的人登不进 | 人工 | — |
| 4 | 单元 | feishu-login 验收 4: 没角色的身份令牌在审批页看到无权限提示、不建会话 | test | — |
| 5 | 集成 | feishu-login 验收 5: 加审批人角色后进得去审批页 | test:oauth | — |
| 6 | 集成 | feishu-login 验收 6: 库和审计里没有姓名、邮箱、手机号 | test:pg | — |
| 7 | live | （live）飞书登录审批页能批单 | 人工 | — |
| 8 | 集成 | feishu-login 验收 8: 上线模板上设备码换不出审批页认的登录 | test:oauth | — |
| 9 | 集成 | feishu-login 验收 9: 上线模板和按它起的 Casdoor 不开动态注册、设备码、密码登录，只许飞书注册，令牌只带 Owner、Roles | test:oauth | — |
| 10 | 单元 | feishu-login 验收 10: 模板里只有占位、生成文件 0600 | test | — |
| 11 | 集成 | feishu-login 验收 11: 内置管理员能用密码登录 | test:oauth | — |
| 12 | live | （人工）运维手册的飞书应用、加角色、应急几节 | 人工 | — |
| 13 | live | （live）Casdoor 账号上没有邮箱、手机号 | 人工 | — |
