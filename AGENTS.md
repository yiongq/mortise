# Mortise

给 AI 技能包用的治理底座：技能读写企业系统时都经过这里，按调用者本人的权限判定，写操作先审批，同样的请求不重复执行，每一步进签名审计链。先读本文件，它是 agent 的唯一规则来源。Claude Code 通过 CLAUDE.md 导入它，其他 agent 直接读。
spec 怎么写、怎么改、怎么评审，见 docs/spec-driven-dev.md。各阶段的先后、项目的目标和不做，见 docs/architecture/master-reference.md。
现在的架构和技术栈，见 docs/architecture/overview.md；owner 在 spec 之外拍的板，见 docs/decisions.md。

<!-- sdd:core v=2.14.0 tier=standard hash=20252578dc01 -->
## 规格驱动开发（sdd 核心）
1. 两个文件：每个目标一个文件夹。spec.md 写做什么、怎样算做完；plan.md 是唯一的进度表；有记录时才建 log.md，只往后追加。
2. 开工与交接：说「继续」「开工」或没有指令时，按 python3 .sdd/spec-check.py --status 选中的 spec 和步骤做，选中多份就问 owner；
   先核对分支、提交、相关 PR 和对应 CI，查不到就标未核实。执行授权、验收结果和状态批准分开核对。
   默认确认选档、现场走查。仅新建非 heavy 规格的低风险场景，按 ready 前点名授权或项目事先批准的回看规则异步验收。
   项目可分别启用低风险自动选档和默认回看。见 skill 的 references/modes/spec.md 与 references/walkthrough.md，依据不全保持默认。
   动手前说清挑了哪份、哪一步。停下前重写 plan 的「当前」和「交接」。plan 只剩「owner 验收」时，停下等，不自己改 Status。
3. 状态与批准：draft → ready → implemented，或 superseded。改成 ready、implemented 只由 owner 定，
   并在页头记 Approved: 状态 · 日期 · 「逐字原话」· 出处；原话要点名这份 spec，泛泛的同意不算（approval 检查会拦）。
4. 改动两条路：implemented 之前直接改原文，从 ready 起每次在「修订记录」记一行；
   实现中只收紧或澄清的可以改，放宽要求、新增机制或改已合入的接口先要 owner 点名批准。
   implemented 之后正文不动，新写一份 spec，用 Changes / Changed by 页头连起来。
5. 写法：引用文档写节名，引用代码写「路径 + 函数名或类型名」，不写行号；代号只放句末当出处。
6. plan 只放：步骤、「当前 / 需要你」、最新一条交接、Open；最后一步是「owner 验收 → 改 Status」。实施、验收、评审记录写进 log.md。
7. 做完前过检查：每条验收有测试，或标（人工）/（live）；修 bug 先写复现它的失败测试；
   改弱已有测试，写一行「测试改动：文件 · 用例 · 为什么」。
   说做完之前，跑项目的检查（至少测试）和 python3 .sdd/spec-check.py。
   实现时：测试如果有错，直接说；不为某个用例写死结果；同一处反复跑红，就停下报告。
8. 独立评审：说做完或合并之前，在新上下文里评审一遍，带证据的问题按细则分类处置。
细则：docs/spec-driven-dev.md（standard 起）；没有时见 skill 的 references/core.md。
<!-- /sdd:core -->

## 本项目的默认规则

- 2026-12-13 起，本规则合入 main 后，Mortise 启用「低风险自动选档」「低风险默认回看」。owner 原话「Tenon、Mortise 启用低风险自动选档和默认回看，仅限生效后新建且符合规则的低风险规格」（2026-12-13 Codex 对话，第 3 项授权回复）。
- 仅限授权仍有效且完整覆盖的新规格。按流程「低风险默认规则」只自选 lite 或 standard 并说明理由。仅可复现、无敏感副作用且证据完整的低风险场景默认回看，ready 前列明验收号、引用授权并告知 owner。仍由 owner 逐项验收、点名批准状态，执行授权另核。旧规格、heavy 和更严格的项目约定照旧。真调飞书等操作仍要事先单独授权。
- `pnpm check` 已整套排队，不在外层重复包装，不直接跑内部的 `check:steps`。单独跑整套单测用 `python3 .sdd/spec-check.py --run test`。真库、OAuth、浏览器测试先核对授权和环境，再分别用 `--run test:pg`、`--run test:oauth`、`--run test:browser`。其他前台重任务用 `python3 .sdd/spec-check.py --local-heavy -- 命令 参数`。直接执行 `pnpm test` 等命令不排队。

## 硬规矩（不商量）
- 密钥不进仓库，不进日志。（没自动化，靠评审）
- 不使用许可证不兼容或专有来源的代码。抄进来的第三方代码保留原文件头，并列进 `NOTICE`（第一次抄时新建）。（没自动化，靠评审）
- 删改或放宽这一节，或者流程文档里的「本项目补充」，要 owner 点名批准；提交说明写 `规则改动：哪条 · 为什么 · 「原话」`。（没自动化，靠评审）

## 开发
- 包管理器：pnpm 10.30.2（workspace）。运行时：Node 22.15 以上。
- 目录布局：`packages/core`（治理核心）、`packages/server`（HTTP 与 MCP 入口）、`packages/connectors`（连接器）、`skill-packs/<包名>`（装进 AI 客户端的技能包，格式见 docs/features/morning-brief/spec.md「接口」第 1 节；脚本是 Python 标准库）；测试都在仓库根的 `tests/`，按包分目录（技能包的在 `tests/skill-packs/<包名>/`）。依赖方向：connectors 只能依赖 core，server 可以依赖 core 和 connectors，见 `config/workspace-layers.json`。
- `demo-data/factory/` 是按半导体封测厂的样子生成的演示数据，`demo-data/factory-answers/` 是埋在里面的问题清单（不给技能看）。都由 `scripts/factory-demo-data/generate.ts` 生成，不手改；改了生成器就跑 `pnpm demo-data:factory` 重新生成并一起提交。这两个目录不进 oxfmt 的路径清单，格式化会把生成的 JSON 改掉。
- 演示数据装进飞书用 `pnpm demo-data:feishu load|verify|clean|config --app-token <表格编号>`，要 `FEISHU_APP_ID`、`FEISHU_APP_SECRET` 两个环境变量；真表格的编号只在本机，不进仓库、日志和提交说明，步骤见 docs/ops/runbook.md「装演示数据」。每次真调飞书前先问 owner。
- 说做完之前跑：`pnpm check`（格式检查、lint、类型检查、单元测试），再跑 `python3 .sdd/spec-check.py`。碰数据库的改动另跑 `pnpm test:pg`。提交钩子（lefthook）跑 spec-check 的暂存检查、格式检查、lint、类型检查和提交信息格式，不跑测试；新克隆要先跑一次 `pnpm exec lefthook install`，在 Claude 的沙箱里这条命令写不了 `.git/hooks`，要到沙箱外跑。CI（`.github/workflows/ci.yml`）在每个 PR 和推到 `main` 时跑全量：`checks`、`pg`、`image`（真构建一次根目录的 `Dockerfile`，不推送）、`spec-check`、`red-on-base`、`mutants`（三组），最后汇总成 `ci-ok`。仓库在 2026-12-04 转成公开，`ci-ok` 已设成 `main` 的必需检查，不绿合不进去；管理员仍能绕过（没开 enforce admins），所以不许用 `gh pr merge --admin`。不许绕过钩子（`--no-verify`、`LEFTHOOK=0`）。
- 推送攒成一批再推，中间状态用草稿 PR：同一个 PR 上新的一次运行会顶掉上一次，推得越勤越拿不到完整结果。仓库公开后 CI 分钟数不计费，攒批只是为了拿到完整结果。
- spec 批了 ready，就请 owner 把只含文档的 spec PR 先合进 `main`，实现另开分支从 `main` 起；不要把实现叠在没合的 spec 分支上一直挂着，几份并行时一份合进去，其余的会一起冲突。
- 并行的 PR 最常撞的是两处：生成的 `docs/README.md` 和总参考的「以后再说」。实现过程中不动这两处，只在收尾的 PR 里重新生成、追加；别的 PR 合进 `main` 后撞了，`docs/README.md` 用 `python3 .sdd/spec-check.py --index` 重新生成，「以后再说」两边的行都留下。
- 本地开发、评审和交接不跑 `--red-on-base` 或整批 `--mutants`（包括把各组并发跑完）。本机只跑具体复现测试、验证新突变和本轮修复，以上述项目要求的 `pnpm check` 等做收尾，不并发启动多套重测试。本项目启用 `ci_only_replay`，脚本在 GitHub Actions 外默认拒绝这两项。仅当 owner 明确要求本机重放时追加 `--allow-local-replay`。
- heavy 实现 PR 由 CI 在同一基线上验证旧代码，并分三组重放所属规格全部未撤销的突变。评审读当前提交的两项 CI 日志，缺组、未完成或意外跳过不能当作通过。突变块的「测试」行写实测能检出错误的测试文件。`.sdd/config.json` 的 `related_gates` 优先用它，否则按路径选择，没检出再跑全量。相关命令要向对应的 `test_reports` 路径写新报告，旧代码先跑全量基线。全量执行异常或超时不能算检出。
- 测试是回归保护，不是脚手架。只提交长期有用的测试：用户看得见的行为、写进文档的契约、持久化与迁移、并发、恢复、安全边界。
- 做最小的正确改动；没有真实需要，不加抽象，不加依赖。
- 保留工作区里不相关的改动；不跑破坏性的 git 命令（`reset --hard`、`push --force`、删分支），除非被明确要求。
- 在 Claude 的 Bash 沙箱里，pnpm 读 `~/.npmrc` 会报 EPERM 警告，这会让 `tests/server/cli.test.ts` 的「正式静默pnpm失败出口不回显参数、kid或文件路径」失败；其余用例不受影响。要看全绿，到沙箱外跑 `pnpm test`。
- oxfmt 的检查范围是 `package.json` 里 `format`、`format:check` 写死的路径清单，新建顶层目录或配置文件要同时加进这两条。
- GitHub 仓库在 2026-12-04 重建过，PR 从 1 重新编号。这一天及之前的 log、plan 里写的 `yiongq/mortise#1` 到 `#5` 和 Actions 运行号指的是旧仓库，已经打不开；看到同号的新 PR 不要当成它们。
- 公开文件、提交和 PR 只留结论和证据编号。本机资料映射在 `git rev-parse --git-common-dir` 返回目录下的 `sdd-private.json`。飞书应用标识和钥匙串服务名从 `paths.operations` 指向的本机配置读取，缺项先停下需要它的步骤。App Secret 只从 macOS 钥匙串取，仅传给获授权进程的环境变量，不打印、不写文件。Claude 沙箱读不到钥匙串。真调飞书前逐次问 owner。
- 真库测试要一个用完可扔的 Postgres：本机 5432 是别的项目的隧道，不要用；用 colima 起一个，`DOCKER_HOST=unix://$HOME/.colima/default/docker.sock docker run -d --name <名字> -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:<空端口>:5432 postgres:18.6`，再 `TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:<端口>/postgres pnpm test:pg`；docker 命令要到沙箱外跑。
- 跑 `test:pg` 不要设 `VITEST_MAX_WORKERS`：它会盖过配置里的一个个跑，两个文件同时装库，报 `role "mortise_app" does not exist`。
- colima 只挂了 `$HOME`：测试或脚本要挂进容器的临时目录得建在它下面（比如 `~/.cache/`），建在 macOS 的临时目录里容器看到的是空目录。
- `pnpm test:oauth` 会起两套真 Casdoor（演示那套和 `tests/server/deploy-casdoor.oauth.test.ts` 按上线模板起的），CI 不跑它；改了上线模板、Casdoor 版本或登录代码就在本机跑一次。
- 技能包测试起 `python3` 子进程：macOS 自带的 Python 3.9.6（LibreSSL）不认 `SSL_CERT_FILE`，取数脚本验收 11 里两个 https 情况会失败；用 Homebrew 的 python3（3.12）跑。
- Claude 的沙箱不许 shell 写名叫 `.mcp.json` 的文件，改它要用编辑工具，不用 shell 重定向。
- cloudflared 临时隧道在 owner 本机要加 `--protocol http2`：默认的 QUIC 经本机代理一直超时，隧道建不起来也不报致命错。
- cloudflared 临时隧道在电脑睡眠后会被 Cloudflare 作废（日志报 `Unauthorized: Tunnel not found`），重连回不来、域名会变：停掉旧进程起新隧道，按 docs/ops/runbook.md「接飞书审批」第 4 步改配置、第 5 步重跑 `feishu-approval-setup`（会在飞书里多建一个审批定义），再重启 serve 和 worker。
- Codex 桌面版里技能脚本要连本机服务时，对话要选 Full access；`~/.codex/config.toml` 的 `[sandbox_workspace_write] network_access = true` 对桌面版的对话不管用。
- 踩过的坑写在这一节：实施中发现、下个会话还要用的事实（工具的怪脾气、命令的顺序、密钥在钥匙串里叫什么），一条一行，写成能直接照做的话；不要只写在 log、交接或 auto memory 里。版本约束不写在这里，写进 docs/architecture/overview.md 技术栈表的「为什么选」一列。这个文件快到 200 行时，把踩过的坑拆到 docs/architecture/dev-notes.md，这里留一行链接。

## 代码规范试用

- 暂存后查看现有 lint 钩子和 PR 的代码规范提醒。单独复查用 `python3 .sdd/code-health/check.py --staged`。源码、测试的阈值见 `.sdd/code-health/limits.json`。标为重点评审时，说明拆分方式或保留理由。不要为达行数改无关代码。
- 改动相关代码时看每周重复报告，确认职责相同再考虑提取。取数脚本的两份分发副本依规格保持一致，仅从重复报告排除。启用两周后回看误报和耗时，不自动转为阻断。
- 外部资料位置和原文不写入仓库、日志、提交说明或 PR。按本机已授权映射定位，缺失时只暂停依赖该资料的步骤，不猜路径。

## 多个 agent 一起干活
任何两个会话都互不记得对方：换了一个 agent，或者同一个 agent 开了新窗口。所以要紧的事都落在文件里。
- 工作区要么已提交，要么是干净、说得清的 diff。不要把跑不过的构建、临时探针、调试输出留给下一个 agent。
- 同一时间一个 worktree（同一个仓库另开的工作目录）只让一个 agent 干活。并行时用 `git worktree add` 开在不同分支上；不要让两个 agent 对着同一个检出目录干。
- 动手前读 plan.md 和 `git log -5`。已经打勾的步骤不重做；spec 里记下的决定不悄悄改。
- 不同意 spec 或上一个 agent 的做法，写进 plan.md 的 Open 然后停下，不要自己分叉出另一套架构。

## Git
- 提交信息用 Conventional Commits：`type(scope): subject`，subject 不超过 50 字符。不加 AI 共同作者署名。
- 常规 PR 的目标分支是 `main`。
- 改了门禁文件（`.github/workflows/**`、`lefthook.yml`、`.sdd/config.json`、`.sdd/spec-check.py`、`.claude/settings.json`、测试运行配置）的 PR 不开自动合并，等 owner 合。（没自动化，靠评审）
- 界面改动在 PR 里写一段简短的「改前 / 改后」说明。
