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
- 本机（arm64）用 `git archive` 的干净检出不带缓存构建成功；`node packages/server/demo/verify.mjs` 在 d205b9ee 上不改工作区跑通，退出码 0（起 `serve`、`worker`，`/health/ready` 200，MCP、审计导出、停机）。GitHub 上的 amd64 构建还没跑过，等开 PR。

## 评审 · 2026-12-12 · 审过 509d859c
结论：不通过    评审：新上下文的子 agent（Opus），一个视角看全部（对照 spec、CI 和安全、测试、文档），没参与实现；它自己构建过镜像、在 509d859c 上跑过一次 `verify.mjs`（退出码 0）。没查：GitHub 上真跑、全量 `pnpm check`、`test:pg`。没有 blocker，两条 major 待处置。未开自动合并：改了门禁文件，等 owner 合
突变：出了 15 个，首跑单元测试杀死 11 个（M1–M11），存活 4 个：M12（登记，补了测试）；`CMD` 写错文件名（补的同一条测试也管，登记成 M13）；`COPY` 漏掉 `pnpm-workspace.yaml`（`docker build` 会失败，CI 的 `image` job 拦，不登记）；`permissions` 加 `packages: write`（既有问题，不登记）
发现：
- [major] 用「增补」连 restore-hooks-ci 没有 owner 拍板，而它改掉了那份验收 5 的封闭清单。评审的判断：不是规则定义的「替换」（没有换掉哪一节），但也不完全是「只加不减」，规则对「一句话过时」没写归哪类，该由 owner 定 · 证据：`docs/spec-driven-dev.md`「4. 改动两条路」；那份验收 5「job 恰好是」；先例 fix-rbac-rows D1、systems-config D5 都出了卡 · 交 owner：decisions.md D7，推荐增补
- [major] 验收 1 后半条（起 `serve`、`worker`）没有自动测试守 · 证据：存活突变 M12，`WORKDIR` 改成 `/app` 后测试全绿、`docker build` 成功，起服务报 `Cannot find package 'tsx'` · 已修 e000c656：加一条测试核对最后的工作目录下有 `CMD` 和演示 compose 里 `serve`、`worker` 要起的文件，M12、M13 变红；真起服务仍靠本机跑 `verify.mjs`，矩阵写明
- [建议] 矩阵门禁列没写起服务那一半谁来跑，log 没记跑过 · 已修 e000c656
- [建议] 页头只连了「§接口」，正文还改了验收 5 · 已修 e000c656：两边补「§验收标准」
- [建议] plan 的交接过期；修订记录最后一栏没写提交号 · 已修 e000c656
- [建议] `CMD` 写错没人拦 · 已修 e000c656：并进上面那条测试
- [建议] `Dockerfile`、`ci.yml` 的突变找不到相关测试，CI 里逐个跑全量单元测试 · 不修：要改 `.sdd/config.json`（门禁文件），13 个各十几秒，能接受
既有问题：`ci.yml` 的 `permissions` 没有测试守，`main` 上同样 · 记进 plan 的 Open

### 突变 M1 · deploy-tunnel 验收 1 · 门禁 test
文件：Dockerfile
原文：
```
COPY packages ./packages
```
改成：
```
COPY packages ./packages
COPY adapters ./adapters
```

### 突变 M2 · deploy-tunnel 验收 1 · 门禁 test
文件：Dockerfile
原文：
```
COPY LICENSE NOTICE ./
```
改成：
```
COPY LICENSE NOTICE CHANGELOG.md ./
```

### 突变 M3 · deploy-tunnel 验收 1 · 门禁 test
文件：Dockerfile
原文：
```
COPY packages ./packages
```
改成：
```
COPY packages/server ./packages/server
```

### 突变 M4 · deploy-tunnel 验收 2 · 门禁 test
文件：.github/workflows/ci.yml
原文：
```
    needs: [checks, pg, image, spec-check]
```
改成：
```
    needs: [checks, pg, spec-check]
```

### 突变 M5 · deploy-tunnel 验收 2 · 门禁 test
文件：.github/workflows/ci.yml
原文：
```
      - run: docker build --file Dockerfile .
```
改成：
```
      - run: docker build --file Dockerfile . || true
```

### 突变 M6 · deploy-tunnel 验收 2 · 门禁 test
文件：.github/workflows/ci.yml
原文：
```
    name: image
```
改成：
```
    name: image
    continue-on-error: true
```

### 突变 M7 · deploy-tunnel 验收 2 · 门禁 test
文件：.github/workflows/ci.yml
原文：
```
    name: image
```
改成：
```
    name: image
    if: ${{ github.event_name == 'push' }}
```

### 突变 M8 · deploy-tunnel 验收 2 · 门禁 test
文件：.github/workflows/ci.yml
原文：
```
      - run: docker build --file Dockerfile .
```
改成：
```
      - run: docker build --push --tag ghcr.io/yiongq/mortise:latest --file Dockerfile .
```

### 突变 M9 · deploy-tunnel 验收 2 · 门禁 test
文件：.github/workflows/ci.yml
原文：
```
[ "$r" = "success" ]
```
改成：
```
[ "$r" != "failure" ]
```

### 突变 M10 · deploy-tunnel 验收 2 · 门禁 test
文件：.github/workflows/ci.yml
原文：
```
  pull_request: {}
```
改成：
```
  pull_request:
    paths-ignore: ["docs/**"]
```

### 突变 M11 · deploy-tunnel 验收 2 · 门禁 test
文件：.github/workflows/ci.yml
原文：
```
  image:
    name: image
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v7
      - run: docker build --file Dockerfile .
```
改成：
```

```

### 突变 M12 · deploy-tunnel 验收 1 · 门禁 test
文件：Dockerfile
原文：
```
WORKDIR /app/packages/server
```
改成：
```
WORKDIR /app
```

### 突变 M13 · deploy-tunnel 验收 1 · 门禁 test
文件：Dockerfile
原文：
```
"src/cli/serve.ts"]
```
改成：
```
"src/cli/server.ts"]
```

## 评审 · 2026-12-12 · 审过 9c767a50
结论：通过    评审：第二轮复审，第一轮的同一个评审子 agent（Opus）；只判第一轮每条发现修没修好、修复有没有改坏东西。没查：GitHub 上的 amd64 构建、全量 `pnpm test`、`test:pg`、`--red-on-base`。未开自动合并：改了门禁文件，等 owner 合。「通过」不代表 D7 的「增补」已获 owner 批准，评审建议合之前先定
突变：评审在独立副本上重打 M1–M13，全部变红；M14 是这一轮建议里来的，补了断言再登记，由单点核对复核
发现：
- [major] 用「增补」连 restore-hooks-ci 没有 owner 拍板 · 证据：同第一轮 · 交 owner：decisions.md D7，复审认为卡写得属实、没冒称已批准
- [建议] 新测试没核对 `COPY` 的目标目录：`COPY packages ./apps` 时测试全绿、`docker build` 成功，起服务报 `Cannot find package 'tsx'` · 已修 c8ad5d11：钉住 `COPY packages ./packages` 整行，登记 M14
- [建议] D7 选项 A 的代价没写「严格说不是只加不减」 · 已修 c8ad5d11
- [建议] `CMD` 漏掉 `--import tsx`、演示 compose 给 `serve` 加 `working_dir`、坏的 `WORKDIR` 行尾多一个空格，测试发现不了 · 不修：前两种本机跑 `verify.mjs` 或以后的上线 compose 测试会碰到，第三种要刻意构造
- [建议] 相对路径的 `WORKDIR` 会被误伤 · 不修：现在没人这么写
单点核对：c8ad5d11 · 9c767a50 之后只改 tests/repo/image-build.test.ts（钉住 `COPY packages ./packages` 整行）和 decisions.md D7 选项 A 的代价半句；`COPY packages ./apps` 在副本上变红，M3、M12、M13 仍变红，tests/repo/ 126 条全绿 · 通过

### 突变 M14 · deploy-tunnel 验收 1 · 门禁 test
文件：Dockerfile
原文：
```
COPY packages ./packages
```
改成：
```
COPY packages ./apps
```

单点核对：eb7fc9c7 · c8ad5d11 之后只改 log.md（第二轮记录、M14）、plan.md、decisions.md 的 D7 结果和 owner 原话、spec.md 修订记录一行；和主会话转达的原话「D7 选 A，推上去开 PR」一致，三处互相对得上，没写超出原话的批准 · 通过
补记：第二轮复审另判了第一轮的 M12 那条 major 和其余建议都已修好，或不修的理由属实，上面第二轮记录漏写

owner 回复：用「增补」连 restore-hooks-ci · 「D7 选 A，推上去开 PR」（2026-12-12，主会话对话，由主会话转达）

## 评审 · 2026-12-13 · 审过 d4aa22a2
结论：通过    评审：对照规格与突变（GPT-6）、安全和误放行（GPT-6），独立汇总（GPT-6）。首轮 cf90148e..d4aa22a2。只看 ci-replay 涉及的验收 2，镜像仍从干净检出构建根目录 Dockerfile，不推送，汇总仍依赖它；未开自动合并：修改了门禁文件，等 owner 合并。
突变：本规格 1 个，首跑存活 0 个。对照规格视角在隔离副本从六项依赖移除 image，tests/repo/ci-workflow.test.ts 仅镜像检查失败，另外 5 条通过。原拟 M15，在途部署分支已占 M15–M43，登记为 M44。
发现：
- [建议] 部署验收 2 的 M4 原文过期 · 证据：对照规格与突变视角，deploy-tunnel M1–M14 只做原文定位，M4 匹配 0 处，其他均 1 处。安全和误放行视角，用 `Log.mutants()` 读取未撤销记录，M4 原文在基线命中 1 次，本次 0 次，M5–M11 均仍命中 1 次。应追加撤销 M4 和新编号 M15，只从六项依赖中移除 `image`，否则下次部署 PR 会因突变过期被拦。

## 评审 · 2026-12-13 · 审过 a9de654d
结论：通过    评审：对照规格与突变（GPT-6）、安全和误放行（GPT-6），独立汇总（GPT-6）。第二轮，增量：只看 d4aa22a2..a9de654d。只看验收 2。核对评审包、两份独立回复及三份相关测试 22 条通过的记录。旧代码验证和三组重放待核对同一提交的 CI 日志；未开自动合并：修改了门禁文件，等 owner 合并。
突变：首轮 1 个，首跑存活 0 个，复审未新增。对照规格与突变视角确认只调整编号，原文、替换和测试路径不变。撤销 M4，登记 M44。
发现：
- [建议] 部署验收 2 的 M4 原文过期 · 证据：验收矩阵现指向 M5–M11、M44，六项依赖原文匹配一次。首轮暂拟 M15，在途部署分支已占 M15–M43，最终应由汇总评审在 deploy-tunnel/log.md 追加撤销 M4、改登记 M44，仅移除 image。此次复审未在 a9de654d 中看到后续日志块，未单独实跑 M44，不替其他视角声明检出 · 已修 a9de654d（验收矩阵，追加记录由汇总评审办理）

撤销突变 M4：ci-replay 将汇总依赖扩至六项，原片段已过期，由 M44 等价替代。

### 突变 M44 · deploy-tunnel 验收 2 · 门禁 test
文件：.github/workflows/ci.yml
测试：tests/repo/ci-workflow.test.ts
原文：
```
    needs: [checks, pg, image, spec-check, red-on-base, mutants]
```
改成：
```
    needs: [checks, pg, spec-check, red-on-base, mutants]
```

## 实施 · 2026-12-13 · 步骤 3、4、5（第二个 PR）
- 先写测试（db36341e），实现前跑红：compose 3 条、防漏和钩子 3 条、`commit-hook.test.ts` 1 条、setup 12 条。setup「参数不对时什么都不写」那条当时是绿的，因为脚本还不存在，它由 M28 守。
- 测试改动：tests/repo/commit-hook.test.ts · 提交钩子的内容和测试里写的一份完全相等 · 钩子多了 `hosts` 一步（spec「对 restore-hooks-ci 的增补」），清单跟着加，断言没放宽。
- 测试改动：tests/server/deploy-backup.pg.test.ts · 删角色前先删恢复出来的库 · 那个库还依赖这些角色，原来的清理会失败；断言没变。
- 真库测试用的 Postgres 不查密码，所以「密码错」那一支在测试里用不存在的角色代替；真的密码错在下面的试跑里验过。
- 本机一次性试跑（compose 项目名另取，假域名，不起 cloudflared，时间戳地址指向本机不通的端口；用完连卷、镜像、目录全删）：
  - 两个镜像构建成功；`migrate` 第一次跑 3 条，重跑 0 条；服务都 healthy。`/health/ready` 对 `127.0.0.1:8000` 和服务域名回 200，对别的主机名回 403。
  - Casdoor 两个应用的公钥和 setup 离线生成的一致。没有白名单文件时 `--casdoor-hardening` 拒绝；白名单填别的地址后管理员登不进（evidence E7）。
  - 备份文件 0600；一个库密码真写错时只它报 `backup_failed db=mortise`，另一个照常，退出码 1。
  - 两个库都恢复到新库；目标库已存在、拿错库的备份、备份目录以外的文件都拒绝。Casdoor 的用户编号在恢复后和改名切换后都不变，切换后服务 ready。
  - 从 `edge` 网络解析不到 `db`、`casdoor-db`；`edge` 加 `egress` 直连数据库地址没有响应。全部容器日志里查不到任何一个密码。
  - 生成的两份隧道配置过 `cloudflared ingress validate`；没有登录域名那一条时登录域名一律 404。
- 实现时取的值（不改 spec 的要求）：
  - Casdoor 里的组织和 Mortise 租户 · 过渡期都叫 `company`，两个应用 `mortise-web`（审批页）、`mortise-mcp`（配置校验要求至少有一个），从演示模板搬来，开着密码登录、不开注册、没有任何人 · 先让服务起得来；最后长什么样由 feishu-login 定，它会换掉 `packages/server/deploy/casdoor/init-data.template.json`。
  - 公司账号能用哪些工具、Casdoor 角色怎么对应 · 都从 `systems.json` 推：能用的工具是它登记的全部工具（还要过它自己的权限表），Casdoor 角色和它的角色同名对应 · 不用在两处各写一遍；没有同名角色的人什么都做不了。
  - 备份镜像 · 在 Postgres 镜像里放一个 node，单独一个 `backup.Dockerfile`，本机构建 · 上线镜像里没有 18 版的 `pg_dump`；CI 不构建它，靠本机试跑和测试。
  - 本机端口 · 服务 18090，登录 18091 · 和演示的 18080、18081 错开。
  - 两份 compose 不抽公共部分 · 重复的是几段健康检查，网络、密钥来源、重启方式都不同 · 抽出来要动已经合进去的演示 compose，spec 说演示那份不动。
- 更正：一开始写成「备份失败时不删 14 天以前的旧备份」，并把新增的 `migrate` 记成「agent 自定」。spec 已经 ready，前者放宽了保留期、后者是新增，都要 owner 点名；前者改回 spec 原文，后者写成 D9 等 owner。
- 突变验到哪：M15–M43 登记前在本机逐个打上、只跑相关测试，都变红（M20 第一次存活，给验收 4 的测试补了一个例子后变红）。那一轮在 e330b3f1 改 `backup.mjs` 之前，之后没再打过。`spec-check.py --mutants` 跑到一半按 owner 的话停掉（「停掉，留给 CI」，2026-12-13，主会话对话，由主会话转达），没有结果：M1–M43 在最终代码上的重放，本机没做，交给 CI。
- 没做：P1 到 P5、Cloudflare、飞书、真时间戳、真密钥、Mac 重启后自己起来。

### 突变 M15 · deploy-tunnel 验收 3 · 门禁 test
文件：compose.deploy.yaml
测试：tests/server/deploy-compose.test.ts
原文：
```
    networks: [casdoor-data]
    stop_grace_period: 60s
```
改成：
```
    networks: [casdoor-data, edge]
    stop_grace_period: 60s
```

### 突变 M16 · deploy-tunnel 验收 3 · 门禁 test
文件：compose.deploy.yaml
测试：tests/server/deploy-compose.test.ts
原文：
```
"127.0.0.1:${SERVE_PORT:?}:8000"
```
改成：
```
"${SERVE_PORT:?}:8000"
```

### 突变 M17 · deploy-tunnel 验收 3 · 门禁 test
文件：compose.deploy.yaml
测试：tests/server/deploy-compose.test.ts
原文：
```
  data:
    internal: true
  casdoor-data:
```
改成：
```
  data:
  casdoor-data:
```

### 突变 M18 · deploy-tunnel 验收 3 · 门禁 test
文件：compose.deploy.yaml
测试：tests/server/deploy-compose.test.ts
原文：
```
${DEPLOY_DIR:?}/cloudflared:/etc/cloudflared:ro
```
改成：
```
~/.cloudflared:/etc/cloudflared:ro
```

### 突变 M19 · deploy-tunnel 验收 4 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
!path.endsWith(")$") || 
```
改成：
```

```

### 突变 M20 · deploy-tunnel 验收 4 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
--depth === 0 && i !== path.length - 2
```
改成：
```
--depth < 0
```

### 突变 M21 · deploy-tunnel 验收 4 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
  "/api/signup",
```
改成：
```

```

### 突变 M22 · deploy-tunnel 验收 4 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
path === undefined || localLogin ?
```
改成：
```
path === undefined ?
```

### 突变 M23 · deploy-tunnel 验收 4 · 门禁 test
文件：packages/server/deploy/cloudflared/config.template.yml
测试：tests/server/deploy-setup.test.ts
原文：
```
protocol: http2
```
改成：
```
protocol: quic
```

### 突变 M24 · deploy-tunnel 验收 5 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
  tighten(dir);
  for (const [name, content] of made)
```
改成：
```
  for (const [name, content] of made)
```

### 突变 M25 · deploy-tunnel 验收 5 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
.filter(([name]) => !Object.hasOwn(existing, name))
```
改成：
```
.filter(() => true)
```

### 突变 M26 · deploy-tunnel 验收 5 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
  assertOutsideRepository(dir);
  const existing
```
改成：
```
  const existing
```

### 突变 M27 · deploy-tunnel 验收 5 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
"casdoor-admin-password": [hex, isHex]
```
改成：
```
"casdoor-admin-password": [() => "123\n", () => true]
```

### 突变 M28 · deploy-tunnel 验收 5 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
    if (!HOSTNAME.test(options[name] ?? ""))
```
改成：
```
    if (options[name] === undefined)
```

### 突变 M29 · deploy-tunnel 验收 6 · 门禁 test
文件：packages/server/deploy/check-hosts.mjs
测试：tests/repo/deploy-leaks.test.ts
原文：
```
"-l", "-i", "-F"
```
改成：
```
"-l", "-F"
```

### 突变 M30 · deploy-tunnel 验收 6 · 门禁 test
文件：packages/server/deploy/check-hosts.mjs
测试：tests/repo/deploy-leaks.test.ts
原文：
```
if (found.length + named.length > 0)
```
改成：
```
if (found.length > 0)
```

### 突变 M31 · deploy-tunnel 验收 6 · 门禁 test
文件：lefthook.yml
测试：tests/repo/commit-hook.test.ts
原文：
```
      run: node packages/server/deploy/check-hosts.mjs
```
改成：
```
      run: node packages/server/deploy/check-hosts.mjs || true
```

### 突变 M32 · deploy-tunnel 验收 7 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
allowedHosts: [options.serviceHost, "127.0.0.1:8000"]
```
改成：
```
allowedHosts: [options.loginHost, "127.0.0.1:8000"]
```

### 突变 M33 · deploy-tunnel 验收 7 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
const login = options.localLogin ? LOCAL_LOGIN :
```
改成：
```
const login = !options.localLogin ? LOCAL_LOGIN :
```

### 突变 M34 · deploy-tunnel 验收 7 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
tools: systems.tools,
```
改成：
```
tools: [],
```

### 突变 M35 · deploy-tunnel 验收 8 · 门禁 test
文件：packages/server/deploy/backup.mjs
测试：tests/server/deploy-backup.test.ts
原文：
```
age >= 0 && age <= DAY_MS
```
改成：
```
age <= DAY_MS
```

### 突变 M36 · deploy-tunnel 验收 8 · 门禁 test
文件：packages/server/deploy/backup.mjs
测试：tests/server/deploy-backup.test.ts
原文：
```
const KEEP_MS = 14 * DAY_MS
```
改成：
```
const KEEP_MS = 16 * DAY_MS
```

### 突变 M37 · deploy-tunnel 验收 8 · 门禁 test
文件：packages/server/deploy/backup.mjs
测试：tests/server/deploy-backup.test.ts
原文：
```
stdio: ["ignore", output, "ignore"]
```
改成：
```
stdio: ["ignore", output, "inherit"]
```

### 突变 M38 · deploy-tunnel 验收 8 · 门禁 test
文件：packages/server/deploy/backup.mjs
测试：tests/server/deploy-backup.test.ts
原文：
```
openSync(file, "wx", 0o600)
```
改成：
```
openSync(file, "wx", 0o644)
```

### 突变 M39 · deploy-tunnel 验收 8 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
BACKUP_MORTISE_URL: url("postgres", "db-password"
```
改成：
```
BACKUP_MORTISE_URL: url("mortise_owner", "db-owner-password"
```

### 突变 M40 · deploy-tunnel 验收 9 · 门禁 test
文件：packages/server/deploy/restore.mjs
测试：tests/server/deploy-backup.test.ts
原文：
```
      run("dropdb", [into]);
```
改成：
```

```

### 突变 M41 · deploy-tunnel 验收 9 · 门禁 test
文件：packages/server/deploy/restore.mjs
测试：tests/server/deploy-backup.test.ts
原文：
```
 || backup.db !== db
```
改成：
```

```

### 突变 M42 · deploy-tunnel 验收 9 · 门禁 test
文件：packages/server/deploy/restore.mjs
测试：tests/server/deploy-backup.test.ts
原文：
```
REVOKE TEMP ON DATABASE ${into} FROM PUBLIC
```
改成：
```
SELECT 1
```

### 突变 M43 · deploy-tunnel 验收 11 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
{ ...organization, ipWhitelist }
```
改成：
```
{ ...organization }
```

## 评审 · 2026-12-13 · 审过 48c28d04
结论：不通过    评审：第二个 PR 第一轮，新上下文的 Opus 子 agent，单个全面评审，没看作者对话；读评审包、spec 文件夹和代码，在自己的克隆里试，真起过 `casdoor` 和它的库，用完删了。没查：M15–M43 没重放，`pnpm check`、`--red-on-base` 没跑，两个镜像没构建，P1 到 P5 和验收 10 到 15 没碰。未开自动合并：改了门禁文件，等 owner 合
突变：评审出了 6 个（M44–M49）。M44 到 M47 在审过的代码上存活，M48、M49 评审没跑；修完后本机逐个只跑守它的测试文件，M44 到 M47、M49 变红。M48（去掉 `pg_dump` 的超时）没登记，见下面的不修。M50 是作者给放行正则的修复补的，本机变红
发现：
- [major] 照手册开放登录域名，先设白名单再清库，做完时管理员的 IP 白名单是空的 · 证据：真跑 `down -v` 加重跑后 `ip_whitelist` 为空，带外网来源头的管理员登录成功 · 已修 5b7652ff：手册第 7 步改成先清库、起除 cloudflared 以外的、设白名单、最后起 cloudflared；恢复 Casdoor 备份那一段也补上重设
- [major] 放行正则用 JavaScript 检查，cloudflared 用 Go，`[[:alpha:]]`、`\pL` 这类写法能过检查却放行 `/login`、`/api/signup` · 证据：用 Go 的 `regexp` 实跑三条 · 已修 a610d3da：两边认得不一样的写法一律拒绝，登记 M50
- [major] 备份的常驻循环没有测试 · 证据：M44 存活 · 已修 a610d3da：循环抽成 `watchBackups` 并测间隔，另测默认命令不退出
- [major] 备份镜像漏拷脚本、`migrate` 的脚本路径写错，测试都发现不了 · 证据：M45、M47 存活 · 已修 a610d3da
- [建议] 禁止清单没有 `/login/built-in` · 已修 a610d3da
- [建议] 提交钩子漏拦符号链接的目标 · 已修 a610d3da
- [建议] 提交钩子漏拦提交说明、`git merge`、只写根域名、没设自定义 `DEPLOY_DIR` 的情况 · 不修：超出 spec 现在的要求，拦提交说明要在钩子里新增一步；写进 plan 的 Open
- [建议] 文件名不分大小写没有测试（M46 存活） · 已修 a610d3da
- [建议] 备份目录里有叫过期备份名的子目录时整个进程退出 · 已修 a610d3da
- [建议] 手册：新机器上 `docker compose` 要加 `cliPluginsExtraDirs`；换服务域名后 Casdoor 里的回调地址还是旧的 · 已修 5b7652ff
- [建议] 飞书密钥写不写文件，手册和 AGENTS.md 说法不一 · 交 owner：decisions.md D10
- [建议] `backup.mjs --now` 没写进 spec，也不在 D9；D8 的 A 少一条代价；修订记录漏写工具和角色的推法 · 已修 5b7652ff
- [建议] `DEPLOY_DIR` 指错会把那个目录里的文件都改成 0600 · 不修：只在本机自己指错时发生，不碰密钥；要认出「不是部署目录」得加一套规则
- [建议] 去掉 `pg_dump` 的 30 分钟超时测试发现不了（M48） · 不修：只在数据库卡死时有区别，测它要真等或再开一个只给测试用的参数

### 突变 M51 · deploy-tunnel 验收 8 · 门禁 test
文件：packages/server/deploy/backup.mjs
测试：tests/server/deploy-backup.test.ts
原文：
```
await sleep(CHECK_INTERVAL_MS);
```
改成：
```
await sleep(DAY_MS);
```

### 突变 M45 · deploy-tunnel 验收 9 · 门禁 test
文件：packages/server/deploy/backup.Dockerfile
测试：tests/server/deploy-compose.test.ts
原文：
```
packages/server/deploy/directory.mjs packages/server/deploy/backup.mjs
```
改成：
```
packages/server/deploy/backup.mjs
```

### 突变 M46 · deploy-tunnel 验收 6 · 门禁 test
文件：packages/server/deploy/check-hosts.mjs
测试：tests/repo/deploy-leaks.test.ts
原文：
```
file.toLowerCase().includes(
```
改成：
```
file.includes(
```

### 突变 M47 · deploy-tunnel 验收 3 · 门禁 test
文件：compose.deploy.yaml
测试：tests/server/deploy-compose.test.ts
原文：
```
"deploy/migrate.mjs"
```
改成：
```
"src/deploy/migrate.mjs"
```

### 突变 M49 · deploy-tunnel 验收 11 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
"grantTypes": ["refresh_token"],
```
改成：
```
"grantTypes": ["password", "refresh_token"],
```

### 突变 M50 · deploy-tunnel 验收 4 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
      if (path[i] === "[") refuse();
```
改成：
```

```

## 评审 · 2026-12-13 · 审过 0cccbb99
结论：通过    评审：第二个 PR 第二轮复审，第一轮的同一个评审子 agent（Opus）；只判第一轮每条发现修没修好、修复有没有改坏东西。按新顺序真起过 Casdoor 和它的库。没查：`migrate`、`serve`、`worker`、`backup`、`cloudflared` 没起，两个镜像没构建，P1 到 P5 和验收 10 到 15 没碰，`pnpm check`、`test:pg` 没重跑。未开自动合并：改了门禁文件，D9 还没批，等 owner 合
突变：评审逐个重打 M44 到 M47，都变红；M49、M50 只有作者在本机打过，变红；M1 到 M43 在最终代码上没重放，交给 CI
发现：第一轮四条 major 都修好了，没有改坏别的；「不修」「交 owner」的理由都属实。放行正则另用约 19 万条随机正则对过 Go 和 JavaScript，没有一条放行结果不同
- [建议] 手册没写换登录域名会让所有人的用户编号变 · 已修 1a7c968f
- [建议] D10 的前提说错了：服务自己重启不用再给密钥，只有重新建容器才要 · 已修 1a7c968f
- [建议] 恢复 Casdoor 时备份里的白名单是旧地址，重跑加固会被拒，手册没写怎么办 · 已修 1a7c968f
单点核对：1a7c968f · 0cccbb99 之后只改 docs/ops/runbook.md、decisions.md 的 D10、plan.md 的 Open 一句；三条建议都修好，D10 的前提、代价和推荐理由属实 · 通过

## 实施 · 2026-12-13 · 第二个 PR 收尾检查
- 0cccbb99 上：`pnpm check` 通过，单元测试 1294 条；`pnpm test:pg` 136 条全过（一次性 postgres:18.6，用完已删）。之后只改了文档。
- `--red-on-base` 在 2fc94b3d 上通过，之后没重跑；全部突变的重放交给 CI。

## 实施 · 2026-12-13 · 合进 `main`（77581e5c）
- 编号：`main` 的 M44 是验收 2「从 `ci-ok` 的依赖里去掉 `image`」，保留。这个 PR 里的 M44（验收 8，备份常驻循环的等待改成一天）改成 M51，内容不变。上面审过 48c28d04、0cccbb99 的两条评审记录里写的 M44，指的都是现在的 M51；审过 d4aa22a2、a9de654d 的两条里写的 M44，是 `main` 的那条。
- 「测试」行：M15 到 M43、M45 到 M47、M49 到 M51 补上实测变红的那个测试文件。
- 去掉这个 PR 给 `.sdd/config.json` 加的两条 `related_gates`：M1 到 M14 和 M44 有 `main` 的规则或「测试」行，其余都有「测试」行，用不着了。文件和 `main` 一样，D9 只剩两样。
- `main` 没改数据库代码，`test:pg` 没重跑，上次是 0cccbb99（136 条全过）。旧代码验证和全部突变的重放看 CI，本机不跑。
- 本机只跑了相关的 159 条（tests/repo、tests/server/deploy-*，全过），另单独打了 M51，变红。

单点核对：081b98e8 · 合并 `main` 的处置：log.md 只在 `main` 后面追加、两边内容都在；M44 保留、这边的改成 M51；「测试」行指的文件都对；`.sdd/config.json` 和 `main` 一样，49 条没撤销的突变都有相关测试；D9 缩成两样属实 · 通过

owner 回复：D9 两样新增和备份失败时旧备份怎么办 · 「都选 A，推上去开 PR」（2026-12-13，主会话对话，由主会话转达；不含 D8、D10）

## 实施 · 2026-12-13 · 备份失败时不删旧备份
- aaddbc01：先改测试，旧代码上「备份失败的库旧备份都留着，成功一次后再按 14 天清，两个库各算各的」变红，再改 `backup.mjs` 变绿。真库那份测试跟着改回「到期的旧备份也留着」。
- 本机只验了 M52，变红。

### 突变 M52 · deploy-tunnel 验收 8 · 门禁 test
文件：packages/server/deploy/backup.mjs
测试：tests/server/deploy-backup.test.ts
原文：
```
      continue;
```
改成：
```

```

## 评审 · 2026-12-13 · 审过 0f6f70fc
结论：通过    评审：第二个 PR 第三轮，增量，同一个评审子 agent（Opus）；只看 42d63817..0f6f70fc，也就是备份失败时不删旧备份和 D9 的记录。没查：真库那份测试没重跑（作者在 aaddbc01 之后用一次性 postgres:18.6 跑过，8 条全过），备份镜像没构建，硬盘真满的情形没造，CI 没看。未开自动合并：改了 `lefthook.yml`，等 owner 合
突变：M52 在评审自己的副本里打上后变红；别的没打，`--mutants`、`--red-on-base` 看 CI
发现：用假的 `pg_dump` 逐个情形跑过，没有新的崩溃或误删
- [建议] 含个人信息的旧备份会一直留到下次成功，修订记录写成「多留几天」，问 owner 时也没说 · 已修 0df1fb2d：照实写，并在 plan「需要你」告诉 owner
- [建议] 「占用不会一直涨」说满了，硬盘满了要人动手腾空间 · 已修 0df1fb2d
- [建议] 「等下次成功再删」和代码差一个情形：`--now` 失败但 24 小时内已有好备份时照常清 · 已修 0df1fb2d
单点核对：0df1fb2d · 0f6f70fc 之后只改 spec.md、decisions.md、plan.md、runbook.md 的文字；三条建议都修好，没有夹带别的改动 · 通过

## 实施 · 2026-12-13 · 验收 5 的命令行用例
- 合入 #46、#47 后，主线 Actions 49024352861 和 49024649623 的同一条参数校验测试分别用时 6086 和 5683 毫秒，均超出 5000 毫秒。13 组错误参数和一次仓库目录拒绝原来共用这一个限时。
测试改动：tests/server/deploy-setup.test.ts · deploy-tunnel 验收 5 参数不对时退出码非 0，什么都不写 · 保留全部输入和真实子进程，逐例计时，仓库目录单列。每例检查退出码 1、拒绝原因和目录内容，避免脚本启动失败也算正确拒绝。没有修改生产代码、并发或超时设置。
- 定向运行 14 条全过。pnpm check 一次通过，96 个文件、1311 条测试。未改数据库。本机未跑旧代码或整批突变，核对当前 PR 的 CI。

## 评审 · 2026-12-13 · 审过 f0fb7b17
结论：通过    评审：对照 spec（GPT-6）、突变（GPT-6）、独立汇总（GPT-6），增量：只看 a287379d..f0fb7b17 的验收 5 测试改动。汇总依据为评审包和两份评审原文。未开自动合并，本次仅授权本地评审提交。
突变：1 个，首跑存活 0 个。隔离副本定向测试原版 14 条全过，退出码 0。打入 M53 后 13 条通过、1 条失败，退出码 1。仓库目录拒绝用例的子进程仍以 1 退出，但错误输出变成 `deploy:setup failed: unexpected Error`，新增的拒绝原因断言检出了偏差。
发现：无。

`tests/server/deploy-setup.test.ts` 保留全部 13 组错误参数和仓库目录拒绝用例。每例独立创建临时目录、启动真实 CLI，检查退出码 1、对应错误原因和目录内容。`tamper` 仅提示已有测试文件变动，断言未放宽。`target.log` 显示 14 例全部通过，`final-check.log` 显示 `pnpm check` 通过，96 个文件、1311 条测试。

门禁待核。旧代码完整基线仍会运行拆分前的测试，存在再次超时的可能。所给材料未包含当前提交的 `red-on-base` 和三组 `mutants` 日志，不能认定 CI 通过。

### 突变 M53 · deploy-tunnel 验收 5 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
      throw new SetupError("DEPLOY_DIR must be outside a git repository");
```
改成：
```
      throw new Error("DEPLOY_DIR must be outside a git repository");
```

## 实施 · 2026-12-13 · 撤销 M49（feishu-login 分支上做的）
撤销突变 M49：feishu-login 定稿的模板里原文已不存在（`mortise-mcp` 应用删了，`mortise-web` 的授权方式改成 `authorization_code`、`refresh_token`）；同一条规矩由 feishu-login M4 守。

## 评审 · 2026-12-13 · 审过 a3d4ded0
结论：不通过    评审：随 feishu-login 的实现分支一起审，记录和没做成的安全视角见 docs/features/feishu-login/log.md 同一天的评审。这份只动了 log.md 和 plan.md：撤销 M49 的理由成立，plan 的改动没问题
突变：无新增
发现：无
单点核对：392230a8 · a3d4ded0 之后的文档改动：手册第 7 步改 `issuer` 的先后、演练那句并段，两份 log.md 和 plan.md（只指这段文档，不改变「安全视角没做、整体不通过」） · 通过

## 评审 · 2026-12-14 · 审过 f26e3fbd
结论：通过    评审：随 feishu-login 的实现分支一起审，第三轮，也是最后一轮；视角、模型、范围、没人独立看过的东西和全部发现见 docs/features/feishu-login/log.md 同一天的评审（汇总评审 Opus 5.5 子 agent，新上下文）。这份相对 `main` 1d51a1c8 只动了文档：decisions.md 加 D11（登录域名在 Cloudflare 边缘拦掉带访问令牌的请求，owner 2026-12-14「按 1+2 来」）；spec.md「接口」第 3 节加第三层、加验收 16、「给你看的一页」补这一层的代价和「怎么算做完」第 4 条、两条修订记录；evidence.md P3 加先查 beego、先加规则再开隧道、表单体和百分号编码的试法和停下条件；plan.md 步骤 6、8 加验收 16、矩阵加第 16 行、第 11 行改指 feishu-login M4；log.md 给「撤销 M49」单起小节。汇总评审逐处去 f26e3fbd 上核对过，和 feishu-login 那条记录里的处置一致。未开自动合并：仓库没授权，等 owner 合
没人独立看过的：验收 16 是（live），P3 没跑，Cloudflare 规则、免费版能不能加、正常登录会不会被误拦、beego v2.3.8 读不读表单体都没实测；本份的代码和测试这次没动，没重放突变
突变：无新增；验收 16 是（live），不登记
发现：
- [建议] D11、验收 16 原来写「Casdoor 只从这三处收令牌」，可能漏了表单体和编码过的参数名；验收 16 没指定路径、没有对照请求，可能空过 · 证据：Casdoor 4.30.0 `routers/auto_signin_filter.go` → `AutoSigninFilter`，本份 spec 验收 16、evidence P3（详见 feishu-login 那条的同名两条） · 已修 f26e3fbd：压缩前 55e050f9、e95ef6cd，改成「至少这三处」、P3 前查清 beego，验收 16 打放行的路径、先发对照请求，P3 写明先加规则确认生效再开隧道，拦不住就停下出卡
- [建议] 「给你看的一页」「怎么算做完」没跟上：没写边缘规则的代价，没列验收 16 · 证据：本份 spec.md（对照规格视角第三轮） · 已修 f26e3fbd：压缩前 55e050f9
- [建议] 「撤销 M49」那段合并后落在别的评审记录下面 · 证据：本份 log.md（对照规格视角第三轮） · 已修 f26e3fbd：压缩前 55e050f9，单起了实施小节
- [建议] 「给你看的一页」里还有代号 D11，`shape` 仍警 · 证据：`.sdd/spec-check.py` 的 `shape` 警告（对照规格视角单点核对） · 不修：只警不拦，作者可在收尾 PR 里删掉

单点核对：549d3bdb · 看了 `git diff 9dd8bb8b 549d3bdb`：没动 deploy-tunnel 的 spec、plan、log、部署文件和生产代码，只是同一分支上 feishu-login 的测试和文档改动（`oauth-token.test.ts` 加验收 6 的单元用例，M17 撤销、按门禁 test 重新登记成 M20）；评审本机打上 M20 只跑这个文件，新用例红、其余 10 条绿，恢复后 11 条全绿；deploy-tunnel 的验收、突变和测试都不受影响 · 通过


## 实施 · 2026-12-15 · 放行清单要含跳转路径
随 feishu-login 跳过登录页，owner 点名批准「批准两份都改」。fed04c1c：`packages/server/deploy/setup.mjs` → `assertLoginPath` 要求放行正则对 `/login/oauth/authorize`、`/api/get-app-login`、`/ProviderHintRedirect.js` 都放行，少一条拒绝；「接口」第 3、4 节和验收 4、7 跟着改；54457cf6 改验收 10（点登录直接到飞书授权页）。
测试改动：tests/server/deploy-setup.test.ts ·「deploy-tunnel 验收 4」两条用例 · 合格正则示例加上三条必需路径，否则新规则会拒；没有删断言，另加少一条即拒的断言。
本机验了新突变 M54：改成后「deploy-tunnel 验收 4」那条变红，复原后全绿。

### 突变 M54 · deploy-tunnel 验收 4 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
  if (!REQUIRED_LOGIN_PATHS.every((required) => pattern.test(required))) refuse();
```
改成：
```
  if (!REQUIRED_LOGIN_PATHS.some((required) => pattern.test(required))) refuse();
```

## 评审 · 2026-12-15 · 审过 54457cf6
结论：通过    评审：和 feishu-login 同一次（见那份 log 同日的评审记录），Opus 子 agent，新上下文，只读；首审 b661861d，单点核对 fed04c1c；54457cf6 是单点核对报的三条，作者照改，没再审
没人独立看过的：P3 还没跑，放行清单的真实路径只在作者本机笔记里；`/api/get-app-login` 是读跳转脚本源码得来的，P3 时实测
突变：M54 作者本机打的，评审没重放；重放看 CI
发现：
- [major] 放行清单漏了跳转路径时，跳转页卡住、也退不回登录页，却没有验收或检查守着 · 证据：Casdoor `ProviderHintRedirect.js` 的退回逻辑在脚本里；原验收 4 只列必须拦的路径 · 已修 fed04c1c：setup 拒绝缺三条路径中任一条的正则，验收 4 写明，测试逐条去掉一条都拒
- [minor] 服务配置那条和验收 7 没提 `providerHint` · 已修 fed04c1c
- [minor] 验收 10 仍写落到带飞书按钮的登录页 · 已修 54457cf6
- [nit] decisions.md 那句「本份只多一条」过时 · 已修 54457cf6
- [nit] 「接口」第 4 节服务配置那行超过 600 字 · 已修 54457cf6：拆成两行
- [nit] 修订记录没标「放宽」 · 已修 fed04c1c

## 实施 · 2026-12-15 · CI 突变 M19、M20、M21、M50 存活
CI（运行 49512621431）的 mutants 报这四个存活：新加的「少一条跳转路径就拒」把反例也拒了，盖住了它们各自要测的检查。
测试改动：tests/server/deploy-setup.test.ts ·「deploy-tunnel 验收 4」反例列表 · 每条反例都放行跳转要的三条路径，只因注释里那个原因被拒；反例的种类和条数不变。本机逐个打上 M19、M20、M21、M50，这条用例都变红，复原后全绿。

单点核对：97f454e5 · Opus 评审子 agent 看了 `git diff 54457cf6 97f454e5`（011fbaf2 反例都放行三条必需路径、97f454e5 验收 14 按 unknown 读回），只动了测试和 log、plan；本机跑两个测试文件 59 条全过，cast 在旧类型下 `tsc --strict` 能编过；四个突变和 red-on-base 复现没重跑，靠作者本机和 CI · 通过

## 实施 · 2026-12-15 · D11 边缘规则
owner 说「开始做」后，主会话经 owner 的 Chrome（owner 自己登录 Cloudflare）在登录域名所在的区域下加了自定义规则 `mortise-login-block-credentials`，动作阻止。查源码发现 Casdoor 收凭证的地方比 D11 写的三处多（`accessKey`+`accessSecret`、`username`+`password`、urlencoded 表单体），规则一并拦了，属于 P3 写明的「照 P3 的结论加条件」。外网实测 8 种带法全是 403、对照照常过，记在 evidence P3「实际结果」；写法记进运维手册第 7 步第 4 小步。

## 实施 · 2026-12-15 · 开放登录域名（首次装机第 7 步）
owner 说「开始第 7 步」后照手册做完：隧道模板的登录路径正则按 P3 定稿；在飞书开放平台给登录应用加了 `https://<登录域名>/callback`（内置浏览器，owner 的会话）；`dc down -v` 清库，去掉 `--local-login` 重跑 setup、`migrate`、起服务；白名单 `172.27.0.1/32` 加 `--casdoor-hardening`；起 cloudflared 后从外网逐项试，结果记在 evidence P3。系统配置用工厂演示表格（`demo-data:feishu config` 生成，租户改 `company`，去掉还是占位的 `feishuApproval`）；Casdoor 的三个角色和 owner 的 `supervisor` 是在 Casdoor 库里直接写的（后台网页要管理员密码，主会话不代输）。owner 最后一次飞书登录进了待批列表。
测试改动：tests/server/deploy-setup.test.ts ·「deploy-tunnel 验收 4」隧道配置那条 · 原来按「路径还是占位」写，模板定稿后前提不成立；改成三种情况都测：`--local-login` 只有服务域名、平时带登录域名那条且路径照模板、路径换回占位时只有服务域名；拒绝放开 `/login` 和缺 `path` 两条照旧。
踩坑：测白名单时用错密码打了 4 次内置管理员，Casdoor 先查密码，测不出白名单，还差一次就会临时锁号。

## 评审 · 2026-12-15 · 审过 038909d7
结论：通过（按下面处置后）    评审：Opus 子 agent，新上下文，只读；处置后的改动另做单点核对
突变：无新增；模板改的是放行路径，`assertLoginPath` 的 M19、M20、M21、M50、M54 照旧由 CI 重放
新上下文 Opus 评审 PR #59。放行正则、`/api/get-account` 和 `/api/login`、规则语法、测试改写都没问题。处置：
- blocker（真实根域名写进了本 log 的「D11 边缘规则」一节）：改成「登录域名所在的区域」。旧提交已推，owner 定合并时用 squash，原话「合并时用 squash (Recommended)」。
- major（规则漏了查询串里的 `clientId`+`clientSecret`）：owner 同意「加上 (Recommended)」后在 Cloudflare 加了条件，外网复测记在 evidence P3，手册第 7 步同步。
- major（evidence 说 multipart 不读，错）：按 beego `ControllerRegister.serveHttp` 改正，规则结论不变。
- minor（畸形转义可能绕过）：外网实测 403，记进 evidence。
- minor（`assertLoginPath` 不查 `..`）：现在的模板没问题，记进 plan Open，收尾时定。
- minor（退回的登录页没经隧道试过）：外网试了，页面和请求都正常，记进 evidence。
- nit（取来源地址的说法）：改准确了。nit（plan 没更新）：重写了「当前」和「交接」。

单点核对：53101170 · Opus 子 agent 看了 53101170 和 origin/main...53101170 的真实域名扫描、手册规则表达式对照 getUsernameByClientIdSecret、evidence P3 改正与新增几行、plan Open 与交接、log 评审记录；它报的两处措辞（plan 交接、手册 multipart）在 b1d7ebd2 照改 · 通过
单点核对：b1d7ebd2 · Opus 子 agent 看了 `git show b1d7ebd2`：plan 「当前」「交接」改成评审已处理完、`clientSecret` 已由 owner 同意改进 Cloudflare 并外网复测，运维手册第 7 步第 4 小步补上 multipart 表单体；`git grep -i yiongspace b1d7ebd2` 没有结果 · 通过
