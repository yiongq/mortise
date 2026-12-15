# deploy-tunnel · plan

## 当前 / 需要你
当前：2026-12-15 在 owner 的 Mac 上照手册做完首次装机第 7 步，登录域名开放，P3 记进 evidence；登录路径定稿和测试改动在 PR #59，评审意见已处理完，等 CI 和 owner 合（squash）。
需要你：定 D10（飞书密钥能不能放本机文件，接飞书之前定）；上线前定 D8（飞书回调要不要只收飞书的地址）；告诉主会话 P1、P4、P5 能不能跑（要动你的 Cloudflare 和飞书账号、真调时间戳服务）。

## 步骤
- [x] 1. 卡定完后：挑刺评审、可测性试译，修进 spec
- [x] 1a. 等 drop-biz-prefix 的实现合进 `main`，从 `main` 起实现分支（D5）
- [x] 2. 镜像和 CI：修 `Dockerfile`，CI 加 `image` job 并入 `ci-ok`（验收 1、2）；改了门禁文件，PR 等 owner 合
- [x] 3. 上线 compose、隧道配置模板、setup（验收 3、4、5、6、7）；新顶层文件加进 `package.json` 的 `format`、`format:check` 路径清单；登录域名的放行路径等探针 P3，现在是占位，setup 见到占位就不写那一条
- [x] 4. 备份和恢复（验收 8、9）
- [x] 5. 同一个 PR 里更新文档：运维手册第 6 节列的各节、`.env.example`、overview 的「运行在哪」一行
- [ ] 6. 在 owner 的 Mac 上真跑：探针 P1 到 P5，验收 10 到 13、15、16（每次真调外部服务、改 Cloudflare 设置前问 owner）
- [ ] 7. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 8. 准备走查：场景是验收 10 到 16；确认验收 1 到 9 都有自动测试守着；agent 先自己录制走通一遍
- [ ] 9. owner 验收 → 改 Status

## 交接
2026-12-15：步骤 6 做了一部分。首次装机第 7 步走完：登录路径定稿（模板和 setup 的测试改动在 PR #59），飞书登录应用加了公网回调，清库后去掉 `--local-login` 重跑，白名单 `172.27.0.1/32`，起了隧道。外网实测验收 10、16 和 P3 的结果记在 evidence；验收 11 只测了错密码那一半，正确密码从外网会不会被拒没测。Casdoor 的三个角色和 owner 的 `supervisor` 是直接写库的。
PR #59 的评审意见：真实域名已从 log 里删掉，合并用 squash；边缘规则补了查询串里的 `clientSecret`（owner 同意后改了 Cloudflare、外网复测过）。
没做：P1、P4、P5 和验收 12、13、15；Mac 重启后自己起来。
下一步：PR #59 合进 `main` 后，接着做步骤 6 剩下的。

## Open
- 既有问题（评审 2026-12-12，`main` 上就有）：`ci.yml` 的 `permissions: contents: read` 没有测试守，多加一行 `packages: write` 测试照样绿。restore-hooks-ci 只写了这条，没有验收管它；收尾时挪进「以后再说」，或 owner 说现在补就加一条断言。
- 收尾的 PR 里删掉「以后再说」里 `Dockerfile` COPY `adapters/` 那一条，已经修了。
- 第 3 步的登录域名规则和第 6 步的验收 4、11 要等 feishu-login 的登录配置落地，两份交替做，先后写在 D1 里。
- 「以后再说」里两条到这时该处理：飞书回调要不要只收飞书出口 IP（那条写的时间是「回调地址上线到固定域名之前」）；`biz` 前缀改名已定上线前做（D5，drop-biz-prefix）。前者写成了 decisions.md D8，第 6 步上线前要 owner 定。
- 提交钩子只查暂存的文件：提交说明里写了真实域名、`git merge` 带进来的、只写根域名的、提交时没设自定义 `DEPLOY_DIR` 的，都拦不到。要拦提交说明得在 `lefthook.yml` 多加一步，owner 要的话另做。
- 收尾的 PR 里把这条写进 AGENTS.md「开发」：`git grep` 会跳过符号链接。（colima 只挂了 `$HOME` 那条，feishu-login 的分支已经写进去了。）
- 白名单要填的 Docker 网关地址，删网络重建后可能会变（伪造 `X-Forwarded-For` 那半已在 P3 测过）：要么在 compose 里固定网段，要么写进手册。2026-12-15 `dc down -v` 重建后还是 `172.27.0.1`。
- `assertLoginPath` 不查 `..`：以后有人把 `/assets/` 放宽成 `/assets/.*`，`/assets/../api/...` 经 Casdoor 的 `path.Clean` 会落到别的接口上，setup 也照样放行（评审 2026-12-15）。现在的模板只许一层、没有这个问题；要不要在 setup 里加穿越的反例，收尾时定。
- Casdoor 库第一次备份可能赶在它建表之前，几乎是空的；24 小时后的下一份才完整，急的话手动 `--now` 一次。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁用 `.sdd/config.json` 里的通用名写。突变一列等评审登记后补编号，先写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 集成 | CI 的 `image` job 用干净检出真构建；起服务那一半本机跑 `packages/server/demo/verify.mjs`；单元测试「deploy-tunnel 验收 1: 复现镜像构建不出来，Dockerfile 里 COPY 的每个来源都在 git 里」「deploy-tunnel 验收 1: 镜像最后的工作目录下有默认命令和演示 compose 里 serve、worker 要起的文件」先拦 | ci、test；起服务那一半人工跑 | M1、M2、M3、M12、M13、M14 |
| 2 | 集成 | deploy-tunnel 验收 2: image job 真构建根目录的 Dockerfile、不推送，ci-ok 等它 | test | M5–M11、M44 |
| 3 | 单元 | deploy-tunnel 验收 3: 上线 compose 的端口和网络 | test | M15–M18、M47 |
| 4 | 单元 | deploy-tunnel 验收 4: 隧道配置模板只转发两个主机名、兜底 404 | test | M19–M23、M50、M54 |
| 5 | 单元 | deploy-tunnel 验收 5: setup 的目录权限、不覆盖密钥、参数错误和仓库内拒绝写入 | test | M24–M28、M53 |
| 6 | 单元 | deploy-tunnel 验收 6: 仓库里没有隧道凭证和真实域名 | test | M29–M31、M46 |
| 7 | 单元 | deploy-tunnel 验收 7: 生成的服务配置用传入的域名 | test | M32–M34 |
| 8 | 集成 | deploy-tunnel 验收 8: 备份按天、留 14 天、失败日志（真库在 `tests/server/deploy-backup.pg.test.ts`，判断在 `deploy-backup.test.ts`） | test:pg、test | M35–M39、M51、M52 |
| 9 | 集成 | deploy-tunnel 验收 9: 从备份恢复到新库（文件同上一行） | test:pg、test | M40–M42、M45 |
| 10 | live | （live）外网访问两个域名 | 人工 | — |
| 11 | live | （live）外网连不上数据库和管理后台 | 人工 | M43（只盯 setup 会设白名单）；Casdoor 应用不开密码换令牌由 feishu-login M4 守 |
| 12 | live | （live）飞书回调走固定域名、睡醒恢复 | 人工 | — |
| 13 | live | （live）线上时间戳服务盖章并离线校验 | 人工 | — |
| 14 | live | （人工）照手册装机、升级、回滚 | 人工 | — |
| 15 | live | （live）撤掉隧道 | 人工 | — |
| 16 | live | （live）登录域名在 Cloudflare 边缘拦掉带访问令牌的请求 | 人工 | — |
