# feishu-login · plan

## 当前 / 需要你
当前：实现已合进 `main`（yiongq/mortise#53，CI 全绿）。「Mortise 登录」飞书应用建好、发布，App ID 和钥匙串服务名记在本机映射，App Secret 在钥匙串。探针 P1 2026-12-15 通过（evidence P1）。步骤 7 还剩 P2、P3、P5 和验收 2、3、7、13。
需要你：
- 账号改绑那条 major 交你：第 1 层（令牌不出服务器）已做；第 2 层的边缘规则还要在 P3 查清 Casdoor 会不会从表单 POST 的请求体收令牌，查出来的也拦，拦不住就停下出卡。建议裁决：接受，上线前按 P3 做。你说「按 1+2 来」是在这个缺口报出来之前。
- P2 要借两个账号：一个不在你企业的飞书账号，一个在企业里但不在应用可用范围的账号（应用所有者测不了「范围外」）。

## 步骤
- [x] 1. 卡定完后：补 `Changes:` 页头；挑刺评审、可测性试译，修进 spec
- [x] 2. 先修好一直红着的 `tests/server/casdoor.oauth.test.ts`（期望的工具清单没算 `mortise_approval_status`，见「以后再说」），让 `pnpm test:oauth` 全绿，后面的真 Casdoor 测试才可信
- [x] 3. 上线用的 Casdoor 初始化模板和 setup 填密钥（验收 1、9、10、11）；依赖 deploy-tunnel 第 3 步的 setup
- [x] 4. 没角色的账号被拒、加角色生效（验收 4、5）；审批页提示文案；只存编号的测试（验收 6）
- [x] 5. 上线模板上跑真 Casdoor 测试（验收 8、9、11）
- [x] 6. 同一个 PR 里更新运维手册、`.env.example`、overview「信任边界」的说法（验收 12）
- [ ] 7. 在 owner 的 Mac 上真跑：探针 P1、P2、P3、P5，验收 2、3、7、13（每次改飞书后台前问 owner）
- [ ] 8. 跑 `pnpm check`、`pnpm test:oauth`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 9. 准备走查：场景是验收 1、2、3、7、12、13；确认验收 4、5、6、8、9、10、11、14 有自动测试守着；agent 先自己录制走通一遍
- [ ] 10. owner 验收 → 改 Status

## 交接
2026-12-15（主会话，跳过登录页）：owner 在本机上线环境从审批页走了一遍飞书登录，到「你的账号还没有权限」（符合验收 4，账号是第一次登录建的、没角色），登录主机用到的路径记在主会话本机笔记，P3 写放行清单时用。owner 嫌 Casdoor 登录页多一跳，点名批准加「跳过登录页」：服务配置可选键 `oauth.web.providerHint`、setup 写 `feishu`、新增验收 14，deploy-tunnel 放行清单必须含跳转要用的三条路径；独立评审报的应急登录绕不过跳转已修（手册和第 5 节先关「可登录」）。分支 `claude/feishu-provider-hint`。
下一步不变：P2、P3、P5 和验收 2、3、7、13；P3 的放行清单要含 `/login/oauth/authorize`、`/api/get-app-login`、`/ProviderHintRedirect.js`，setup 少一条会拒绝。

2026-12-15（主会话）：#53 合进 `main`，`main` 上 CI 全绿。在飞书后台建了「Mortise 登录」并发布；本机一次性 Casdoor 上 owner 用飞书登录一次，账号用户名是 `user_id`、没有邮箱和手机号，和「Mortise」应用看到的 `user_id` 相同；探针跑完已删。探针脚本在仓库外（上一个分支会话的笔记目录），钥匙串服务名写死，和本机映射里的一致。
下一步：P5 可以不等飞书；P2 等 owner 借到账号；P3 和验收 2、3、7、13 要整套服务，按 deploy-tunnel 的上线步骤在本机起。

## Open
- 收尾 PR 里进「以后再说」：setup 两个变量的反例还缺密钥长度下界、合法值前带非法字符、App ID 大小写；身份令牌签名坏且没角色时回统一失败页，可补一条用例（第三轮评审的建议，不修）。
- 两份 spec「给你看的一页」里的代号 D7、D11 让 `shape` 警，收尾时删掉。
- 技能经生产 Casdoor 登录要等 mcp-consent：生产模板里没有技能用的客户端，服务配置里那个客户端编号只为满足「名单非空」。
- `tests/server/deploy-casdoor.oauth.test.ts` 和验收 5 在 `test:oauth`，CI 不跑；升级 Casdoor 或改模板要在本机跑。
- 依赖：真跑要 deploy-tunnel 的登录域名和上线 compose；本机先用 `127.0.0.1` 端口试也行（P1 证实飞书认本机重定向地址）。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 里的通用名写。突变一列等评审登记后补编号，先写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | feishu-login 验收 1: 上线模板的登录页开关（另有人工看样子） | test | M1 |
| 2 | live | （live）企业里的人用飞书登录 | 人工 | — |
| 3 | live | （live）企业外、范围外的人登不进 | 人工 | — |
| 4 | 单元 | feishu-login 验收 4: 没角色的身份令牌在审批页看到无权限提示、不建会话 | test | M14、M15、M16 |
| 5 | 集成 | feishu-login 验收 5: 加审批人角色后进得去审批页 | test:oauth | —（CI 不跑 test:oauth，不登记） |
| 6 | 集成 | feishu-login 验收 6: 库和审计里没有姓名、邮箱、手机号；单元一半在 `oauth-token.test.ts` | test:pg、test | M20（M17 撤销） |
| 7 | live | （live）飞书登录审批页能批单 | 人工 | — |
| 8 | 集成 | feishu-login 验收 8: 上线模板上设备码换不出审批页认的登录 | test:oauth | M5（模板那一半） |
| 9 | 集成 | feishu-login 验收 9: 上线模板不开动态注册、设备码、密码登录，只许飞书注册，令牌只带 Owner、Roles；feishu-login 验收 9: 按上线模板起的 Casdoor 不开动态注册、设备码、密码登录，只许飞书注册，令牌只带 Owner、Roles | test、test:oauth | M2、M3、M4、M6–M10 |
| 10 | 单元 | feishu-login 验收 10: 模板里只有占位、生成文件 0600 | test | M11–M13、M18、M19 |
| 11 | 集成 | feishu-login 验收 11: 内置管理员能用密码登录 | test:oauth | —（同 5） |
| 12 | live | （人工）运维手册的飞书应用、加角色、应急几节 | 人工 | — |
| 13 | live | （live）Casdoor 账号上没有邮箱、手机号 | 人工 | — |
| 14 | 单元 | feishu-login 验收 14: 设了 providerHint 时跳转带 provider_hint，其余参数不变；值不合规加载失败；deploy-setup「服务配置」里 providerHint 和模板一致 | test | M21 |
