# deploy-tunnel · plan

## 当前 / 需要你
当前：在步骤 2，第一个 PR「镜像和 CI」（分支 `claude/impl-deploy-image`）。drop-biz-prefix 的实现已合进 `main`（PR #40），owner 2026-12-12 说「部署开始实现」。
需要你：定 decisions.md 的 D7（加 `image` job 和 restore-hooks-ci 怎么连，推荐增补）；合这个 PR（改了 `.github/workflows/ci.yml`，是门禁文件）；告诉主会话 P1、P4、P5 能不能跑（要动你的 Cloudflare 和飞书账号、真调时间戳服务）。

## 步骤
- [x] 1. 卡定完后：挑刺评审、可测性试译，修进 spec
- [x] 1a. 等 drop-biz-prefix 的实现合进 `main`，从 `main` 起实现分支（D5）
- [ ] 2. 镜像和 CI：修 `Dockerfile`，CI 加 `image` job 并入 `ci-ok`（验收 1、2）；改了门禁文件，PR 等 owner 合
- [ ] 3. 上线 compose、隧道配置模板、setup（验收 3、4、5、6、7）；新顶层文件加进 `package.json` 的 `format`、`format:check` 路径清单；登录域名的放行路径等探针 P3
- [ ] 4. 备份和恢复（验收 8、9）
- [ ] 5. 同一个 PR 里更新文档：运维手册第 6 节列的各节、`.env.example`、overview 的「运行在哪」一行
- [ ] 6. 在 owner 的 Mac 上真跑：探针 P1 到 P5，验收 10 到 13、15（每次真调外部服务前问 owner）
- [ ] 7. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 8. 准备走查：场景是验收 10 到 15；确认验收 1 到 9 都有自动测试守着；agent 先自己录制走通一遍
- [ ] 9. owner 验收 → 改 Status

## 交接
2026-12-12：步骤 2 的代码和测试做完（`Dockerfile`、`image` job、三条测试），本机干净检出能构建，演示 `verify.mjs` 不改工作区跑通；独立评审第二轮通过（9c767a50，单点核对 c8ad5d11）。没推、没开 PR。半成品：无。下一步：owner 定 D7，开草稿 PR，看 GitHub 上 `image` job 真跑的结果（amd64 还没构建过），绿了勾掉步骤 2，等 owner 合；再从 `main` 起做步骤 3。

## Open
- 既有问题（评审 2026-12-12，`main` 上就有）：`ci.yml` 的 `permissions: contents: read` 没有测试守，多加一行 `packages: write` 测试照样绿。restore-hooks-ci 只写了这条，没有验收管它；收尾时挪进「以后再说」，或 owner 说现在补就加一条断言。
- 收尾的 PR 里删掉「以后再说」里 `Dockerfile` COPY `adapters/` 那一条，已经修了。
- 第 3 步的登录域名规则和第 6 步的验收 4、11 要等 feishu-login 的登录配置落地，两份交替做，先后写在 D1 里。
- 「以后再说」里两条到这时该处理：飞书回调要不要只收飞书出口 IP（那条写的时间是「回调地址上线到固定域名之前」）；`biz` 前缀改名已定上线前做（D5，drop-biz-prefix）。前者第 6 步上线前定：要么写 spec，要么请 owner 认可先不做。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 里的通用名写。突变一列等评审登记后补编号，先写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | CI 的 `image` job 用干净检出真构建；起服务那一半本机跑 `packages/server/demo/verify.mjs`；单元测试「deploy-tunnel 验收 1: 复现镜像构建不出来，Dockerfile 里 COPY 的每个来源都在 git 里」「deploy-tunnel 验收 1: 镜像最后的工作目录下有默认命令和演示 compose 里 serve、worker 要起的文件」先拦 | ci、test；起服务那一半人工跑 | M1、M2、M3、M12、M13、M14 |
| 2 | 集成 | deploy-tunnel 验收 2: image job 真构建根目录的 Dockerfile、不推送，ci-ok 等它 | test | M4–M11 |
| 3 | 单元 | deploy-tunnel 验收 3: 上线 compose 的端口和网络 | test | — |
| 4 | 单元 | deploy-tunnel 验收 4: 隧道配置模板只转发两个主机名、兜底 404 | test | — |
| 5 | 单元 | deploy-tunnel 验收 5: setup 的目录权限和不覆盖密钥 | test | — |
| 6 | 单元 | deploy-tunnel 验收 6: 仓库里没有隧道凭证和真实域名 | test | — |
| 7 | 单元 | deploy-tunnel 验收 7: 生成的服务配置用传入的域名 | test | — |
| 8 | 集成 | deploy-tunnel 验收 8: 备份按天、留 14 天、失败日志 | test:pg | — |
| 9 | 集成 | deploy-tunnel 验收 9: 从备份恢复到新库 | test:pg | — |
| 10 | live | （live）外网访问两个域名 | 人工 | — |
| 11 | live | （live）外网连不上数据库和管理后台 | 人工 | — |
| 12 | live | （live）飞书回调走固定域名、睡醒恢复 | 人工 | — |
| 13 | live | （live）线上时间戳服务盖章并离线校验 | 人工 | — |
| 14 | live | （人工）照手册装机、升级、回滚 | 人工 | — |
| 15 | live | （live）撤掉隧道 | 人工 | — |
