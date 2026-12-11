# mcp-consent · log

## 挑刺评审 · 2026-12-12 · 审过 fe5c737f
评审：新上下文的子 agent（Opus），没参与起草；三份（deploy-tunnel、feishu-login、mcp-consent）一起审，读了三份的四个文件、overview「信任边界」、被改的 approval-decision-channel、00-baseline、morning-brief 相关节、相关代码和 Casdoor v4.30.0 源码。角度：安全、测试、范围、三份之间、并发和状态切换。小程序：`docs/features/mcp-consent/research/refresh-race-sim.md`（代码块存成 .py 用 `python3 -I` 跑）（续期、并发续期、撤销、停用、换角色、授权码并发、清理撞车的全部先后）。
结论：三份共 21 条，没有严格够 blocker 的；有两条照字面实现就是 blocker 级（mcp-consent 自批绕过、不经同意拿 30 天授权），都已修进 spec。起草会话抽查了 Casdoor `EnableSignUp`、`isTrustedProxy`、`config.ts` 空 `clients`、审批页 `form-action 'self'` 四处源码，和评审说的一致。下面只列这份 spec 的；别的两份见各自 log.md。
突变：无（审 spec）
- [major，照字面是 blocker 级] Mortise 令牌的用户编号用哪个 issuer 没写，用 Mortise 自己的就和审批页的编号不同，自批检查被绕过 · 证据：`packages/core/src/approvals.ts` 按 `p.userId === row.initiator_id` 判自批；`token.ts` 用 `actorUserId(claims.iss, claims.sub)` · 已修：第 4 节写死用 Casdoor 签发方和 `sub`，规矩加一条，验收 9 加「MCP 发起、审批页批被拒」，定级表 blocker 加「绕过自批」
- [major，照字面是 blocker 级] 确认页认哪种会话没写：认调用者令牌登录的会话，AI 自己点允许就拿到 30 天授权；认已有会话就拿不到这条授权的 Casdoor 续期令牌 · 证据：approval-decision-channel 接口 2「令牌登录的会话」；`web-oidc.ts` 丢弃上游访问和续期令牌；小程序 S6 · 已修：每次授权都走一遍上游登录（`prompt=login`），不认已有会话；授权请求存服务端、带一次性编号穿过登录；验收 3 改写
- [major] D6 照三份现在的配置做不成：网页客户端没开 `refresh_token`、续期令牌 7 天、Casdoor 轮换后应答丢失会误撤、无锁时续期令牌分叉、撤销后复活、没角色分支缺、续期拿回的令牌没地方验、验收 11 二选一是空测 · 证据：Casdoor `IsGrantTypeValid`、`RefreshToken`；演示模板 `refreshExpireInHours: 168`；小程序 S1、S2、S4、S5 · 已修：第 4 节写明走哪个客户端和地址、怎么验、明确拒绝和临时错误分开、Casdoor 新令牌同事务写、按授权加行锁、没角色就撤；应答丢失要重新授权记为已知限制；feishu-login 模板加 `refresh_token` 和 ≥720 小时；验收 11 拆成几种情形都断言
- [major] 个人取数令牌 30 天不回 Casdoor 查，和 D6 否掉 B 的理由矛盾 · 已修：个人取数令牌也挂在一条授权上，超过 15 分钟用就向 Casdoor 核一次；验收 13 加「停用后 15 分钟失效」
- [major] 沿用审批页的 `form-action 'self'`，允许、拒绝可能跳不回客户端；矩阵放在单元层测不出 · 证据：`packages/server/src/web-routes.ts` → `WEB_HEADERS`（起草会话已核）；没在真浏览器跑 · 已修：确认页的策略另放行这次跳回地址的源；验收 7、8 加真浏览器跳回，矩阵改 `test:browser`
- [建议→按 major 处理] 外网不登录能让 Mac 不停写库、让 Mortise 去连任意地址、靠报错区分探测内网 · 已修：没授权客户端总数和每小时注册数上限、取说明文件挪到登录之后、不连回环私网、报错统一；定级表 major 加这一类
- [建议] 客户端自报的名字进只追加的审计，可能带进个人信息 · 已修：审计只记 `client_id`
- [建议] 回退没处可回（上线 Casdoor 没有 MCP 客户端；`clients` 空了报错） · 证据：`packages/server/src/config.ts` 的 `if (clients.length === 0) throw`（起草会话已核） · 已修：配了 `authorizationServer` 时允许空；回退写明要手工建客户端
- [建议] 验收 14 放在单元层测不了「装进客户端」；个人取数令牌越权回 403 会让晨报整次中止 · 已修：验收 14 收窄到取数脚本，装进客户端并进验收 15（live）；越权回 404 `not_found`
- 不改：客户端没收到续期应答、拿旧令牌重试就整条撤（小程序 S7）——spec 照写成立，宽限是取舍，记在这里不加机制
