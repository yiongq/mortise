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

## 可测性试译 · 2026-12-12 · 审过 32e5a68b
试译：新上下文的 Sonnet 子 agent，只读三份 spec.md，不读代码和别的文档。下面每条 `<哪条> · <卡在哪> · <处置>`；「改了 spec」的改动在本条之后的提交里。
- 验收 1 · 「入口能跑」没判据 · 改了 spec：照演示 compose 的命令起、不报缺文件、连上库 `/health/ready` 200
- 验收 2 · 在哪看 · 改了 spec：测试读 `ci.yml` 断言 `image` job 和 `ci-ok` 依赖；每个 PR 含只改文档的
- 验收 3、规矩 1 · 「不和 cloudflared 同网络」和「不在 edge、egress」两种说法；挂 `cert.pem` 怎么判 · 改了 spec：统一成「不在 `edge`、`egress`」；挂载来源不是 `cert.pem` 或 `~/.cloudflared`
- 验收 4、规矩 3 · 正例缺、正则引擎和匹配对象、锚定怎么判 · 改了 spec：Go 正则、对不带查询串的路径、`^…$`；正例由 P3 写进模板后测（不改：P3 前写不出）
- 验收 5、规矩「每次装机随机生成」 · 重跑不覆盖和换域名冲突；「随机」判据；出错情形 · 改了 spec：密钥只生成一次、带域名的配置每次重生成；32 字节随机、两次装机不同、不是 `123`；缺参数退出非 0 不写文件
- 验收 6、规矩 4 · 白名单、主机名怎么认、钩子读哪个文件、凭证格式 · 改了 spec：带点的域名、白名单在测试里、容器名和 `127.0.0.1` 不算；setup 写 `${DEPLOY_DIR}/hosts`，钩子读它；凭证字段名和 PEM 标签以 P1 的真文件为准
- 验收 7 · 登录地址是哪个键、过渡期怎么触发、POST 的请求头 · 改了 spec：`oauth.web.authorizationEndpoint`；`--local-login`；带 `Host`、`Origin` 的 POST
- 验收 8 · 文件名、两库合看还是各看、14 天按什么、怎么造失败、失败日志格式 · 改了 spec：各看各的、按文件名时间、改错密码造失败、`backup_failed db=<库名>`、一个失败不挡另一个
- 验收 9 · 导出和校验命令、恢复哪个库、新库已存在 · 改了 spec：`audit-export`；`--db mortise|casdoor`；已存在就拒；`sub` 从用户表读
- 验收 10、11（live） · ok 怎么判、「飞书登录页」两种指法、没配的子域名要通配 DNS、「不成功」判据、数据库外网测什么 · 改了 spec：200；带飞书按钮的页面；去掉没配子域名这一项；拿不到会话或令牌；请求体 `application` 填 `app-built-in`；数据库外网由验收 3 守着
- 规矩「内置组织有 IP 白名单」 · 值未定、配在哪、怎么模拟外网 · 改了 spec：由 `deploy:setup --casdoor-hardening` 经本机管理接口设（内置组织初始化文件改不到）；自动测试只查会设，行为靠验收 11
- 验收 12、13、15（live） · 「几分钟」、在哪看已批和锚定、撤掉后访问不到的形态、查哪些路径 · 改了 spec：1 分钟、5 分钟；审批页看已批；等一个 `anchorIntervalMs`、导出里有线上回执的锚定；解析失败或 Cloudflare 错误页；`${DEPLOY_DIR}` 和 `~/.cloudflared`
- 验收 14（人工） · 判定人、环境、跨迁移回滚用哪两个版本 · 改了 spec：owner 在自己的 Mac 上从空目录装；演练里加一个空迁移

## 评审 · 2026-12-12 · 审过 38b02208
结论：通过    评审：drop-biz-prefix 的 heavy 评审一并看了这段：对照 spec（Opus）、安全（Opus）两个视角各新派一个子 agent，只读评审包；汇总评审新派子 agent（Opus 5.5）。这里只就本范围对这份 spec 的改动下结论：「给你看的一页」两句里的旧前缀改成「旧前缀」「名字前缀」，加一行修订记录；没碰任何验收。两个视角都确认只改了措辞，意思没变；未开自动合并：还没有 PR，且同一范围里 drop-biz-prefix 的评审结论不通过
突变：不出（只改措辞）
发现：
- [建议] deploy-tunnel spec 新加的那行修订记录，最后一栏写的是「drop-biz-prefix 实现分支」，格式要求写提交号或 PR 号（对照 spec） · 无证据 · 不修：只算建议
单点核对：e6d34f6d · 审过 38b02208 之后到 e6d34f6d 的改动：bc2dbeeb 只在 tests/core/drop-biz-prefix-legacy.pg.test.ts、tests/repo/legacy-name-guard.test.ts 加断言，e6d34f6d 只动总参考「以后再说」和 drop-biz-prefix 的 plan.md，都不碰 deploy-tunnel 的范围；M14、M16、M28 在 e6d34f6d 上重跑变红，全量 test:pg 和单元测试全绿 · 通过
单点核对：59a10cb7 · e6d34f6d 之后的改动：drop-biz-prefix 的 spec 第 3 节加允许的字面量、新加 pglite 测试和换名辅助、log/plan/README，都不碰 deploy-tunnel 的 spec 和代码；pglite 测试守住 M66–M80，全量单元测试全绿 · 通过

## 实施 · 2026-12-12 · 镜像和 CI（步骤 2）
- 先写复现测试（df696dee，红在 `adapters`），再去掉 `Dockerfile` 那一行（f3ce73b5）；`image` job 的测试也先看到红再加 job。
测试改动：tests/repo/pg-gate.test.ts · 01 验收 19 · restore-hooks-ci 验收 5: CI 真库门禁跑在服务容器上，没配库时失败不跳过 · job 清单多了 `image`（deploy-tunnel「接口」第 1 节），仍然整份钉死，没放宽
