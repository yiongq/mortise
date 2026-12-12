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
