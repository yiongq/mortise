# feishu-login · log

## 挑刺评审 · 2026-12-12 · 审过 fe5c737f
评审：新上下文的子 agent（Opus），没参与起草；三份（deploy-tunnel、feishu-login、mcp-consent）一起审，读了三份的四个文件、overview「信任边界」、被改的 approval-decision-channel、00-baseline、morning-brief 相关节、相关代码和 Casdoor v4.30.0 源码。角度：安全、测试、范围、三份之间、并发和状态切换。小程序：`docs/features/mcp-consent/research/refresh-race-sim.md`（代码块存成 .py 用 `python3 -I` 跑）（续期、并发续期、撤销、停用、换角色、授权码并发、清理撞车的全部先后）。
结论：三份共 21 条，没有严格够 blocker 的；有两条照字面实现就是 blocker 级（mcp-consent 自批绕过、不经同意拿 30 天授权），都已修进 spec。起草会话抽查了 Casdoor `EnableSignUp`、`isTrustedProxy`、`config.ts` 空 `clients`、审批页 `form-action 'self'` 四处源码，和评审说的一致。下面只列这份 spec 的；别的两份见各自 log.md。
突变：无（审 spec）
- [major] 飞书登录和登录页设置写在「默认应用」上，审批页和上游登录用的是网页客户端，真实登录页会有密码框、没有飞书按钮 · 证据：`packages/server/src/web-oidc.ts` → `start` 带网页客户端的 `client_id`；Casdoor `GetApplicationLogin` 按 `client_id` 取应用 · 已修：第 1 节改成配在网页客户端上，组织下没有别的应用；验收 9 对每个应用断言
- [major] 「注册关掉」和「第一次登录自动建账号」冲突 · 证据：Casdoor `controllers/auth.go` 第三方首登要 `application.EnableSignUp`（起草会话已核） · 已修：`enableSignUp` 开着、注册方式只有飞书、隧道不放行 `/api/signup`（deploy-tunnel 验收 11 守外网）
- [major] 没角色的提示文案说要有，又说代码不动；现在一律显示「登录没有完成」 · 证据：`web-oidc.ts` 的 `callback` 把失败都收成 `OidcLoginFailure` · 已修：第 2、5 节写明改 `web-oidc.ts`、`web-views.ts` 各一处，验收 4 写清不建会话
- [major] 模板改了不落到已经起过的 Casdoor（`initDataNewOnly = true`） · 证据：Casdoor `object/init_data.go` → `initDefinedOrganization` · 已修：写明上线前删 Casdoor 库卷按定稿模板重建；验收 9 加「按模板起的 Casdoor 读回来也是这样」
- [建议] 回调地址只写了域名 · 证据：`OIDC_CALLBACK_PATH` 是 `/login/oidc/callback` · 已修：写全路径
- [建议] 验收 8 测的不是上线后 AI 手里的令牌 · 已修：改成上线模板上设备码换不出审批页认的登录，Mortise 令牌那一半交给 mcp-consent 验收 10
- 三份之间：mcp-consent 的续期要网页客户端开 `refresh_token`、续期令牌不少于 30 天 · 已修：写进第 1 节

## 可测性试译 · 2026-12-12 · 审过 32e5a68b
试译：新上下文的 Sonnet 子 agent，只读三份 spec.md，不读代码和别的文档。下面每条 `<哪条> · <卡在哪> · <处置>`；「改了 spec」的改动在本条之后的提交里。
- 验收 1、第 4 节 · 宽度、页脚和语言切换算不算、「默认应用」是哪个 · 改了 spec：1280 和 390 像素；页脚、语言切换也隐藏；第 4 节「默认应用」是上一轮漏改的，改成网页客户端；测试守 `signinItems`、`signinMethods`、`enablePassword`
- 验收 2、3、7、13（live） · 回到哪、已登录怎么看、说明在哪个页面、批单在哪批、从哪读邮箱 · 改了 spec：回到审批页看得到待批；飞书或 Casdoor 页上的无权限说明、用户数不变；审批页批；后台账号页
- 验收 4、规矩 3 · 状态码、两种「没角色」、自动化用什么令牌、「没建会话」怎么判 · 改了 spec：`/mcp` 和 HTTP 接口 403；角色为空和对不上映射都显示新提示；构造令牌；没有会话行、没有会话 Cookie
- 验收 5 · 「按角色生效」怎么判 · 改了 spec：令牌里有这个角色、能调申请人的一个读工具
- 验收 6、规矩 5 · 声明名、两个身份谁带、怎么扫 · 改了 spec：两个令牌各带一组随机值，`name`、`displayName`、`email`、`phone_number`；整库数据导出加 `audit-export` 里查
- 验收 8 · 设备码流程不用访问令牌，操作写不出来 · 改了 spec：照 approval-decision-channel 探针 P4 的做法，上线模板上设备码一开始就被拒
- 验收 9、11、规矩 1 · 「每个应用」含不含内置应用、读回用哪个接口、`dcrPolicy` 缺省 · 改了 spec：模板只有新组织和它的一个应用，内置的不在模板里；`/api/get-application`、`/api/get-organization`；`dcrPolicy` 明写 `disabled`；验收 11 写明本机端口、`app-built-in`
- 验收 10、规矩 2 · 占位字面值、变量没设怎么办 · 改了 spec：`${FEISHU_LOGIN_APP_SECRET}`；退出非 0、不写文件
- 验收 12（人工） · 权限清单、坏了怎么验 · 改了 spec：两项权限（按 P1 定）；本机停掉飞书登录方式走一遍应急步骤
- 规矩「审批页只认带新鲜登录时间的身份令牌」 · 窗口没写 · 不改：这条是 approval-decision-channel「3. 公司账号登录要输过密码」的规矩照旧（±30 秒），那份已有测试，这份不新增
