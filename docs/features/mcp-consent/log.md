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

## 可测性试译 · 2026-12-12 · 审过 32e5a68b
试译：新上下文的 Sonnet 子 agent，只读三份 spec.md，不读代码和别的文档。下面每条 `<哪条> · <卡在哪> · <处置>`；「改了 spec」的改动在本条之后的提交里。
- 验收 1 · 元数据地址在头还是体、完整网址还是路径、「不含设备码」范围 · 改了 spec：`WWW-Authenticate` 的 `resource_metadata`；完整网址；没有设备码授权方式也没有设备码地址字段
- 验收 2、规矩 1 · 状态码、字符怎么数、500 和 60 的边界和窗口、清理时机、认证方式、0 个和带 `#` · 改了 spec：201、400（RFC 7591 错误名）、413、429；Unicode 字符；已有 500 个再注册拒、60 分钟滑动窗口算全部注册；后台进程定时清；不是 `none` 拒；0 个和带 `#` 拒
- 验收 3、规矩「只认现走的上游登录」 · 编号怎么穿过登录、登录失败页、`prompt=login` 测到哪 · 改了 spec：回跳地址 `/oauth/continue?request=<编号>`；失败用审批页登录现有的失败页；桩断言带 `prompt=login`，真 Casdoor 在 `test:oauth` 跑
- 验收 5 · 没角色和没工具谁先、可用工具怎么算、三种对不上 · 改了 spec：没角色先显示 feishu-login 的提示；按角色和租户配置算；对不上同一个 400 错误页；PKCE 错误跳回 `invalid_request`
- 验收 6、规矩 2、3 · 域名取哪个、跳回地址不在文件里、跳转、多地址、测试怎么搭、「总有」范围 · 改了 spec：取 `client_id` 的主机名；不在文件里显示错误页；跳转、`client_id` 不一致、解析出一个不许连的都显示同一句；测试用桩；错误页和没工具页不在「总有」之列
- 验收 7、8、规矩 5 · 跳回方式、防跨站令牌缺失、失败消不消耗授权码、重放、60 秒边界、并发 · 改了 spec：表单 POST 后 303；缺令牌 403 不跳回；换一次就作废不论成败；重放回 `invalid_grant` 并撤授权；签发后不到 60 秒有效；并发只一个成功
- 验收 9、规矩 7 · 审计字段名、声明名、过期状态码 · 改了 spec：`clientId`；沿用现有调用者令牌的声明名、`sub` 是用户编号；401
- 验收 10、规矩 6 · 怎么拿令牌去「登录」审批页 · 改了 spec：当 Bearer 头、当会话 Cookie 调审批页和批准接口都被拒
- 验收 11、规矩 5 · 失败和临时错误的状态码、超时、并发续期的后到者、30 天边界 · 改了 spec：`invalid_grant`、503 `temporarily_unavailable`、5 秒；后到的按重用处理、整条撤掉；最后一次成功使用满 30 天
- 验收 12、规矩 8 · 撤销请求的形式、别人的编号、最近使用多久更新 · 改了 spec：`POST /oauth/grants/<编号>/revoke` 带防跨站令牌；别人的 404；每分钟最多一次；撤销等正在跑的续期。撤销等锁等多久 · 不改：实现细节，spec 只要求撤销后不复活
- 验收 13、规矩 7 · 生成和作废的请求、失效状态码、`/mcp` 认不认、15 分钟怎么算、`readTools` 空、空串 · 改了 spec：POST 带防跨站令牌；401；`/mcp` 不认回 401；满 15 分钟后的第一次调用；空时不生成；空串算没有
- 验收 14、15 · 只带哪个头、README 怎么判、调哪个工具、重新授权的现象 · 改了 spec：只有 `Authorization: Bearer`、没有 `X-Actor-Token`；README 有只填 `/mcp` 的接法；演示表格的一个读工具；401 加客户端提示重新授权
- 规矩 4（PKCE） · 怎么拒、哪些算缺 · 改了 spec：缺省、空串、`plain` 都算；跳回 `invalid_request`，客户端或跳回地址不对时显示错误页；换令牌缺 `code_verifier` 回 `invalid_grant`
- 规矩「上线的 Casdoor 不开…客户端元数据网址」 · 配置项名 · 改了 spec：由 feishu-login 验收 9 守着；feishu-login 写明客户端元数据网址跟着 `dcrPolicy` 关
- 规矩「新表里没有姓名」 · 表名、客户端名字列算不算 · 改了 spec：扫描时客户端表的名字列除外

## 实施 · 2026-12-16

测试作者提交：9beb3933
测试作者提交：57edc559

- owner「按建议，限制个人令牌，保留现有 CI」「允许本轮隔离测试和复测」「mcp-consent 保留 D2=A，增加事务保护」。仅临时本机合成环境，不触及真实客户端、飞书或线上。
- 验收 14 的个人令牌优先、独立配置、README 在旧实现失败。修后取数与兼容测试 13 项通过。发现和授权旧配置报错，缺注册模块。新增客户端表和隔离注册空间后，发现、并发注册、过期清理、迁移兼容和存储约束定向 26 项通过。
测试改动：tests/core/web-migration.pg.test.ts、tests/core/drop-biz-prefix.pg.test.ts、tests/core/drop-biz-prefix-pglite.test.ts、tests/support/rename-map.ts · 历史权限快照 · 对旧对象保留逐项精确比较，新增客户端表另测实际权限。迁移列表同步增加新迁移。

测试作者提交：4dac931a

- 旧授权入口缺失时，授权流程的 6 条用例返回 404。集成后本机确认页与说明文件 10 项通过，Chrome 拒绝、允许、缺防跨站凭据 3 项通过。隔离的真 Casdoor 28 项通过，含合成账号重新登录、续期与重用、并发、更换角色、移除角色、停用。此项不代替飞书和真实客户端走查。
- 真库首轮发现注册用数据库时钟、确认用可注入时钟，模拟 30 天后注册的新客户端误报过期。确认改用注册表同一时钟。全套真库首次 157/159，新增授权表跨注册空间的外键不符合每个键都带本租户的约束，去掉该外键，保留事务内锁定注册与更新，凭据到授权的外键都包含租户。另一个是旧库测试仍按 3 个迁移计数。修复后重测 4 文件 28 项通过，含经 MCP 请求写工具再用同一个人登录时自批被拒、同事可以批准。
测试改动：tests/server/mcp-consent-flow.test.ts · 验收 10 · 按已有会话契约将非法 Cookie 精确断言为 400，不要求按缺少 Cookie 的 303 处理。
测试改动：tests/server/mcp-consent-flow.pg.test.ts · 验收 12 · 跨会话表单按契约先回 403，另用本人有效表单核对别人的编号回 404。验收 9 自批场景改经 MCP 实际发起。
测试改动：tests/browser/mcp-consent.spec.ts · 验收 7、8 · 只替代上游登录跳转，表单 POST 由浏览器直接提交。
测试改动：tests/core/drop-biz-prefix-legacy.pg.test.ts、tests/core/install.pg.test.ts、tests/core/migrate-encoding.pg.test.ts、tests/core/web-migration.pg.test.ts、tests/core/drop-biz-prefix.pg.test.ts、tests/support/rename-map.ts · 迁移数与旧权限快照 · 增加到 5 份迁移，原对象保持精确对比，授权与凭据表另测强制行级隔离与每个角色的列权限。
