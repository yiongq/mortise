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

## 评审 · 2026-12-16 · 审过 b622a5c9
结论：不通过    评审：对照 spec、突变各用独立上下文（均为 GPT-6.3 Astra high），汇总评审（GPT-6.3 Astra high）只读评审包和两份原文。基线为 origin/main ef52a57e。3 条 major 尚无处置，验收 15（live）及当前提交的 CI 旧代码和三组突变重放未核实。未开自动合并。
突变：共 16 个，首跑已确认存活 0 个，另有 2 个待全量核实。M1–M14 每个均在独立工作树逐项改动、定向运行、还原，断言全部检出。M7 覆盖缺表单令牌的错误响应，M8 覆盖 60 秒失效，M10 覆盖未登录时的跳转状态，M11 覆盖上游暂不可用。M15、M16 定向仍绿，待核实，未登记检出文件。
发现：
- [major] 个人取数令牌首次核对的起点晚于上次公司登录。依据定级表「违反任何一条验收」，验收 13 和接口第 5 节要求自上次向 Casdoor 核对起满 15 分钟即复核。证据：在本机 PGlite 和 `tests/server/mcp-consent-flow-fixture.ts` 的 `startConsent` 上，正常登录并打开个人页，合成时钟前进 120 秒再生成，之后前进 780 秒首次读取本人演示行，返回 200，`upstream.calls` 仍为 0。再前进 120 秒读取才变成 1。`packages/server/src/oauth-grants.ts` 的 `insertGrant` 将 `checked_at` 和 `created_at` 同取为提交生成时刻，`authenticate` 按前者计时。现有验收 13 在登录和生成之间没有推进时钟。
- [major] 元数据网址不变而客户端改名后，新授权在列表里仍显示首次授权的旧名字。依据定级表「违反任何一条验收」，验收 12 要列出每条授权的名字，接口第 2 节规定名字以说明文件为准。证据：同一本机夹具连续两次使用同一个合成元数据网址，名称依次为 Desktop、Desktop Pro。两次确认页各显示当次名称，两次允许返回 303，兑换返回 200。第二次打开 `/oauth/grants`，两行标题均为「Desktop（已核实：vendor.example）」。`packages/server/src/oauth-grants.ts` 的 `insertGrant` 对相同编号执行 `ON CONFLICT (tenant_id,id) DO NOTHING`，`list` 仅按编号取首次名称。
- [major] 验收 13 的授权列表断言在没有任何个人授权时也成立。依据定级表「违反任何一条验收」的测试覆盖要求。证据：在上述本机夹具生成个人令牌之前，`/oauth/grants` 只有 Desktop 一行，`html.includes("个人取数令牌")` 已为 true。`packages/server/src/oauth-views.ts` 的 `renderGrants` 固定显示「管理个人取数令牌」链接。`tests/server/mcp-consent-flow.pg.test.ts` 的「个人取数令牌只显示一次」只检查这一子串，实际作废取自个人页，没有核对授权列表新增行及其撤销入口。
  - 对照 spec 与突变视角都报告了验收 13 的列表断言问题。定级表里没有对应的行专门规定断言漏检，合并取较高的 major。验收 12 的最近使用时间仍按建议记录。突变视角原文如下。
    [建议] 验收 12、13 的授权列表断言可能漏掉最近使用时间和个人取数令牌条目。证据：`tests/server/mcp-consent-flow.pg.test.ts` 在授权已成功使用后仅匹配「最近使用」标签，个人令牌列表仅匹配「个人取数令牌」，而 `packages/server/src/oauth-views.ts` 的 `renderGrants` 常驻「管理个人取数令牌」链接。分别将 `grantList` 的时间值固定为「尚未使用」、将 `renderGrants` 的列表改为 `grantList(items.filter((item) => !item.personal))` 时，该测试文件各 14/14 仍通过。仅定向验证，尚未核实全量，不计作存活。未发现原实现违反验收，按定级表建议级记录。
- [建议] 验收 2 未直接验证「清掉后用原编号申请授权显示错误页」。`tests/server/mcp-consent-registration.pg.test.ts` 的「注册的限量和过期删除」只查清理后剩余编号，`tests/server/mcp-consent-flow.test.ts` 的「未知客户端和地址不符同一错误页」传入 `absent`，在 `packages/server/src/oauth-metadata.ts` 的 `authorization` 进入数据库查询前即被格式检查拒绝。可将已清理编号带回实际授权请求并核对 400、无跳转。
- [建议] 带查询参数的合法跳回地址可能被重新编码。证据：本机按原地址 `https://<回调域名>/callback?x=abc%20d&v=~v` 注册并授权，303 Location 在附加授权码之前的部分是 `https://<回调域名>/callback?x=abc+d&v=%7Ev`。`packages/server/src/oauth-metadata.ts` 的 `clientLocation` 通过 `URL.searchParams` 重写了原查询串。注册与授权输入的逐字校验仍成立，只有依赖原查询字节的客户端会受影响。

对照 spec 视角的核验范围：已读验收 1–15、迁移和回退说明、tamper 所列改动与测试断言。4 个定向合成测试文件共 18 项通过，含真实 Python 子进程和本机 HTTP。上述额外观察使用本机 HTTP、PGlite 与合成上游。未运行真 Postgres、真 Casdoor、浏览器、验收 15 或 CI，未核实 red-on-base 和三组 mutants。本视角未做突变。

### 突变 M1 · mcp-consent 验收 1 · 门禁 test
文件：packages/server/src/oauth-registration.ts
测试：tests/server/mcp-consent-registration.test.ts
原文：
```
registration_endpoint: issuer + REGISTER,
```
改成：
```
registration_endpoint: REGISTER,
```

### 突变 M2 · mcp-consent 验收 2 · 门禁 test:pg
文件：packages/server/src/oauth-registration.ts
测试：tests/server/mcp-consent-registration.pg.test.ts
原文：
```
authorized_at IS NULL) < 500 AND
```
改成：
```
authorized_at IS NULL) <= 500 AND
```

### 突变 M3 · mcp-consent 验收 3 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
expires = now() + 600_000
```
改成：
```
expires = now() + 900_000
```

### 突变 M4 · mcp-consent 验收 4 · 门禁 test
文件：packages/server/src/oauth-views.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
<code class="redirect">${client.redirectUri}</code>
```
改成：
```
<code class="redirect">${new URL(client.redirectUri).origin}</code>
```

### 突变 M5 · mcp-consent 验收 5 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
!tools.length
```
改成：
```
!tools
```

### 突变 M6 · mcp-consent 验收 6 · 门禁 test
文件：packages/server/src/oauth-views.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
说明文件来自 ${domain}
```
改成：
```
说明文件来自 ${host}
```

### 突变 M7 · mcp-consent 验收 7 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
const form = await parseWebForm(c.req.raw, ["csrf", "request", "decision"]);
```
改成：
```
const form = await parseWebForm(c.req.raw, ["csrf", "request", "decision"]);
    if (!form.csrf) return invalid(c);
```

### 突变 M8 · mcp-consent 验收 8 · 门禁 test:pg
文件：packages/server/src/oauth-grants.ts
测试：tests/server/mcp-consent-flow.pg.test.ts
原文：
```
new Date(now().getTime() + 60000)
```
改成：
```
new Date(now().getTime() + 90000)
```

### 突变 M9 · mcp-consent 验收 9 · 门禁 test:pg
文件：packages/core/src/call-audit.ts
测试：tests/server/mcp-consent-flow.pg.test.ts
原文：
```
{ clientId: o.principal.clientId }
```
改成：
```
{ client_id: o.principal.clientId }
```

### 突变 M10 · mcp-consent 验收 10 · 门禁 test
文件：packages/server/src/web-routes.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
if (!session) return c.redirect(loginLocation("/approvals"), 303);
```
改成：
```
if (!session) return c.redirect(loginLocation("/approvals"), 302);
```

### 突变 M11 · mcp-consent 验收 11 · 门禁 test:pg
文件：packages/server/src/oauth-grants.ts
测试：tests/server/mcp-consent-flow.pg.test.ts
原文：
```
if (result === "unavailable") return failure("temporarily_unavailable");
```
改成：
```
if (result === "unavailable") return failure();
```

### 突变 M12 · mcp-consent 验收 12 · 门禁 test:pg
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.pg.test.ts
原文：
```
renderMessage({ title: "找不到授权", message: "找不到这条授权。" }), 404
```
改成：
```
renderMessage({ title: "找不到授权", message: "找不到这条授权。" }), 403
```

### 突变 M13 · mcp-consent 验收 13 · 门禁 test:pg
文件：packages/server/src/oauth-grants.ts
测试：tests/server/mcp-consent-flow.pg.test.ts
原文：
```
grant.checked_at.getTime() >= 900000
```
改成：
```
grant.checked_at.getTime() >= 600000
```

### 突变 M14 · mcp-consent 验收 14 · 门禁 test
文件：skill-packs/manufacturing/skills/morning-plant-pulse/scripts/mortise_fetch.py
测试：tests/skill-packs/manufacturing/mcp-consent-fetch.test.ts
原文：
```
if actor_token:
```
改成：
```
if actor_token is not None:
```

### 突变 M15 · mcp-consent 验收 12 · 门禁 test:pg
文件：packages/server/src/oauth-views.ts
原文：
```
${item.lastUsedAt ? formatTime(item.lastUsedAt.toISOString()) : "尚未使用"}
```
改成：
```
尚未使用
```

### 突变 M16 · mcp-consent 验收 13 · 门禁 test:pg
文件：packages/server/src/oauth-views.ts
原文：
```
${grantList(items)}
```
改成：
```
${grantList(items.filter((item) => !item.personal))}
```

## 实施 · 2026-12-16

- 首轮复现提交 6527781d。两份真库测试 22 过、3 失败，分别为登录两分钟后生成个人令牌、同一说明网址先后改名、跳回查询参数原始编码。修复后 25 项通过。个人令牌的 checked_at 取公司回调校验完成的时间，created_at 仍为点击生成时刻。元数据文档的名称仅在客户端表按授权分别保存，发给客户端的编号与审计编号仍是原网址。授权列表对新增行的名字、撤销入口和已使用时间逐项断言，已清理编号实测返回 400 且不跳转。
- 本地 Chrome 合成预演已覆盖登录回调、确认、无工具、核实来历、拒绝、允许、撤销、个人令牌生成与作废。录制前在浏览器收到页面前遮掉令牌，个人令牌实际读写边界另由真库测试核对。现场走查、真实客户端和飞书仍待确认。
测试改动：tests/browser/helpers.ts、tests/browser/security.spec.ts · 03 验收 8、13 · 既有登录表单和参数 JSON 在折叠区域，实测旧测试直接填写与读原文失败。先按页面展开，再保留全部原有断言。
测试改动：tests/browser/mcp-consent.spec.ts · 验收 7、8 · 浏览器参数记录检查不接受任意路径拼接，改为只把公开授权参数逐项传给导航。

## 实施 · 2026-12-16

- 更正说明：首轮评审的跳回查询参数证据中，仅将两处合成主机名改为「<回调域名>」，保留原查询串、证据和评审结论。公开文档检查要求使用域名占位符。owner 在 Codex 对话中授权「允许，只更正这两处并追加说明」。

## 评审 · 2026-12-16 · 审过 bdade6ae
结论：通过    评审：第 2 轮复审，增量：只看 b622a5c9..bdade6ae。对照 spec、突变、汇总各用独立上下文，均为 GPT-6.3 Astra high。汇总核对了基于 origin/main ef52a57e 的评审包、两份复审原文及本机测试输出。包头 155539e9 相对被审提交仅更正 log.md 的域名占位符并追加说明。未开自动合并。
突变：本轮新增 0 个。首轮 16 个，确认存活 0 个，M1–M14 首轮已检出，M15、M16 首轮仅定向仍绿，未据此判为存活。补强断言后，两项均由 tests/server/mcp-consent-flow.pg.test.ts 实际检出。在 bdade6ae 和隔离 PostgreSQL 18.6 上基线 17/17 通过，按 236ad701 记录逐个重测，每次仅对应一项失败，其余 16 项通过。
发现：
- [major] 个人令牌首次核对时间 · 证据：按首轮 PGlite 用例重新登录，延后 120 秒生成，再过 780 秒首次读取，上游核对次数已是 1，再过 120 秒仍为 1。`resume` 记录公司回调时刻，`insertGrant` 单独写入 `checked_at`，生成和到期仍以签发时刻计算。真库日志中停用场景修前返回 200，修后通过第 899 和 900 秒的断言。 · 已修 bdade6ae
- [major] 同一元数据网址改名后授权列表保留旧名 · 证据：按首轮夹具复跑 Desktop、Desktop Pro，两次允许均为 303，换码均为 200，列表两个名称各出现一次。`registryKey` 在写入和列表查询中一致，授权及换码仍用原始客户端编号。 · 已修 bdade6ae
- [major] 个人授权列表断言误中常驻链接 · 证据：对照 spec 和突变视角均已核实验收 13。原夹具生成前页面仍有管理链接，新断言改查新增的唯一撤销路径及所在行的完整标题。比较生成前后新增的撤销入口，并在对应行检查标题。M16 隐藏个人授权行后，新增入口为 0，预期 1，常驻管理链接已无法让断言误过。 · 已修 6527781d
- [建议] 验收 12 最近使用时间断言 · 证据：对照 spec 和突变视角均已核实。断言限定在 Workstation 行并要求实际日期和时间。核对工具调用后 Workstation 所在行的时间格式。M15 固定显示「尚未使用」时，验收 12 的该行时间断言失败。 · 已修 6527781d
- [建议] 清理后按原编号授权的断言 · 证据：清理后带原编号和匹配的地址请求授权，检查 400、无 Location，并保留数据库剩余编号断言。 · 已修 6527781d
- [建议] 跳回地址查询串被改写 · 证据：首轮地址在允许后返回的原查询部分仍为 `x=abc%20d&v=~v`。拒绝场景在真库日志中修前失败、修后通过，断言同时核对原编码和本次唯一 state。 · 已修 bdade6ae

对照 spec 视角复跑本机 PGlite 和回环 HTTP，核对两份真库测试日志，修前 3 失败、22 通过，修后 25 通过。突变视角核对 grants、revocable、rows、renderGrants 和 grantList 调用关系。两个视角均未发现本轮修复引入退化。

验收 1–14 有对应测试。本机 pnpm check 通过，单元测试 1353 项、PostgreSQL 162 项、OAuth 28 项、浏览器 12 项均通过。验收 15（live）待 owner 现场确认。当前提交的 CI 旧代码验证、三组突变重放及 ci-ok 未核实。

## 实施 · 2026-12-16

- 修复后本机预演录制在 bdade6ae/consent-local.webm，演示用登录回调和客户端均为合成，个人令牌显示前已遮挡。实际操作覆盖拒绝、无工具、核实来源、允许、读取、撤销和个人令牌作废。验收 15 未执行。未将预演计作 owner 验收。
- 本机全套浏览器复测中出现过一次等待响应超时、一次服务收尾超时，保留已有时限，最终一轮 12 项通过。已核对临时容器清理，未启动真实客户端、未连飞书或线上。当前分支未推送。

## 实施 · 2026-12-17

- owner 授权「允许两款真实客户端做本机隔离联调和复测」「先完成本机真实客户端联调，准备好上线方案再确认」。在 ca69f72f 验证 Codex 和 Claude Code，详见 evidence.md 的 P2。未使用真实企业账号、飞书、线上服务或付费模型。Mac 上临时目录无法排除钥匙串提示，已停止本机客户端进程，转到断网临时容器复测。容器、临时配置、测试服务和数据库均已清理。
- 本机脱敏记录保留在本规格本地走查目录的 p2 下。codex-dcr、claude-linux 记录指定注册方式的对照，两份 snapshot 记录原始公开文件和请求的差异。两组 variant、variant-deny、pair 记录仅公布动态注册后的读、续期、撤销、拒绝和双读。发现接口未改，验收 15 待现场确认。

### 上线与回退预案（未执行）

1. 先确定发现接口，按决定补契约测试、文档和独立评审，用两款客户端从空配置按 README 复测。经授权推草稿 PR，核对当前提交的旧代码验证、三组突变和 ci-ok，合入后再安排部署窗口。
2. 部署需另获授权。本机部署配置未启用 `oauth.authorizationServer`。按运维手册「开启 MCP 客户端授权」核对公司登录、资源同源、网页应用续期轮换及至少 720 小时有效期。保留旧接入和独立回退配置。仓库外准备专用签名、加密钥匙并分开备份。先将个人取数工具列表留空，核对真实读工具后再启用。重新生成配置后复核新增段。
3. 按运维手册「发版和部署（升级）」保留旧镜像，确认双库 backup_ok 后停服务、迁移并记录条数，核对 0004 和 0005，重启后检查就绪、发现地址和原审批入口。任一前提不成立就停止切换。
4. 逐次获准后做真实公司登录和验收 15，两款客户端各自只填地址，核对确认页和本人读表结果，网页撤销后再读应要求认证且不新增成功读取。另测 Claude Code 沙箱取数。未通过不宣布上线完成。
5. 优先移除新增配置并恢复各组织非空的旧客户端列表，重启服务，确认新令牌不再受理。无实际旧应用时先保留审批页，创建旧应用另行确认。若需回退二进制，按「回滚」区分迁移条数。有迁移时须先确认恢复备份会丢失升级后的审批、审计和会话，再另行授权恢复。

单点核对：ca578573 · 对照本机脱敏日志核对 evidence.md、log.md 和 plan.md 的 P2 记录。两款客户端默认接入均在确认前返回 400。仅公布动态注册的试验限于本机转发层，读、续期、双读、拒绝和撤销结果与记录一致。发现接口未改，验收 15 和部署均未执行 · 通过

## 实施 · 2026-12-17

- 根据 owner 对 mcp-consent 的点名批准，发现接口只公布动态注册。保持显式客户端元数据校验、回跳逐字匹配和旧接入不变。
测试改动：tests/server/mcp-consent-registration.test.ts · mcp-consent 验收 1: 发现和元数据 · 按新约定要求字段完全缺省，原断言要求为 true。用旧实现运行时该断言失败，其余两项通过。
- 改动后两款客户端从空配置连接真实发现接口，均注册成功。浏览器允许、读取、服务时钟推进 901 秒后续期和再次读取、撤销后调用被拒，成功读取计数均为 1、2、2。Claude Code 拒绝一次后退出。Codex 添加时在拒绝后又发起注册，第一次试跑只处理第一个链接，复测拒绝两个请求后命令明确报拒绝，均未换取令牌。已写入技能包 README。
- 本规格本地走查目录 dcr 下的 red、green 为定向测试，codex、claude、codex-deny-repeat、claude-deny 为联调记录。两款客户端在隔离容器运行，使用合成登录、临时 PGlite 和真实 Chrome。Claude Code 使用终端回填和本机模拟模型，Codex 通过 app-server 调读工具。未调用外部模型或飞书。临时客户端、容器、浏览器和数据库均已清理。
- 变更范围仅为 discovery 的注册能力声明及其测试和文档。只支持元数据网址的客户端无法自动发现该能力，显式传入时仍走原校验。用验收 1 断言动态注册地址完整且声明字段缺省，保留旧配置与验收 6 的元数据校验测试。无数据库、登录配置或令牌逻辑改动。
- 首轮全量检查中，验收 14 的 README 用例失败。添加示例时遗漏了只填地址和首次在浏览器授权的说明。已补回说明，保持验收 14 测试不变。

## 评审 · 2026-12-17 · 审过 140713fc
结论：通过    评审：第 3 轮复审（最后一轮），增量：只看 bdade6ae..140713fc。对照 spec、测试与突变、汇总各用独立上下文，均为 GPT-6（high）。汇总核对了机器评审包、两份复审原文、增量及本机日志。未开自动合并。
突变：本轮新增 0 个。首轮 16 个，首跑确认存活 0 个。M1–M14 首轮已检出，M15、M16 首轮仅定向仍绿，补强断言后第二轮均已检出。本轮保留验收 1 的完整网址断言，仍能识别 M1 的相对注册地址。M2 的注册上限及其余突变对应的代码与断言未改。本轮未重放。
发现：
- [major] 个人令牌首次核对时间 · 证据：按首轮 PGlite 用例重新登录，延后 120 秒生成，再过 780 秒首次读取，上游核对次数已是 1，再过 120 秒仍为 1。`resume` 记录公司回调时刻，`insertGrant` 单独写入 `checked_at`，生成和到期仍以签发时刻计算。真库日志中停用场景修前返回 200，修后通过第 899 和 900 秒的断言。 · 已修 bdade6ae
- [major] 同一元数据网址改名后授权列表保留旧名 · 证据：按首轮夹具复跑 Desktop、Desktop Pro，两次允许均为 303，换码均为 200，列表两个名称各出现一次。`registryKey` 在写入和列表查询中一致，授权及换码仍用原始客户端编号。 · 已修 bdade6ae
- [major] 个人授权列表断言误中常驻链接 · 证据：对照 spec 和突变视角均已核实验收 13。原夹具生成前页面仍有管理链接，新断言改查新增的唯一撤销路径及所在行的完整标题。比较生成前后新增的撤销入口，并在对应行检查标题。M16 隐藏个人授权行后，新增入口为 0，预期 1，常驻管理链接已无法让断言误过。 · 已修 6527781d
- [建议] 验收 12 最近使用时间断言 · 证据：对照 spec 和突变视角均已核实。断言限定在 Workstation 行并要求实际日期和时间。核对工具调用后 Workstation 所在行的时间格式。M15 固定显示「尚未使用」时，验收 12 的该行时间断言失败。 · 已修 6527781d
- [建议] 清理后按原编号授权的断言 · 证据：清理后带原编号和匹配的地址请求授权，检查 400、无 Location，并保留数据库剩余编号断言。 · 已修 6527781d
- [建议] 跳回地址查询串被改写 · 证据：首轮地址在允许后返回的原查询部分仍为 `x=abc%20d&v=~v`。拒绝场景在真库日志中修前失败、修后通过，断言同时核对原编码和本次唯一 state。 · 已修 bdade6ae

两个视角均未发现新增 blocker 或本轮引入的退化。上一轮 3 项 major 和 3 项建议的处置仍成立。末次提交仅把证据引用移至说明回跳端口差异的修订记录，未改 owner 原话、验收要求或兼容性限制（见 evidence.md 的 P2）。

- `packages/server/src/oauth-registration.ts` 的 `discovery` 仅移除元数据能力声明，HTTP 调用方直接返回发现结果。动态注册、显式元数据校验、跳回地址逐字匹配和旧配置保持原样。
- 验收 1–14 均有对应测试。验收 1 新断言在旧实现返回 `true` 时失败，修改后定向测试 3 项全过。验收 14 首跑失败后只补回 README 说明，原测试未改。最终 `pnpm check` 通过，100 个文件、1353 项单测全绿。
- 两款客户端均注册成功（201）。允许后首次读取、续期再读和撤销后读取的成功计数依次为 1、2、2。Claude Code 拒绝一次，Codex 拒绝两次，均无换令牌请求，成功读取为零（见 evidence.md 的 P2）。

本机合成登录不计入验收 15（live），仍待 Mac 现场及真实公司登录。当前提交的 CI 旧代码验证、三组突变重放和 `ci-ok` 未核实。

## 实施 · 2026-12-17

- 按 owner 指令推送 0ba7567e，创建草稿 PR #63。CI 49925461268 已结束。checks 通过（1,353 项），pg 通过（162 项），镜像构建通过，规格检查 0 拦、42 警。ci-ok 失败。
- red-on-base（153874995562）通过旧代码基线，覆盖变更测试后重跑 test 时报告「测试进程异常」，未给出具体用例，无法判定。
- mutants 三组（153874995615、153874995353、153874995481）均在 test:pg 基线报「未找到测试」，未完成 16 项重放。分组 1 和 3 分别记录了 4 项和 2 项重放，分组 2 在首项前中止。工作流只在独立 pg 任务提供 PostgreSQL 服务和 TEST_DATABASE_URL，mutants 未提供。下一步核对真库环境和旧代码重跑的底层错误。本轮未改门禁或重跑。

## 实施 · 2026-12-17

- owner 在主会话确认「按你的建议推进，先把这两个 CI 问题修了，推送后再跑一遍 CI」「批准 PR #63 增加一轮 CI 修复专项复审」。仅调整工作流和测试，部署及业务代码不动。
- CI 的 mutants 矩阵每组复用 pg 的服务定义，在各自的 runner 启动独立 PostgreSQL 18.6，只有重放步骤接收临时库连接地址。风险是任务可能等不到数据库就绪，保留健康检查和失败拦截。工作流契约测试修前因缺服务及连接配置失败，修后连同真库门禁契约共 21 项通过。
- 在 ef52a57e 的隔离源码副本定向复现：Vitest 全项目类型检查找不到两个新增模块，出现两条未处理错误。旧配置拒绝启动服务，整组初始化失败还导致 6 条用例跳过。修后选取工作流、授权和类型契约共 5 个文件复测，旧代码 13 条失败、18 条通过，无跳过、无未处理异常。导入失败不能作为断言失败证据。当前分支 pnpm check 通过，100 个文件共 1353 项。完整旧代码验证与三组突变仅在 CI 执行。
测试改动：tests/repo/ci-workflow.test.ts · ci-replay 验收 2、4 · 复现缺少真库配置。保留对任务结构、分组和基线的原有检查，增加服务、端口、健康检查和连接串断言。
测试改动：tests/server/mcp-consent-flow.test.ts · 验收 3 至 7、10 · consent 在用例内复用一次启动结果，建库仍在 beforeAll，正常结束关闭服务，启动失败由 startConsent 清理。保留六条用例和全部断言。
测试改动：tests/server/mcp-consent-metadata.test.ts、tests/server/mcp-consent-registration.pg.test.ts · 验收 6、2 · 在使用处按最小调用签名加载真实模块，避免旧代码缺少模块让类型检查中止。模块签名漂移需靠调用验证，加载失败会让用例失败，不能满足预期拒绝的断言。

## 评审 · 2026-12-17 · 审过 0561462a
结论：通过    评审：第 4 轮 CI 修复专项复审（最后一轮），增量：只看 140713fc..0561462a。owner 原话「批准 PR #63 增加一轮 CI 修复专项复审」。对照 spec 与 CI 工作流、测试与突变、汇总各用独立上下文，均为 GPT-6（high）。未开自动合并：PR #63 改了门禁文件 `.github/workflows/ci.yml`，由 owner 合并。
突变：本轮新增 0 个，未在本机重放。首轮 16 个，首跑确认存活 0 个。M1–M14 首轮已检出，M15、M16 首轮仅定向仍绿，补强断言后第二轮均已检出。
发现：
- [major] 个人令牌首次核对时间 · 证据：按首轮 PGlite 用例重新登录，延后 120 秒生成，再过 780 秒首次读取，上游核对次数已是 1，再过 120 秒仍为 1。`resume` 记录公司回调时刻，`insertGrant` 单独写入 `checked_at`，生成和到期仍以签发时刻计算。真库日志中停用场景修前返回 200，修后通过第 899 和 900 秒的断言。 · 已修 bdade6ae
- [major] 同一元数据网址改名后授权列表保留旧名 · 证据：按首轮夹具复跑 Desktop、Desktop Pro，两次允许均为 303，换码均为 200，列表两个名称各出现一次。`registryKey` 在写入和列表查询中一致，授权及换码仍用原始客户端编号。 · 已修 bdade6ae
- [major] 个人授权列表断言误中常驻链接 · 证据：对照 spec 和突变视角均已核实验收 13。原夹具生成前页面仍有管理链接，新断言改查新增的唯一撤销路径及所在行的完整标题。比较生成前后新增的撤销入口，并在对应行检查标题。M16 隐藏个人授权行后，新增入口为 0，预期 1，常驻管理链接已无法让断言误过。 · 已修 6527781d
- [建议] 验收 12 最近使用时间断言 · 证据：对照 spec 和突变视角均已核实。断言限定在 Workstation 行并要求实际日期和时间。核对工具调用后 Workstation 所在行的时间格式。M15 固定显示「尚未使用」时，验收 12 的该行时间断言失败。 · 已修 6527781d
- [建议] 清理后按原编号授权的断言 · 证据：清理后带原编号和匹配的地址请求授权，检查 400、无 Location，并保留数据库剩余编号断言。 · 已修 6527781d
- [建议] 跳回地址查询串被改写 · 证据：首轮地址在允许后返回的原查询部分仍为 `x=abc%20d&v=~v`。拒绝场景在真库日志中修前失败、修后通过，断言同时核对原编码和本次唯一 state。 · 已修 bdade6ae

两个视角均确认上轮 3 项 major 和 3 项建议的处置仍成立，未发现新增 blocker 或本轮引入的退化。汇总核对了机器评审包、两份复审原文、增量和本机记录（ci63）。

- 突变分组缺少真库已修 0561462a。三个 runner 各自启动带健康检查的 PostgreSQL 18.6，`gate_env` 保留 `TEST_DATABASE_URL`。事件基线、分组、报告检查和 `ci-ok` 成功条件未变。修前契约测试因缺服务和连接变量失败，修后工作流及真库门禁契约 21 项全过（workflow-red、workflow-green）。
- 旧代码验证异常已修 0561462a。修前缺少两个模块，出现两条未处理错误，六项跳过（types-before、vitest-before）。修后旧代码定向执行 31 项，18 项通过、13 项失败，无跳过。按 `is_assertion` 核对，只有工作流契约和验收 13 两项属于断言失败，七项配置拒绝和四项导入失败均不计入。定向证据不足时仍须回退全量（vitest-final-base）。
- `consent` 保留六项用例及原断言，启动失败由 `startConsent` 清理。两处 `vi.importActual` 在断言前加载真实模块，加载失败不会满足预期拒绝的断言。验收 2 保留清理后按原编号授权和数据库断言。
- 本机 `pnpm check` 通过，100 个文件共 1,353 项单测全绿。复审前五项拦截均因工作流和四个测试文件变更待复审（check、preflight）。验收 1–14 有对应测试，验收 15（live）仍待现场验证。修复后的真库测试、完整旧代码验证、三组共 16 项突变及 `ci-ok` 待同一提交的 CI 日志核实。

## 实施 · 2026-12-17

- PR #63 推送 0561462a 和 e56070e9 后，Actions 49928575654 全部 9 项成功。已确认 PR 和运行的提交同为 e56070e9，重放基线同为 ef52a57e。单元 1353 项、真库 162 项全过，镜像构建通过，规格检查 0 拦、47 警，ci-ok 的六个依赖均成功。
- 旧代码验证 153885776298 处理 22 个测试文件，旧代码上 5 条断言失败，0 拦、0 警。突变 153885776703、153885776853、153885776758 分别检出 6、5、5 个。核对 M1 至 M16 每项恰好一次，0 存活、0 过期或不合格、0 回退。未把合成联调或 CI 计作验收 15。

## 实施 · 2026-12-17

- 按 owner 指令手动合并 PR #63。main 的 05c60855 与审过的 e56070e9 文件树一致。Actions 49937480966 首轮检查、真库、镜像、规格检查通过，四个重放任务按 push 规则跳过后，保存不存在的 pnpm 缓存目录时失败。真库任务写好缓存后只重跑失败项，第二次全部 9 项成功，未修改门禁。冷缓存时仍可能复现。重放证据以 PR 的 49928575654 为准。
- 从 05c60855 的 Git 归档构建发布镜像，用临时密钥在断网容器里预检授权配置，识别 10 个工具。保留旧接入，个人取数令牌暂不开放。

## 实施 · 2026-12-20

线上操作：2026-12-20 · 核对线上库、备份、迁移并切换至 05c60855 · 「那就你接着推进 MCP 部署和真实飞书联调，允许这次线上库核对、备份、迁移和短暂停服升级」
- 上线前 3 条迁移校验一致，待投递 0。网页应用回调、授权码、续期轮换和 720 小时有效期核对通过。双库 backup_ok，pg_restore 可完整读取两份归档，未做实际还原。专用密钥与配置另行加密备份并核对解密结果，保留切换前镜像和配置。
- 新增 2 条迁移，库中共 5 条，5 张授权表齐全。serve、worker 均使用发布镜像且健康，未重启数据库、登录服务和隧道。公网健康检查及两个发现入口均 200。签发方、资源、动态注册和授权端点匹配，未公布客户端元数据文档。保留旧客户端，个人令牌签发关闭。
线上操作：2026-12-20 · Mac 上 Codex 0.177.3 临时配置按 README 只填地址，动态注册成功，owner 已看到确认页，列出 9 个读工具 · 「允许 Codex 本次连接和飞书登录，我来确认授权」

- 更正上一条确认页计数。服务配置 9 个查询工具，owner 账号的授权截图只列 8 个读工具，未列保养计划。已确认临时 Codex 收到本机回调并报告登录成功。未独立区分重新扫码和复用已有公司登录状态。
线上操作：2026-12-20 · 经本次临时 Codex 调用一次 feishu_site_profile_search，limit 为 1，成功返回 1 行。仅记录结果和行数，未发模型请求 · 「允许本次 Codex 读 1 行演示表」

## 实施 · 2026-12-20

- 授权确认页和管理页改前只在确认时列出工具名称，管理页没有权限明细。改后两页共用权限分组、计数与工具原名，按每条授权最近核对的角色独立计算，个人令牌再受只读名单约束。客户端名和身份来源仍由实际注册或元数据决定。未改签发、登录、回调和撤销流程。
- 确认页新增断言在旧视图上 2 项失败。改后 pnpm check 通过，单元 1354 项。独立临时库 test:pg 163 项和 test:browser 12 项通过。合成桌面和窄屏覆盖只读、读写、空列表、长名称及展开工具名，证据 grant-ui。新界面尚未做线上验收。

## 评审 · 2026-12-20 · 审过 28ed4a76
结论：不通过    评审：客户端授权页 PR 第 1 轮（05c60855..28ed4a76），对照 spec 与测试契约、测试与突变、独立汇总均为新上下文 gpt-6.3-astra high。汇总只读机器评审包与两视角原文，两条 major 尚未处置。未开自动合并，评审未通过。
突变：新增 1 个，首跑存活 0 个。隔离副本中原版验收 4 定向测试通过，M17 将原始工具名换为显示名后，同一用例因缺少 feishu_parts_search 失败，登记如下。
发现：
- [major] 普通 MCP 授权漏列内置的只读工具，管理页还会把“仅能查审批状态”显示成“暂无可用工具”。依据定级表 major 行，验收 4 要按实际权限统计读写并能核对工具名，验收 12 要按每条授权显示权限。证据：`packages/server/src/http.ts` 的 `createHttpApp` 在普通 MCP 的 `tools/list` 中额外加入 `STATUS_TOOL`，`tools/call` 对该名称单独调用 `approvals.getApproval`。同一函数给授权页的 `allowedTools` 只遍历 `resource.oauth.tools`，该内置名称还被禁止注册。新 `packages/server/src/oauth-views.ts` 的 `scope` 直接用这份业务工具列表计数、列名、判断空态。`tests/server/oauth-mcp.pg.test.ts`「12 验收 4: 合法令牌的工具交集、Principal 和日志 integrationId」已断言没有业务工具的 reviewer 仍列出 `mortise_approval_status`。该用例使用旧令牌，两种令牌共用上述 MCP 处理器。按本次 `tests/server/mcp-consent-flow.pg.test.ts` 的「管理页按每条授权最近核对的角色展示工具」场景，用第一条授权续期所得的访问令牌调用 `tools/list`，对照同一行的「暂无可用工具」即可核对。基线管理页没有工具空态或计数。本项只涉及普通 MCP 展示，个人令牌仍应排除该工具，业务工具为空时仍应按验收 5 禁止新授权。
- [major] 管理页把允许写入一律说明成必须审批，免审或条件审批的角色会看到错误提示。依据定级表 major 行，验收 12 要按最近核对的角色和当前配置显示权限。证据：`packages/server/src/oauth-views.ts` 的 `scope` 仅凭 `effect === "write"` 生成「项写入 · 要审批」「新增记录，要审批」和原名后的审批提示。`packages/core/src/rbac.ts` 的 `loadRbacConfig` 允许空审批清单和条件规则，`packages/core/src/governance.ts` 的 `gateWrite` 在无审批规则或条件不成立时直接执行。`tests/core/governance.approval.test.ts`「01 验收 17: 整条调用按参数与信号分级，小额、免审角色及免审工具直通」有直接执行的断言。可在本地授权夹具仅把 requester 的 `approval` 改为空数组，保留 `demo_write`，对照管理页的「要审批」和该写调用返回的 `ok`。05c60855 的确认页已有固定措辞，管理页没有此提示。本次新增的管理页权限说明会让员工误以为保留该授权的写入必须经过人工批准。此项涉及展示准确性，未发现改变实际审批行为的代码。
- [建议] 对照 spec 与测试契约、测试与突变两视角合并。对照 spec 与测试契约视角原文如下。只读名单交集缺少能区分两种读取权限的测试样本。`tests/server/mcp-consent-flow-fixture.ts` 的 `startConsent` 只配置一个读工具 `demo_read`，它也在 `readTools`。新个人令牌行断言排除了写工具和未进入业务工具列表的内置工具，无法证明“角色允许但不在只读名单上的读工具”也被排除。另，验收 12 新增的无工具行只断言了空态，未核对此行的撤销表单，其他撤销用例使用有业务工具的授权。当前实现有名单过滤，撤销表单也独立于 `scope`，本项仅指测试缺口，未判定任何突变存活。 测试与突变视角原文如下。验收 12 可补两项独立断言。其一，tests/server/mcp-consent-flow.pg.test.ts 的「管理页按每条授权最近核对的角色展示工具」只验证 Writer A 没有工具，撤销测试用的是有工具的 Workstation。可在 Writer A 那一行提交撤销表单并断言撤销成功。其二，tests/server/mcp-consent-flow-fixture.ts 的 startConsent 仅提供 demo_read 和 demo_write，唯一读工具也在 readTools 中。个人令牌测试能够区分读写，无法独立验证「角色允许但不在只读名单内」的读工具被排除。可加一个名单外读工具作对照。现有实现 grantList 在权限展示后无条件渲染撤销表单，mountOAuthConsent 同时检查读类型和名单。两项是测试建议，未实测存活突变。

tamper 所指的两个测试文件分别新增 24 行和 29 行，没有删除或放宽断言。三个无法对照的测试作者提交均来自基线记录。未改门禁或项目规则。授权记录增加读取已有 principal 字段供视图计算，不改变存储格式、服务边界或技术栈，overview 无同步需要。 两视角所见本地摘要为单测 1354 项、Postgres 163 项、浏览器 12 项通过。未核实本提交的 test:oauth、live、CI red-on-base 与三组 mutants。

### 突变 M17 · mcp-consent 验收 4 · 门禁 test
文件：packages/server/src/oauth-views.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
<code>${name}</code>
```
改成：
```
<code>${toolLabels.get(name) ?? name}</code>
```

## 实施 · 2026-12-20

- 界面提交 28ed4a76 复测 test:pg 163 项、test:browser 12 项通过，临时数据库已清理。桌面、390 和 320 像素下检查只读、混合、长名称和空列表，未见横向溢出。
- 首轮建议已修 1ac2cdd3。新增无业务工具授权在同账号下单独撤销的断言，以及角色允许、个人名单外的第二个查询工具对照。最初测试尝试修改冻结配置导致测试本身失败，换为独立合成工具后，授权流程 18 项真库测试通过。两项 major 仍待审批展示约定和治理接口的 owner 决定，未发布。

## 实施 · 2026-12-20

- 按 owner「把自称去掉吧 我看没人这样做哈」移除确认页、管理页的名称后缀与帮助区。来源提示、跳回地址和本机提醒不变。客户端名称单独排版，域名标记仅按原条件由服务端生成。
测试改动：tests/server/mcp-consent-flow.test.ts · 验收 4、6 · 对照新文案检查名称、来源说明、域名标记与本机不误标，保留 HTML 转义检查。
测试改动：tests/server/mcp-consent-flow.pg.test.ts · 验收 12 · 检查列表无旧后缀和帮助，并核对两条已核实授权各自的名称和域名。
测试改动：tests/browser/mcp-consent.spec.ts · 验收 7、8 · 真实浏览器核对新标题和来源提示，保留完整地址、允许和拒绝检查。
- 修改测试后旧页面两项断言失败。更新页面后定向 7 项、pnpm check 1354 项、test:pg 163 项和 test:browser 12 项均通过。离线预览验证 Codex 和 Claude Code 合成名称、管理页、窄屏与长名称。未调飞书，未部署。首轮权限展示两项 major 仍未处置。

## 实施 · 2026-12-20

- owner「那就按你的建议，把 mcp-consent 剩下两个权限展示问题也修了，按真实审批规则展示，单列审批状态查询，继续验证」。首轮两项 major 涉及验收 4、12。旧实现定向验证有 6 项失败，覆盖缺失查询、写入统一标记和多系统角色。另有建议已由 1ac2cdd3 增补名单交集和独立撤销。
- 在 packages/core/src/governance.ts 的 createGovernance 增补只读 approvalMode。最初扩展 allowedTools 的可选参数触发原签名检查，随后在公开入口增加类型又触发导出清单检查。最终将审批类型留在内部模块，原签名、公开导出清单和两项契约测试不变。packages/core/src/guard.ts 的 writeApprovalMode 沿用 authorizeTool 解析系统角色，无条件规则优先，条件规则不在页面预判。
- packages/server/src/http.ts 的 createHttpApp 只给可用写工具附加分类。packages/server/src/oauth-views.ts 的 scope 按类列出工具，原名也带审批说明。普通客户端单列内置查询，与 MCP 及配置共用名称。个人令牌不展示查询，不改变授权、续期、审批执行或令牌权限。
测试改动：tests/server/mcp-consent-flow.test.ts · 验收 4、12 · 将固定「新增、要审批」改为核对实际写入分类、工具原名和独立查询。用合成写入对照免审直接成功、条件缺失及无条件规则进入审批。
测试改动：tests/server/mcp-consent-flow.pg.test.ts · 验收 12、13 · 原无工具提示改为核对角色变更后的实际 tools/list 仅含状态查询，保留撤销和只读名单检查，核对个人令牌没有查询标签。
- 定向 46 项通过。离线 Chrome 以 1080、390、320 像素检查合成只读、混合审批、仅状态、个人令牌、长名称与空列表，展开原名后无横向溢出。预览不含真实身份，未使用线上接入。
- 最终代码 pnpm check 1358 项单测、类型检查、test:pg 163 项、test:browser 12 项通过。本轮临时数据库随测试清理，未调飞书。

## 评审 · 2026-12-20 · 审过 98fbb320
结论：通过    评审：第 2 轮，增量：只看 28ed4a76..98fbb320，基线 origin/main 05c60855。对照 spec 与测试契约（gpt-6.3-astra high）、测试与突变（gpt-6.3-astra high）、汇总评审（gpt-6.3-astra high）分别使用独立新上下文。汇总核对复审包、机器评审包、两视角原文和追加的 OAuth 测试结果。未开自动合并：未获授权。
突变：本轮新增 0 个，首跑存活 0 个。上轮两项 major 的证据为代码与实际行为的对照，无存活突变待复验。未在本地整批重放。当前提交的 red-on-base 和三组 mutants CI 均未核实。
复审材料所附结果为单测 1358、浏览器 12、真库 163、OAuth 28 项通过。验收 15 为 live，本轮未执行。两视角均未发现修复导致的退化或新增 blocker。
发现：
- [major] 对照 spec 与测试契约、测试与突变两视角合并 · 证据：对照 spec 与测试契约视角原文如下。普通授权漏列内置审批状态查询 · 已修 98fbb320。packages/server/src/http.ts 的 createHttpApp 与 packages/server/src/oauth-views.ts 的 scope 共用 APPROVAL_STATUS_TOOL_NAME。两个页面按业务工具统计读写，另列只读查询及其原名。packages/server/src/oauth-consent.ts 的 mountOAuthConsent 仍以业务工具为空拒绝新授权，rows 按授权各自的 principal 计算权限。tests/server/mcp-consent-flow.pg.test.ts 验收 12 对同一条续期授权核对 tools/list 仅有 mortise_approval_status、管理页显示「仅可查询审批状态」且能独立撤销。验收 13 核对个人行不列状态查询。tests/server/mcp-consent-flow.test.ts 验收 4、5 核对业务计数、状态原名及无业务工具时不显示允许。 测试与突变视角原文如下。普通 MCP 授权漏列内置状态查询（验收 4、12）· 已修 98fbb320。tests/server/mcp-consent-flow.pg.test.ts 的验收 12 使用 Writer A 续期所得令牌核对 tools/list 恰好只有 mortise_approval_status，再逐行核对 Writer A 的「仅可查询审批状态」、原始名称和 Reader B 的业务读写与状态查询。packages/server/src/oauth-views.ts 的 scope 只对普通授权单列查询，明确不能批准或拒绝。packages/server/src/oauth-consent.ts 的 mountOAuthConsent 仍在渲染前按业务工具检查空列表，验收 5 仍验证没有允许入口。验收 13 对个人令牌行同时排除状态查询文案和原名。
- [major] 对照 spec 与测试契约、测试与突变两视角合并 · 证据：对照 spec 与测试契约视角原文如下。所有写入均显示必须审批 · 已修 98fbb320。spec 修订记录有 owner 点名同意按真实规则展示的原话，并在「对 00-baseline 的增补」登记只读 approvalMode。packages/core/src/governance.ts 的 createGovernance 先核对系统及写工具，packages/core/src/guard.ts 的 writeApprovalMode 复用 authorizeTool 选取目标系统角色，优先匹配无条件规则，再查条件规则。实际调用的判定未改。原 Governance 接口与包入口未改，生产入口 packages/server/src/cli/serve.ts 直接传递带此方法的治理实例。tests/core/roles.test.ts 核对目标系统、通配角色、信号规则及缺失角色。tests/server/mcp-consent-flow.test.ts 验收 4、12 对空规则、条件规则、条件在前的混合规则逐项核对两个页面和合成写入的 ok 或 pending 结果，条件样本按缺失字段进入审批。 测试与突变视角原文如下。写入一律标为要审批（验收 4、12）· 已修 98fbb320。tests/server/mcp-consent-flow.test.ts 依次用空审批清单、条件规则、条件与无条件规则并存的配置，对照实际写入返回 ok、pending、pending 和两页各自的分组、原名注释。tests/core/roles.test.ts 核对跨系统角色、通配角色、信号条件和不存在的角色。packages/server/src/cli/serve.ts 将 createGovernance 返回值直接传给服务，createHttpApp 只对允许的写工具取审批分类。writeApprovalMode 先匹配无条件规则，未计算调用信号，实际写入路径未改。spec 修订记录已列 owner 对两项修复的授权，并记载治理层按需提供分类。
- [建议] 对照 spec 与测试契约、测试与突变两视角合并 · 证据：对照 spec 与测试契约视角原文如下。名单交集及无业务工具时撤销 · 已修 1ac2cdd3，98fbb320 延续并调整空态断言。tests/server/mcp-consent-flow-fixture.ts 的 startConsent 仅在 extraRead 开启时加入角色允许、readTools 未列的 demo_catalog。真库验收 13 核对列表有该工具而个人行没有。验收 12 提交 Writer A 自己的撤销表单后只移除该行，Reader B 保留。 测试与突变视角原文如下。名单交集和无业务工具时撤销的两项测试缺口 · 已修 1ac2cdd3，98fbb320 保留。startConsent 仅在真库测试启用额外读工具 demo_catalog，角色有权读取，个人名单只含 demo_read。验收 13 核对同页有 demo_catalog 而个人行没有。验收 12 从 Writer A 行提取并提交撤销表单，核对 303 和刷新后 A 消失、B 仍在。
- [建议] 验收 4 新列明状态查询「不能批准或拒绝」。scope 已显示该句。tests/server/mcp-consent-flow.test.ts 的两页参数化用例检查了「审批状态查询」和工具原名，未直接断言这句限制。可在同一循环补一条文案断言。此项仅为测试建议，不影响本轮结论。 · 不修：只算建议

名称调整核对（对照 spec 与测试契约、测试与突变两视角原文）
- 期间追加的名称修改 f81d2bdf 已核对 owner 修订原话。identity 用 bdi 隔离名称，核实条件未改。确认页保留未核实来源提示、本机提醒及完整地址。验收 4、6、12 及 tests/browser/mcp-consent.spec.ts 对照名称转义、来源及已核实域名的独立标记，允许、拒绝和撤销表单仍在。
- 另核对 f81d2bdf 的名称调整。浏览器与服务测试仍检查名称按文字展示、来源提示、本机提醒、跳回地址与域名核实。没有发现由本次修复引入的退化或新的 blocker。

## 实施 · 2026-12-20

- 98fbb320 在隔离环境补跑 test:oauth，临时 Casdoor 和合成账号的 28 项测试通过，环境已清理。未使用真实客户端、飞书或线上服务。
- 第二轮评审 e1b5a7f7 的文案建议已在本轮离线预览逐项核对。两种客户端确认页与三条普通授权都含「不能批准或拒绝」及状态查询原名，个人令牌行两者均无。此次检查只覆盖本地预览，未增加长期文案断言。

## 实施 · 2026-12-20

- 草稿 PR yiongq/mortise#64，codex/mcp-grant-ui → main，7beeadba，基线 05c60855。Actions 50614924082 最终失败。checks、pg、image、spec-check 和三组 mutants 通过。三组日志 156179440769、156179440840、156179440802 分别检出 6、6、5 项，共 17 项，无存活或过期项。
- red-on-base 156179440989 在旧代码重跑 test 时报告「测试进程异常」，ci-ok 156180455640 因该前置任务失败。日志未提供具体用例。用临时基线副本仅替入 tests/core/roles.test.ts，与 tests/repo/core-contract.test-d.ts 定向运行，43 项通过、1 项失败、1 项未处理错误。新增用例直接导入旧版 packages/core/src/guard.ts 未导出的 writeApprovalMode，Vitest 报未处理的类型检查错误。未在本机整批重放，未改测试或门禁，未重推。

## 实施 · 2026-12-20

- owner「按你的建议推进，只修测试兼容性，推送后再跑一遍 CI」。不改业务代码、门禁、测试配置或权限。
测试改动：tests/core/roles.test.ts · mcp-consent 验收 4、12 · 从 guard 模块按运行时能力检查 writeApprovalMode，旧版缺少该函数时由断言明确失败。保留审批分类、系统角色、未知角色和工具声明不被修改的检查。
- 以 05c60855 为底的临时副本只替入上述测试，与类型契约用例定向核对。修前出现未处理的导出类型错误，修后仅缺少审批分类的 1 条断言失败，43 条通过，无类型或未处理错误。当前代码同组 44 条通过，pnpm check 1358 条单测和类型检查通过。完整旧代码门禁与突变留给 CI。
单点核对：8547b8d1 · tests/core/roles.test.ts 改用模块导入，旧版缺少 writeApprovalMode 时由用例断言失败，保留原有审批分类和角色边界断言。已核对旧版与当前版定向结果及 pnpm check 摘要 · 通过

## 实施 · 2026-12-20

- 草稿 PR yiongq/mortise#64，提交 66b9f30f，Actions 50616165903 已完成，全部 9 项成功。checks 156183361311 的 1358 项单测、pg 156183361597 的 163 项真库测试通过。spec-check 156183893303 为 0 拦截、36 条警告。
- red-on-base 156183361564 核对 5 个测试文件，旧代码触发 7 条断言失败，0 拦截、0 警告。mutants 156183361621、156183361513、156183361612 分别检出 6、6、5 项，17 项均检出，存活、过期或不合格均为 0。ci-ok 156184295878 通过。未合并、部署或执行真实客户端验收。

## 实施 · 2026-12-24

- 代码体检发现：`packages/server/src/oauth-consent.ts` 的 `mountOAuthConsent` 在登录前就把授权请求存进内存，一共 512 个、每个 10 分钟，匿名请求也占。复现测试先红：单组织和多组织都在第 513 次起回 503。
- 改法：授权请求并进 `sealOidcLogin` 的签名 Cookie，`createWebOidc` 的 `callback` 全部检查通过后，`resume` 才存进内存。审批页自己的登录 Cookie 格式不变（仍是 8 段），带授权请求的是 9 段。选择组织页不再存东西，也不再用登录挑战 Cookie。`consentRequestId` 没用了，删掉。
- 实测：普通客户端的登录 Cookie 约 614 字节；`state` 到约 2,650 个字符（客户端名字 100 个汉字时约 2,360 个）才超过 4096 字节。
- 换版本那一刻正在登录的人，旧格式 Cookie 会被拒，要重新点一次授权；回退到旧版本时同样。
- 突变 M3 盯的那行代码没有了，等评审撤销、换新编号登记。
- 本机检查：`pnpm check` 1361 项通过。
- ae51f290 上另跑了 `test:pg` 163 项、`test:browser` 12 项、`test:oauth` 28 项，全部通过。用的是一次性 Postgres 和临时 Casdoor，跑完已删；没碰线上服务，没调飞书。
- 两个评审视角各自指出同样的两处测试缺口，8c399022 补上：发得出的最后一张 Cookie 不超过 4096 字节、下一个长度就是 400；10 分钟从发起登录算起。随后又补一条：别的公司会话拿来别人的编号，显示错误页。都只加断言，没改生产代码。把到期时间改成回跳时重算、漏算 Cookie 名字、上限改成 5000、去掉会话比对，四处改坏后测试都变红。

## 评审 · 2026-12-24 · 审过 ae51f290
结论：通过    评审：没登录不占授权名额这次改动的第 1 轮，基线 origin/main 2f04f516。对照 spec 和突变（Opus）、安全（Opus 5.6）、汇总评审（Opus 5.6）各用独立新上下文，没有另派反驳者。没有 blocker，两条 major 都已补测试。CI 没跑，验收 15 是 live，本轮没执行。未开自动合并：未获授权。
突变：两个视角共出 37 个。对照 spec 和突变视角 17 个，首跑存活 6 个（原文正文点到的存活突变有 7 个，和它的合计对不上，照录）。安全视角 20 个，首跑仍绿 9 个，其中 1 个由没跑的 `test:browser` 守，不算存活。两边返回 14 个突变块，登记 11 个，编号 M18 到 M28。改法相同、只登记一份的有两对：对照 spec 视角的 M18 和安全视角的 M33，对照 spec 视角的 M22 和安全视角的 M31。对照 spec 视角的 M24 和安全视角的 M30 效果相近，但改的是两个文件里的两处，分开登记。没登记对照 spec 视角的 M23（把 Cookie 上限判断改成 `if (false)`）：它在 86c85f0a 上会变红，但新加的 `while (response.status === 303)` 循环没有上界，要等请求长到服务器拒收才停，本机 7 次里 1 次是 5 秒用例超时、6 次是 `fetch failed`（测到的 4 次用时 4.4 到 4.6 秒）。CI 重放把用例超时当成无法判定并中止，慢一点的机器会卡在这里。上限由 M22 和 M26 守。首跑存活并登记的 4 个是 M22、M23、M25、M26，汇总在 86c85f0a 上逐个打上，都由断言检出，换回 ae51f290 的测试则全绿。其余 7 个也在 86c85f0a 上由断言检出。没跑整批重放。
编号对照（下面引的是各视角自己的编号）：对照 spec 视角 M18 到 M22 不变，M24 登记为 M23，M25 登记为 M24。安全视角 M30 登记为 M25，M32 登记为 M26，M34 登记为 M27，M35 登记为 M28。
发现：
- [major] 4096 字节的 Cookie 上限没有边界测试（对照 spec 和突变、安全两个视角都报，都定 major）。对照 spec 和突变视角：验收 16 的「放不进 4096 字节的 Cookie 时显示 400、不发 Cookie」没有边界测试。用例只有 2,000 和 4,000 个字符的 `state`，Cookie 大约是 3.2k 和 5.9k 字节，中间是空的。`packages/server/src/web-oidc.ts` 的 `start` 漏算 Cookie 名字的长度时，测试仍全绿。规范允许浏览器丢掉这种 Cookie，丢了员工登录回来就是 401 失败页，不是验收要的 400。安全视角：漏算 Cookie 名字，或把常量改大到 5000，测试都绿。两边定级依据都是定级表 major「违反任何一条验收」 · 证据：对照 spec 视角的存活突变 M22，实测原代码最大发出 4096 字节，突变后发出 4116 字节。安全视角的存活突变 M31、M32（同一类，合成一条），逐个加长 `state`，实测最大放行的「名字＋等号＋值」原代码 4096 字节，M31 是 4116，M32 是 5000。汇总核对：补的用例断言最后一张不超过 4096、下一个长度回 400 且不发 Cookie，期望值写死，打上这三个突变都变红 · 已修 8c399022
- [major] 授权编号「从发起登录起 10 分钟」没有测试守住（对照 spec 和突变、安全两个视角都报）。对照 spec 和突变视角定建议：第 3 节写「编号从发起登录起 10 分钟内有效」，测试分不出起算点，验收 3 只写「编号超过 10 分钟」，没被违反，所以不定 major。安全视角定 major：改坏后验收 3「编号超过 10 分钟显示错误页」（起点见「接口」第 3 节）不成立，这是普通改动会写出来的错。两边定级不同，按定级表 major 那行「违反任何一条验收或『一直要成立的规矩』」定 · 证据：对照 spec 视角的存活突变 M24，`resume` 改成从登录成功重新算 10 分钟，测试仍全绿，因为用例在发起登录和登录回来之间没有拨时钟。安全视角的存活突变 M30，原代码在发起登录后 601 秒（登录在第 590 秒完成）打开 `/oauth/continue` 回 400，突变后回 200，编号最长能活近 20 分钟。汇总核对：补的用例在登录前后各拨 300 秒，打上这两个突变都变红 · 已修 8c399022
- [建议] 跳回地址特别长的客户端能注册成功（201），授权却永远是 400。验收 16 的「授权请求太长」涵盖了它，但「代价和已知限制」只提到 `state`。可以在那一行补上跳回地址，或注册时就拒绝过长的地址（对照 spec 和突变视角） · 证据：实测约 3,000 个字符的 https 跳回地址，2f04f516 上回 303，ae51f290 上回 400。汇总核对：spec 那一行已补上跳回地址和「能注册，但授权不了」 · 已修 8c399022
- [建议] AGENTS.md 要求改已合入的接口先由 owner 点名批准。这次改了 00-baseline 增补里的登录 Cookie 和回跳白名单，修订记录引的原话只有「开始吧」，点名的内容在提问那一侧。评审包里看不出 owner 是否知道新增的 `state` 长度限制，合并前请 owner 确认一句（对照 spec 和突变视角，原处置是「不修：只算建议」，作者改成交 owner）。汇总核对：作者说已写进 plan「需要你」，86c85f0a 的 plan 那里只有换存放位置和新增验收 16，没提长度限制，不属实，待补 · 无证据 · 交 owner
- [建议] 名额被已登录的人占满时，新登录的员工收到 503，原来的审批页会话也被撤掉，新会话的 Cookie 又没发下来。`web-routes.ts` 的回跳处理先 `loginOidc`（撤旧建新），`resume` 才去占名额。只算建议：spec 接受「满了回 503」，而且要靠已登录员工大量登录，没登录的人触发不了，占满后匿名打开 `/oauth/grants` 仍正常回 303（安全视角） · 证据：探针连续登录约 509 次后回 503，再带一个有效会话去登录，回 503，此后用旧会话打开 `/approvals` 变成跳登录页（之前是 200）。汇总核对：作者说已记进 plan 的 Open，86c85f0a 的 plan 里没有，待补 · 不修：只算建议，spec 接受满了回 503，要靠内部人大量登录才触发
- [建议] 「上游没给续期令牌就拒绝」没有单元测试（两个视角都报，对照 spec 和突变视角列为既有，安全视角列为建议。表里没有对应的行，取高的，按建议列） · 证据：两边都在 ae51f290 上删掉 `resume` 里的 `if (target.kind !== "grants" && !refreshToken)`，测试仍全绿。对照 spec 视角：这个判断在 2f04f516 的 `resume` 里就有，但没在旧提交上重跑。安全视角：没有核实删掉后的实际后果，也没在 origin/main 上复现。汇总核对：作者说已记进 plan 的 Open，86c85f0a 的 plan 里没有，待补 · 不修：只算建议
- [建议] 另外两处存活突变影响很小（安全视角） · 证据：多组织时去掉 `chosen.length === 1` 测试仍绿，重复的 `org` 参数会取第一个，仍限于已配置的组织。`consume` 去掉阶段检查测试仍绿，提交用的防跨站令牌绑定编号，没看出能绕过同意，这处在 origin/main 上同样存活。汇总核对：作者说已记进 plan 的 Open，86c85f0a 的 plan 里没有，待补 · 不修：只算建议
- [建议] 验收 16 第二条用例在旧代码上变红，是因为断言「Cookie 是 9 段」（得到 8 段），后面的安全断言没走到。它没有标「复现」，所以不违规（安全视角） · 无证据 · 不修：只算建议
- [建议] 「迁移和回退」没写登录 Cookie 的格式变化。读代码看，旧版本只收 8 段，遇到 9 段会拒绝，员工重新发起一次即可，最多影响 10 分钟内的在途登录（安全视角，原处置是「不修：只算建议」，作者后来补了）。汇总核对：spec 第 8 节已加一条，和代码一致 · 无证据 · 已修 86c85f0a
既有问题：
- [既有，碰安全] 授权编号绑定当前会话这一条没有测试（两个视角都报）。`consume` 里「编号只能由登录它的那个会话使用」（比较 `sidHash`）去掉比较仍全绿。代码现在是对的，编号是 32 字节随机数，这次改动没有让它更容易触发 · 证据：两个视角都在 2f04f516 上做同样的突变，同样存活。安全视角：在 ae51f290 上，另一个公司会话拿别人的编号打开 `/oauth/continue`，原代码回 400，突变后回 200 并显示确认页。汇总核对：86c85f0a 在验收 3 补了断言，去掉比较后变红
- [既有] 登录后授权名额满 512 个回 503，没有测试：删掉 `store` 里那行 503，测试仍全绿。本次「资源预算」把这个上限写进了 spec，可以顺手补（对照 spec 和突变视角） · 证据：2f04f516 上打同一突变，相关的 382 条同样全绿。作者说已记进 plan 的 Open，86c85f0a 的 plan 里没有
- [既有] `company()` 去掉「必须是公司登录的会话」检查，相关单元测试仍绿。读代码看，`/oauth/continue` 还有会话绑定挡着，受影响的主要是 `/oauth/grants` 和撤销。真库测试是否覆盖，未核实（安全视角） · 证据：2f04f516 上同样存活。作者说已记进 plan 的 Open，86c85f0a 的 plan 里没有

汇总核对的范围
- 门禁只读了作者的本机日志，没有重跑：`pnpm check` 1361、`test:pg` 163、`test:browser` 12、`test:oauth` 28 项通过，之后 `pnpm check` 在 86c85f0a 提交后又跑一次，1361 项通过。前一次 check 和 `test:pg` 的开始时间比 ae51f290 的提交时间早约一分钟，看不出是不是同一份代码。
- 汇总自己跑的只有 `tests/server/mcp-consent-flow.test.ts`，在 86c85f0a 上 13 项全绿。
- M3 的原文 `expires = now() + 600_000` 在 2f04f516 的 `begin` 里还有，在 86c85f0a 的 `packages/` 里已经没有。

撤销突变 M3：原文所在的 `begin` 默认参数已删，到期时间改由登录 Cookie 的 `exp` 带过来。10 分钟的起算点由 M23 和 M25 接替

单点核对：86c85f0a · 看了 ae51f290..86c85f0a 的全部差异：只有 spec 两行、log 两行和 `tests/server/mcp-consent-flow.test.ts`，没动生产代码。spec 两行和代码一致，测试只加断言，太长的那一例从 4,000 个字符改成找边界，更严。加长 `state` 的循环没有上界，只在上限被整个去掉时才会跑到超时，建议加一个上界 · 通过

### 突变 M18 · mcp-consent 验收 16 · 门禁 test
文件：packages/server/src/web-security.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
  return digest(key, consent === undefined ? fields : [...fields, consent]);
```
改成：
```
  return digest(key, fields);
```

### 突变 M19 · mcp-consent 验收 3 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
    remove(id);
    return entry;
```
改成：
```
    return entry;
```

### 突变 M20 · mcp-consent 验收 16 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
    const { organizations } = oidc;
```
改成：
```
    const { organizations } = oidc;
    const binding = { checkedAt: options.now(), sidHash: "", organization: "", refreshToken: "" };
    store({ target, expires: now() + 600_000, stage: "continue", binding });
```

### 突变 M21 · mcp-consent 验收 16 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
href: `${c.req.path}?${query}` };
```
改成：
```
href: `${c.req.path}?org=${encodeURIComponent(name)}` };
```

### 突变 M22 · mcp-consent 验收 16 · 门禁 test
文件：packages/server/src/web-oidc.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
    if (WEB_OIDC_COOKIE.length + 1 + sealed.length > WEB_COOKIE_BYTES)
```
改成：
```
    if (sealed.length > WEB_COOKIE_BYTES)
```

### 突变 M23 · mcp-consent 验收 3 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
store({ target, expires, stage: "continue", binding })
```
改成：
```
store({ target, expires: now() + 600_000, stage: "continue", binding })
```

### 突变 M24 · mcp-consent 验收 3 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
    return begin(c, { kind: "client", request });
```
改成：
```
    const session = await company(c.req.raw);
    if (session)
      return c.redirect(`${CONTINUE}?request=${store({ target: { kind: "client", request }, expires: now() + 600_000, stage: "continue", binding: { checkedAt: options.now(), sidHash: session.sidHash, organization: oidc.organizations[0], refreshToken: "" } })}`, 303);
    return begin(c, { kind: "client", request });
```

### 突变 M25 · mcp-consent 验收 3 · 门禁 test
文件：packages/server/src/web-oidc.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
expires: login.exp * 1000,
```
改成：
```
expires: (seconds() + WEB_OIDC_SECONDS) * 1000,
```

### 突变 M26 · mcp-consent 验收 16 · 门禁 test
文件：packages/server/src/web-security.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
WEB_COOKIE_BYTES = 4096
```
改成：
```
WEB_COOKIE_BYTES = 5000
```

### 突变 M27 · mcp-consent 验收 16 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
    const login = oidc.start(org, undefined, JSON.stringify(target));
```
改成：
```
    store({ target, expires: now() + 600_000, stage: "continue", binding: { checkedAt: options.now(), sidHash: "", organization: org, refreshToken: "" } });
    const login = oidc.start(org, undefined, JSON.stringify(target));
```

### 突变 M28 · mcp-consent 验收 16 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
: organizations.find((name) => chosen.length === 1 && name === chosen[0]);
```
改成：
```
: (organizations.find((name) => chosen.length === 1 && name === chosen[0]) ?? organizations[0]);
```

单点核对：1a3468da · 看了 86c85f0a..1a3468da 去掉 log.md 的差异，只有 `tests/server/mcp-consent-flow.test.ts` 一行和 plan.md。循环加了上界 `length < 2800`，断言没变弱：不打突变 13 项全绿，打上 M22、M26 和「上限判断整个去掉」都在 0.2 秒内由「不超过 4096」的断言变红，不再靠超时。plan 的「需要你」、Open 和验收矩阵与本条评审记录一致，上面写「待补」和「没有」的几处都已补上 · 通过

## 实施 · 2026-12-24 · 最终提交上的门禁

- 1a3468da 上重跑：`pnpm check` 1361 项、`test:pg` 163 项、`test:oauth` 28 项通过；`test:browser` 12 项过了 11 项，「03 验收 13」（去掉网页配置后 API 可用）红，报 `serve exceeded its shutdown deadline`。
- 这条是既有的偶发问题，不是本次造成的：只重复这一条，本次代码 15 次红 2 次，2f04f516 的代码 13 次红 2 次（到时限停下，没跑满 15 次）。
- 机制：`packages/server/src/cli/serve.ts` 的 `startServe` 停机时调 `closeIdleConnections`，它不关「连上了但从没发过请求」的连接，`server.close` 就一直等到 20 秒的停机上限。用 Node 单独试过，发过请求的空闲连接立刻关完，没发过的 4 秒还没关完。测试里是 Chrome 预先开的连接，这一点是推测。
- 停机这条既有问题已单独修，见 yiongq/mortise#65，不在本分支里；它合入之前，本分支上的 `test:browser` 仍可能偶尔红这一条。

## 评审 · 2026-12-24 · 审过 93005d65

结论：通过    评审：page-polish 的实现 PR 按 owner 点名改了本规格的原文和授权页，范围 afee7b78..93005d65，两个新上下文子 agent（Opus 5.6）分「对照规格和测试」「安全和权限」两个视角，完整记录在 page-polish/log.md 同一天的评审。原文只改了确认页内容、登录、验收 4、验收 12 四处，都有 owner 原话；授权的判定、签发、跳回地址核对和内容安全策略没有变。
突变：见 page-polish/log.md，本规格不新登记。

发现：没有单独落在本规格上的。

单点核对：de2a4f43（连同 42cff121） · 看了 `git diff 93005d65..de2a4f43`：两份规格的 503 除外说明和修订记录、`page-polish.test.ts` 补的断言、plan 步骤 9、「测试改动」一行，没动产品代码，没放宽要求 · 通过

撤销突变 M12：「找不到授权」那一页换了写法、加了去管理页的链接，原文找不到了，由 M29 接替。

### 突变 M29 · mcp-consent 验收 12 · 门禁 test
文件：packages/server/src/oauth-consent.ts
测试：tests/server/page-polish.test.ts
原文：
```
          link: { href: GRANTS, text: "已授权的客户端" },
        }),
        404,
```
改成：
```
          link: { href: GRANTS, text: "已授权的客户端" },
        }),
        403,
```

单点核对：8deac4e3 · 看了 `git diff 8d0467ff..8deac4e3` 全部 8 个文件，并在独立拷贝里跑：新代码上 6 个相关测试文件 87 项全过、类型检查无错；旧代码（afee7b78）放上新测试，33 项普通失败、没有未处理错误；同意撤销突变 M12，由 M29 接替 · 通过

撤销突变 M17：改坏后的代码用到的 `toolLabels` 已删，改了就编译不过，由 M30 接替。

### 突变 M30 · mcp-consent 验收 4 · 门禁 test
文件：packages/server/src/oauth-views.ts
测试：tests/server/mcp-consent-flow.test.ts
原文：
```
<code>${name}</code>
```
改成：
```
<code>${title(tools.find((tool) => tool.name === name)!)}</code>
```

单点核对：f9935d75 · 看了它与 87fcdd8e 的差异，只剩两份 log.md；mcp-consent 未撤销的 27 个突变（含 M29、M30）原文都各只有一处，改坏后类型检查都通过，其中 20 个走单元测试的全部变红、没有未处理错误，另 7 个要真库的（M2、M8、M9、M11、M13、M15、M16）只查了原文和编译；同意撤销突变 M17，由 M30 接替 · 通过

## 评审 · 2026-12-24 · 审过 71df4991

结论：通过    评审：范围 290bbfdb..71df4991，page-polish 走查中改了审批列表摘要的排版和审批详情的有效期写法，完整记录在 page-polish/log.md 同一天的评审。没有动本规格的原文、授权页和授权流程。
突变：本规格没有登记在 web-views.ts 上的突变，不受影响，不新登记。

发现：没有。

单点核对：6b7e4281 · 看了 `git diff 71df4991..6b7e4281`，只改 `tests/server/page-polish.test.ts` 一行，断言改严，把左内边距和缩进一起匹配，与 `web-views.ts` 现在的样式逐字对得上，没动产品代码；只读，没跑测试 · 通过
