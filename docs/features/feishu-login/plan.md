# feishu-login · plan

## 当前 / 需要你
当前：spec 是 draft，4 张决策卡等你定；要改你飞书应用、真发邮件的 5 个探针（evidence.md 的 P1 到 P5）还没跑。卡定完之后做挑刺评审和可测性试译，再请你批 ready。
需要你：定 decisions.md 的 D1 到 D4（可以整批按推荐）；D3 选 A 或 B 时告诉主会话用哪家邮箱；D4 选 A 或 B 时说一句「用真实个人信息」在 Mortise 里不再是「永远不做」；告诉主会话 P1 能不能跑（要在飞书应用里加重定向地址、开权限、发版）。

## 步骤
- [ ] 1. 卡定完后：按 D1 的结果补不补 `Changes:` 页头；挑刺评审、可测性试译，修进 spec，请 owner 批 ready
- [ ] 2. 先修好一直红着的 `tests/server/casdoor.oauth.test.ts`（期望的工具清单没算 `mortise_approval_status`，见「以后再说」），让 `pnpm test:oauth` 全绿，后面的真 Casdoor 测试才可信
- [ ] 3. 上线用的 Casdoor 初始化模板和 setup 填密钥（验收 1、9、10、11）；依赖 deploy-tunnel 第 3 步的 setup
- [ ] 4. 没角色的账号被拒、加角色生效（验收 4、5）；审批页提示文案
- [ ] 5. 上线模板上跑 approval-decision-channel 的真 Casdoor 测试（验收 8）
- [ ] 6. 同一个 PR 里更新运维手册、`.env.example`（验收 12）
- [ ] 7. 在 owner 的 Mac 上真跑：探针 P1 到 P5，验收 2、3、6、7（每次改飞书应用、真发邮件前问 owner）
- [ ] 8. 跑 `pnpm check`、`pnpm test:oauth`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 9. 准备走查：场景是验收 1、2、3、6、7、12；确认验收 4、5、8、9、10、11 有自动测试守着；agent 先自己录制走通一遍
- [ ] 10. owner 验收 → 改 Status

## 交接
2026-12-12：起草会话写完 spec、decisions、evidence，停在决策卡。没有代码改动。下一步等 owner 定卡，然后做第 1 步。

## Open
- 依赖：真跑要 deploy-tunnel 的登录域名和上线 compose；本机先用 `127.0.0.1` 端口试也行（飞书的重定向地址允许本机地址，要 P1 实测）。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 里的通用名写。突变一列等评审登记后补编号，先写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | feishu-login 验收 1: 上线模板的登录页开关（另有人工看样子） | test | — |
| 2 | live | （live）企业里的人用飞书登录 | 人工 | — |
| 3 | live | （live）企业外、范围外的人登不进 | 人工 | — |
| 4 | 单元 | feishu-login 验收 4: 没角色的令牌被拒 | test | — |
| 5 | 集成 | feishu-login 验收 5: 加角色后按角色生效 | test:oauth | — |
| 6 | live | （live）邮箱验证码只给已有账号 | 人工 | — |
| 7 | live | （live）飞书登录审批页能批单 | 人工 | — |
| 8 | 集成 | feishu-login 验收 8: 访问令牌换不出审批页认的登录（上线模板） | test:oauth | — |
| 9 | 单元 | feishu-login 验收 9: 上线模板不开动态注册、设备码、密码登录 | test | — |
| 10 | 单元 | feishu-login 验收 10: 模板里只有占位、生成文件 0600 | test | — |
| 11 | 集成 | feishu-login 验收 11: 内置管理员能用密码登录 | test:oauth | — |
| 12 | live | （人工）运维手册的飞书、邮箱、加角色几节 | 人工 | — |
