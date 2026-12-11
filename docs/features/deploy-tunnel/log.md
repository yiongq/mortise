# deploy-tunnel · log

## 挑刺评审 · 2026-12-12 · 审过 fe5c737f
评审：新上下文的子 agent（Opus），没参与起草；三份（deploy-tunnel、feishu-login、mcp-consent）一起审，读了三份的四个文件、overview「信任边界」、被改的 approval-decision-channel、00-baseline、morning-brief 相关节、相关代码和 Casdoor v4.30.0 源码。角度：安全、测试、范围、三份之间、并发和状态切换。小程序：`docs/features/mcp-consent/research/refresh-race-sim.md`（代码块存成 .py 用 `python3 -I` 跑）（续期、并发续期、撤销、停用、换角色、授权码并发、清理撞车的全部先后）。
结论：三份共 21 条，没有严格够 blocker 的；有两条照字面实现就是 blocker 级（mcp-consent 自批绕过、不经同意拿 30 天授权），都已修进 spec。起草会话抽查了 Casdoor `EnableSignUp`、`isTrustedProxy`、`config.ts` 空 `clients`、审批页 `form-action 'self'` 四处源码，和评审说的一致。下面只列这份 spec 的；别的两份见各自 log.md。
突变：无（审 spec）
- [major] 只按路径放行挡不住管理员从外网用密码登录（飞书登录和管理员密码登录同走 `/api/login`，应用是请求体自报的） · 证据：Casdoor `controllers/auth.go` → `getSigninApplication(fmt.Sprintf("admin/%s", authForm.Application), …)`；`object/init.go` 内置应用开着密码 · 已修：按 D3 卡自己写的后手加第二层（内置组织 IP 白名单），E5 改写，P3 加伪造转发头的试法，规矩和验收 11 加上；立不住就出卡
- [major] 登录域名的 `/` 会落到内置组织的密码登录页 · 证据：Casdoor `web/src/App.tsx` 未登录跳 `/login`，默认应用是 `app-built-in` · 已修：放行清单不含 `/`、`/login`，验收 4 加反例、验收 10 改成从审批页跳到飞书登录页
- [major] 照第 4 节写服务起不来（`approvalBaseUrl` 要等于 `web.origin` 加 `/approvals`，漏了 `allowedOrigins`、`web.*`、`oauth.web.*`） · 证据：`packages/server/src/config.ts` 的校验 · 已修：第 4 节列全配置项，验收 7 逐项
- [major] 「仓库里没有真实域名」测不出来 · 证据：验收 6 只看模板，CI 不知道真实域名 · 已修：加提交钩子按本机 `DEPLOY_DIR` 扫暂存区；仓库内测试改成主机名只许占位或白名单（改 `lefthook.yml`，PR 等 owner 合）
- [major] 登录域名放行规则是占位，测试测不到真东西；正则不锚定会放过 `/api/login/oauth/introspect` · 证据：Casdoor `routers/router.go` · 已修：放行清单写进仓库模板、首尾锚定，验收 4 用一组反例
- [major] 验收 9 没验 Casdoor 库能恢复（丢了 `sub` 全变，审计和审批名单对不上） · 已修：验收 9 加「恢复后 `sub` 不变」
- [建议] 过渡期「审批页登录只在 Mac 本机用」做不到（登录地址写成了登录域名） · 已修：过渡期用 `127.0.0.1:<登录端口>`，切换前清掉测试数据
- [建议] 容器里按天循环备份，Mac 睡眠后会越拖越晚；恢复命令写成宿主机跑但库不发布端口 · 已修：每小时看最新备份是否超 24 小时；恢复在 `backup` 容器里跑
- [建议] 「`cert.pem` 不挂进容器」没进验收 · 已修：并进验收 3
