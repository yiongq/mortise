# deploy-tunnel · plan

## 当前 / 需要你
当前：第一个 PR（镜像和 CI）已合进 `main`（PR #42）。第二个 PR（步骤 3、4、5）在分支 `claude/impl-deploy-compose` 上做，还没推。
需要你：批 D9（实现时多加的三样东西，没批之前第二个 PR 不合）；定 D10（飞书密钥能不能放本机文件，接飞书之前定）；合第二个 PR（改了 `lefthook.yml` 和 `.sdd/config.json`，是门禁文件）；上线前定 D8（飞书回调要不要只收飞书的地址）；告诉主会话 P1、P4、P5 能不能跑（要动你的 Cloudflare 和飞书账号、真调时间戳服务）。

## 步骤
- [x] 1. 卡定完后：挑刺评审、可测性试译，修进 spec
- [x] 1a. 等 drop-biz-prefix 的实现合进 `main`，从 `main` 起实现分支（D5）
- [x] 2. 镜像和 CI：修 `Dockerfile`，CI 加 `image` job 并入 `ci-ok`（验收 1、2）；改了门禁文件，PR 等 owner 合
- [x] 3. 上线 compose、隧道配置模板、setup（验收 3、4、5、6、7）；新顶层文件加进 `package.json` 的 `format`、`format:check` 路径清单；登录域名的放行路径等探针 P3，现在是占位，setup 见到占位就不写那一条
- [x] 4. 备份和恢复（验收 8、9）
- [x] 5. 同一个 PR 里更新文档：运维手册第 6 节列的各节、`.env.example`、overview 的「运行在哪」一行
- [ ] 6. 在 owner 的 Mac 上真跑：探针 P1 到 P5，验收 10 到 13、15（每次真调外部服务前问 owner）
- [ ] 7. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 8. 准备走查：场景是验收 10 到 15；确认验收 1 到 9 都有自动测试守着；agent 先自己录制走通一遍
- [ ] 9. owner 验收 → 改 Status

## 交接
2026-12-13：步骤 3、4、5 的代码、测试和文档做完，用假域名在本机一次性试跑过整套（不含 cloudflared），跑完已全删；独立评审第二轮通过。没推，没开 PR；突变的全量重放留给 CI（owner 定）。结果见 log.md。
还是占位、等别的事：隧道模板里登录域名的 `path` 等 P3；Casdoor 内置组织白名单的值等 P3；`casdoor/init-data.template.json` 是过渡版，最后的内容由 feishu-login 定；在那之前 setup 要带 `--local-login`。
没验过：cloudflared 用真凭证起来（P1），真时间戳服务（P4），飞书回调（P5），Mac 重启后自己起来。
下一步：owner 批 D9、同意推之后开 PR，看 CI 上 `pg` 和突变重放的结果；合了之后做 feishu-login 的实现，再回来做步骤 6。

## Open
- 既有问题（评审 2026-12-12，`main` 上就有）：`ci.yml` 的 `permissions: contents: read` 没有测试守，多加一行 `packages: write` 测试照样绿。restore-hooks-ci 只写了这条，没有验收管它；收尾时挪进「以后再说」，或 owner 说现在补就加一条断言。
- 收尾的 PR 里删掉「以后再说」里 `Dockerfile` COPY `adapters/` 那一条，已经修了。
- 第 3 步的登录域名规则和第 6 步的验收 4、11 要等 feishu-login 的登录配置落地，两份交替做，先后写在 D1 里。
- 「以后再说」里两条到这时该处理：飞书回调要不要只收飞书出口 IP（那条写的时间是「回调地址上线到固定域名之前」）；`biz` 前缀改名已定上线前做（D5，drop-biz-prefix）。前者写成了 decisions.md D8，第 6 步上线前要 owner 定。
- 提交钩子只查暂存的文件：提交说明里写了真实域名、`git merge` 带进来的、只写根域名的、提交时没设自定义 `DEPLOY_DIR` 的，都拦不到。要拦提交说明得在 `lefthook.yml` 多加一步，owner 要的话另做。
- D9 选项 B 的代价变小了：`main` 上 2026-12-13 合进来的 `related_gates` 规则已经管了 `Dockerfile` 和 `ci.yml`，去掉这份加的两条，要跑全部测试的约 35 处，不是四十多处。
- 收尾的 PR 里把这几条写进 AGENTS.md「开发」（现在改要重新评审）：colima 只挂了 `$HOME`，容器要挂的临时目录得建在它下面；`git grep` 会跳过符号链接；突变全量重放留给 CI，本机只验单个（owner「停掉，留给 CI」，2026-12-13）。
- P3 要多看两件事（evidence E7）：外网伪造 `X-Forwarded-For` 能不能绕过 Casdoor 的白名单；白名单要填的 Docker 网关地址，删网络重建后会变，要么在 compose 里固定网段，要么写进手册。
- 备份连续失败超过 14 天时，旧的照样到期删，会一份都不剩（spec 原文就是这样，没改）。要不要改成「失败时先留着旧的」是放宽保留期，要 owner 点名；代价是多留几份含个人信息的旧备份。
- Casdoor 库第一次备份可能赶在它建表之前，几乎是空的；24 小时后的下一份才完整，急的话手动 `--now` 一次。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 里的通用名写。突变一列等评审登记后补编号，先写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | CI 的 `image` job 用干净检出真构建；起服务那一半本机跑 `packages/server/demo/verify.mjs`；单元测试「deploy-tunnel 验收 1: 复现镜像构建不出来，Dockerfile 里 COPY 的每个来源都在 git 里」「deploy-tunnel 验收 1: 镜像最后的工作目录下有默认命令和演示 compose 里 serve、worker 要起的文件」先拦 | ci、test；起服务那一半人工跑 | M1、M2、M3、M12、M13、M14 |
| 2 | 集成 | deploy-tunnel 验收 2: image job 真构建根目录的 Dockerfile、不推送，ci-ok 等它 | test | M4–M11 |
| 3 | 单元 | deploy-tunnel 验收 3: 上线 compose 的端口和网络 | test | M15–M18、M47 |
| 4 | 单元 | deploy-tunnel 验收 4: 隧道配置模板只转发两个主机名、兜底 404 | test | M19–M23、M50 |
| 5 | 单元 | deploy-tunnel 验收 5: setup 的目录权限和不覆盖密钥 | test | M24–M28 |
| 6 | 单元 | deploy-tunnel 验收 6: 仓库里没有隧道凭证和真实域名 | test | M29–M31、M46 |
| 7 | 单元 | deploy-tunnel 验收 7: 生成的服务配置用传入的域名 | test | M32–M34 |
| 8 | 集成 | deploy-tunnel 验收 8: 备份按天、留 14 天、失败日志（真库在 `tests/server/deploy-backup.pg.test.ts`，判断在 `deploy-backup.test.ts`） | test:pg、test | M35–M39、M44 |
| 9 | 集成 | deploy-tunnel 验收 9: 从备份恢复到新库（文件同上一行） | test:pg、test | M40–M42、M45 |
| 10 | live | （live）外网访问两个域名 | 人工 | — |
| 11 | live | （live）外网连不上数据库和管理后台 | 人工 | M43、M49（只盯 setup 会设白名单、Casdoor 应用不开密码换令牌） |
| 12 | live | （live）飞书回调走固定域名、睡醒恢复 | 人工 | — |
| 13 | live | （live）线上时间戳服务盖章并离线校验 | 人工 | — |
| 14 | live | （人工）照手册装机、升级、回滚 | 人工 | — |
| 15 | live | （live）撤掉隧道 | 人工 | — |
