# restore-hooks-ci · log

## 实施 · 2026-12-04
- CI 额度（开放问题的前一半）：GitHub 官方计费页（docs.github.com/en/billing/concepts/product-billing/github-actions，2026-12-04 读）写的是：GitHub Free 每月含 12 美元的计算用量和 500 MB 的产物存储；Linux 2 核标准机每分钟 0.006 美元；账号没有有效付款方式时，用完含的用量就停，不会扣钱。页面没写分钟数，12 ÷ 0.006 = 2000 分钟是自己算的；不足一分钟怎么计、`ubuntu-latest` 对应哪一档，页面没写。
- 装钩子：`pnpm exec lefthook install` 在 Claude 的沙箱里写不了 `.git/hooks`，要到沙箱外跑。第一次没注意，一条说明是 `update stuff` 的提交进了本地分支，装好钩子后用 `git commit --amend` 改成了合规的说明（没推送过）。已写进 AGENTS.md「开发」一节。
- 钩子在沙箱里能跑：不合规的提交说明被拒，合规的通过。
- 测试改动：tests/repo/pg-gate.test.ts ·「01 验收 19」· 原来是 skip，断言里要求 oauth、browser、mutants 三个 job；这次 CI 没有这三个（决策卡 D1=A），去掉 skip，改成对 `checks`、`pg`、`spec-check`、`ci-ok` 四个 job，其余断言保留或更严。

## 评审 · 2026-12-04 · 审过 a6e71e2
结论：不通过    评审：standard 一遍，视角全面；新派的子 agent，Opus 5.5（claude-opus-5-5），没看作者对话；读了评审包、spec、decisions.md、plan.md、log.md、AGENTS.md、docs/spec-driven-dev.md 和 .sdd/spec-check.py 的 load_reports、chk_trace、chk_review、resolve_base、mode_red_on_base、mode_mutants；突变按派评审的会话的要求在主工作区就地打、每个跑完即从备份还原（没开临时 worktree），结束时 `git status --short` 为空；未开自动合并：改了门禁文件（`.github/workflows/ci.yml`、`lefthook.yml`），且结论不通过
突变：32 个（C1–C25 打在 ci.yml，L1–L7 打在 lefthook.yml，明细在下面）。先跑 commit-hook.test.ts 和 pg-gate.test.ts：22 个变红，10 个仍绿；这 10 个再跑全量 unit（835 条），失败集合和没改时一样（只有沙箱里已知的 cli.test.ts 那一条），判存活：C12–C16、C19–C23。处理：C12–C16 归进前两条 major，等作者处置；C19–C23 归进第一、二条建议
发现：
- [major] `ci-ok` 的判断脚本没有测试守，改成永远通过单元测试仍全绿。spec「接口」写明「前三个有一个不是 success 就失败（被跳过也算失败）」，现在只有验收 7（live）上线时看一次，以后改坏了没人知道；属于评审模板问题 B「新加的 CI 检查步骤没有一条测试能让它变红」，按 major · 证据：C12（`exit 1` 改成 `exit 0`）、C13（env 名写成 `RESULT`，脚本读到的 `$RESULTS` 为空，循环零次，退出 0；本机 `RESULT="success failure success" bash -c '…'` 退出 0）首跑和全量都存活 · 建议的处置：pg-gate.test.ts 里把 `ci-ok` 的 `steps` 和 spec 写的一份做深度相等比较，或把脚本拿出来喂几组 RESULTS 跑一遍 · 待作者处置
- [major] `checks` 跑单元测试的那一步、`spec-check` 主检查的那一步没有测试守：加 `continue-on-error: true` 或删掉那一步，单元测试全绿；这样 CI 上单元测试失败时 `checks` 仍成功、`ci-ok` 变绿，验收 7 的场景不再成立。spec 只给 `pg` 钉了键集合（规矩第二条），同样的写法在另外两个 job 上没人管；按问题 B 和「让某条验收不再成立」的底线，major · 证据：C14（`pnpm run test` 加 continue-on-error）、C15（删掉 `pnpm run test`）、C16（`python3 .sdd/spec-check.py` 加 continue-on-error）首跑和全量都存活 · 建议的处置：对每个 job 断言除下载报告那一步外没有 `continue-on-error`、`checks` 的 run 步骤恰好是那五条、`spec-check` 含三条 spec-check 命令；不想扩范围可交 owner · 待作者处置
- [major] overview.md 没跟上：「模块和边界」还写着「`pnpm lint:deps` 按它检查；现在没有钩子和 CI，只有手动跑 `pnpm lint` 或 `pnpm check` 时才查」，而 lint（含 lint:deps）现在提交钩子和 CI 的 `checks` 都跑；「技术栈」开头「这些都是从原仓库带过来的，本仓库还没有对应的 spec」也不对了；文末「## 修订」没记这次改动。docs/spec-driven-dev.md「什么时候要在同一个 PR 里更新它们」要求改了现行文档在「## 修订」记一行，overview 按现行文档管。这是本项目流程细则，不是硬规矩或外部规则，所以按 major 不按 blocker · 证据：上面两句原文；lefthook.yml 的 `lint` job 和 ci.yml `checks` 的 `pnpm run lint`；`git diff main -- docs/architecture/overview.md` 只加了两行表格 · 建议的处置：改这两句，「## 修订」记一行 · 待作者处置
- [建议] 报告接线只守了 pg 那一半：`checks` 上传的产物名、`spec-check` 下载到的目录没有断言。改错后 spec-check 读不到 `reports/vitest.json`，trace 平时只警「找不到报告」，到改 implemented 那次才拦；失败方向是关着的，但平时「点名的用例有没有真跑」会悄悄退化成只警 · 证据：C19（产物名改成 `unit-reports`）、C20（下载 `path: reports` 改成 `report`）存活；`load_reports` 对缺报告只 `ctx.warn` · 不修：只算建议（可顺手加进 pg-gate.test.ts）
- [建议] 触发条件只守了键名：`Object.keys(ci.on)` 不看里面。`pull_request` 加 `types: [opened, reopened]`（漏了 synchronize，PR 后续推送不跑 CI）、`push.branches` 改成别的分支，测试都绿；写成带引号的 `"paths":` 能躲过 `/paths(-ignore)?:/`，这一种要专门构造。前两种在「`ci-ok` 不绿不合」下是关着的方向（没有 ci-ok 就不该合） · 证据：C21、C22、C23 存活 · 不修：只算建议
- [建议] `--mutants` 跑在没有数据库的 `spec-check` job 里。以后第一份 heavy spec 登记门禁为 `test:pg` 的突变时，`mode_mutants` 先在基线上跑 `test:pg`，没有 `TEST_DATABASE_URL` 就失败，脚本抛环境错误退出 2，`spec-check` 和 `ci-ok` 红，那份 PR 合不了（方向是关着的）；README 把「突变分片」列为没补回，但没写这个触发点 · 证据：.sdd/spec-check.py `mode_mutants` 里「基线上门禁 %s 就不绿…中止」那段；pg-gate.test.ts 那条测试断言没配库时 `setup()` 抛错 · 不修：只算建议（建议在总参考「以后再说」那行补一句触发条件）
- [建议] 过程记录没跟上：plan.md 八步一个没打勾，「当前」还是「正在实施」，「交接」还是起草 spec 那天的；`测试改动：tests/repo/pg-gate.test.ts …` 只写在 plan 第 2 步，docs/spec-driven-dev.md 细则第 7 条要求 standard 起写进 log.md（`--status` 只从那里读）；这次 tamper 没有阻断信号，所以检查不拦 · 证据：plan.md「步骤」「交接」原文；log.md 和四个提交说明里都没有「测试改动：」行 · 不修：只算建议（停下前补）

核对过、没发现问题的：
- 验收 4：commit-hook.test.ts「restore-hooks-ci 验收 4」把 lefthook.yml 解析后和 spec「接口」那份做 toEqual，内容逐项一致；L1–L7 全红。
- 验收 5 和五条规矩：pg-gate.test.ts 那条不再 skip，job 恰好四个、pg 键集合和 test:pg 那一步键集合、镜像和脚本一致、`ci-ok` needs 等于其它全部 job、`ci-ok` 的 if、不许 paths、下载 pattern、没配库时 setup 抛错都有断言；C1–C11、C17、C18、C24、C25 全红。
- pg-gate 的改动没有改弱到 spec 允许之外：删掉的只有和 oauth、browser、mutants 三个 job 有关的断言（D1 和「不做」里的突变分片）；「所有服务容器同一个镜像」被「job 恰好四个」覆盖；原来的 `toContainEqual({ run: "pnpm run test:pg" })` 由 `find()!` 加 `Object.keys` 接住（C24 红）；`ci-ok` 的 needs 从「含 pg、含 browser」改成「等于其它全部 job」，更严；而且 main 上原来整条是 skip。
- CI 逻辑：本机用 `GITHUB_ACTIONS=true GITHUB_EVENT_NAME=pull_request GITHUB_BASE_REF=main` 跑 spec-check，只拦 1 条（这条记录之前缺评审记录）；`reports/vitest-oauth.json` 没有只警不拦；push 事件拦 0 条；`--red-on-base`、`--mutants` 对 standard 直接通过、退出 0。产物路径和 config 的 `test_reports`（`reports/vitest.json`、`reports/vitest-pg.json`）对得上。`ci-ok` 脚本原样对 success×3 退出 0，含 skipped 或 failure 退出 1。`spec-check`、`ci-ok` 的 `!cancelled()` 让前面失败时照样跑并变红。`concurrency`、`LEFTHOOK: "0"` 来自 spec 外部依据点名的 sdd 模板，不算多出来的机制。
- 权限只有 `contents: read`，不用 secrets，没有 `pull_request_target`；diff 里没有口令或密钥（`TEST_DATABASE_URL` 走 trust、不带口令）。AGENTS.md「硬规矩」三行没动，diff 只改了「开发」一节一行。README、AGENTS.md 的说法和现状一致（验收 8 是人工，这里只读过）。
- `pnpm check` 本机只红已知的 cli.test.ts 那一条；oxfmt 确实检查 YAML（格式不对的 yml 退出 1）。
- 只能上线确认（验收 6、7 时看）：五个 action 标签和 `postgres:18.6` 镜像存在（本机没联网，没核）；单元测试在干净 Linux 机器上全绿；服务容器健康检查和 127.0.0.1:5432 连通；`needs.*.result` 的真实取值；upload-artifact 只给一个目录时产物里不带 `reports/` 这层，下载后路径才对得上。

突变明细（standard 不登记成块；每个只改一处，打完即还原）：
- C1 pg job 加 `continue-on-error: true` → 红；C2 pg job 加 `if` → 红；C3 test:pg 那一步加 `if: false` → 红；C4 那一步加 `continue-on-error` → 红
- C5、C6、C7 `ci-ok` 的 needs 分别去掉 pg、checks、spec-check → 都红；C8 pull_request 加 `paths` → 红；C9 push 加 `paths-ignore` → 红；C10 `ci-ok` 的 if 改成 `always()` → 红；C11 `ci-ok` 去掉 if → 红
- C12 `ci-ok` 脚本 `exit 1` 改 `exit 0` → 存活；C13 `ci-ok` 的 env 名写成 `RESULT` → 存活；C14 checks 的 `pnpm run test` 加 continue-on-error → 存活；C15 删掉 `pnpm run test` → 存活；C16 spec-check 主检查加 continue-on-error → 存活
- C17 spec-check 的 needs 去掉 pg → 红；C18 pg 的产物名改成 `pg-reports` → 红；C19 checks 的产物名改成 `unit-reports` → 存活；C20 下载目录改成 `report` → 存活
- C21 pull_request 加 `types: [opened, reopened]` → 存活；C22 `push.branches` 改成 master → 存活；C23 写成 `{ "paths": [...] }` → 存活；C24 test:pg 那一步写成 `pnpm test:pg` → 红；C25 服务镜像改成 `postgres:18` → 红
- L1 pre-commit 加 `skip: true` → 红；L2 lint job 加 `skip: merge` → 红；L3 删 typecheck job → 红；L4 `piped: false` → 红；L5 加一个 `--run test` 的 job → 红；L6 commitlint 后加 `|| true` → 红；L7 sdd job 加 `only` → 红

## 评审 · 2026-12-04 · 审过 9b7ce13
结论：通过    评审：复审，第 2 轮；增量：只看 a6e71e2..9b7ce13；由第一轮的评审 agent 接着做（Opus 5.5，claude-opus-5-5），带着上一轮的上下文，没换新上下文；读了上一轮的发现、`git diff a6e71e2 9b7ce13`、派评审的会话转来的作者处置清单；处置清单没带风险清单（改了哪些函数、新风险、边界怎么验的），这段只新增测试和改文档，调用方由评审自己核过；未开自动合并：改了门禁文件（`.github/workflows/ci.yml`、`lefthook.yml`），而且还没有 PR
突变：没出新突变。重跑上一轮存活的 10 个（C12–C16、C19–C23），命令 `pnpm exec vitest run --project unit tests/repo`，全部变红：C12、C13 被「restore-hooks-ci 验收 7: 汇总检查在任何一个 job 不是 success 时失败…」打红；C14、C15、C19 被「验收 5: checks 里四项门禁各占一步…」打红；C16、C20 被「验收 5: spec-check 那一步不许带 if 或 continue-on-error…」打红；C21、C22、C23 被「验收 5: 每个 PR 和推到 main 都触发…」打红。每个跑完即还原，结束时 `git status --short` 为空
发现：
- [major] `ci-ok` 的判断脚本没有测试守 · 证据：上一轮 C12、C13 首跑和全量都存活 · 已修 9b7ce13（tests/repo/ci-workflow.test.ts「restore-hooks-ci 验收 7」钉住那一步的键和 env，再用 bash 真跑脚本：success×3 退出 0，含 failure、skipped、cancelled 退出 1），复审重跑 C12、C13 都红，修好了
- [major] `checks` 跑单元测试的那一步、`spec-check` 主检查的那一步没有测试守 · 证据：上一轮 C14、C15、C16 首跑和全量都存活 · 已修 9b7ce13（同一文件两条「验收 5」：checks 的 run 步骤整列相等、job 键钉死；spec-check 的三个 run 步骤整列相等、job 键钉死），复审重跑 C14、C15、C16 都红，修好了
- [major] overview.md 没跟上 · 证据：上一轮引的「现在没有钩子和 CI，只有手动跑…」原句和缺的「## 修订」行 · 已修 9b7ce13（「模块和边界」改成钩子和 CI 的 `checks` 都跑 `pnpm lint`；「技术栈」引言分开「沿用原仓库」和本仓库 spec 两种写法；「## 修订」加一行），复审逐处对过，和现状一致，修好了
- [建议] 报告接线只守了 pg 那一半 · 证据：上一轮 C19、C20 存活 · 已修 9b7ce13（checks 上传的 name、path 和 spec-check 下载的 with 整个相等），复审重跑 C19、C20 都红
- [建议] 触发条件只守了键名 · 证据：上一轮 C21、C22、C23 存活 · 已修 9b7ce13（`on` 整个相等），复审重跑三个都红
- [建议] `--mutants` 跑在没有数据库的 `spec-check` job 里 · 证据：上一轮引的 `mode_mutants`「基线上门禁 %s 就不绿…中止」那段 · 不修：只会拦住、不会放过，已记进总参考「以后再说」并写明触发点（第一份登记 test:pg 突变的 heavy spec），复审核对属实，照录
- [建议] 过程记录没跟上 · 证据：上一轮引的 plan.md「步骤」「交接」原文 · 已修 9b7ce13（plan 第 1–4、6 步打勾，「当前」「交接」重写；log.md「实施」补了「测试改动：tests/repo/pg-gate.test.ts …」一行），复审对过
- [建议] 复审新看到的，不算进结论：spec「接口」写「新建三个文件，改四个」，修复又新建了 tests/repo/ci-workflow.test.ts，「接口」没列它，也没记修订 · 证据：spec.md「接口」原文；`git diff --stat a6e71e2 9b7ce13` · 不修：只算建议（在「接口」补一行并记修订，属澄清）

退化检查（修复有没有改坏别的）：9b7ce13 没动 ci.yml、lefthook.yml 和生产代码；新测试只读 ci.yml，跑脚本用的 bash 在 CI 的 ubuntu 机器上有；`pnpm check` 本机格式、lint、类型检查全过，单元测试 839 条只红沙箱里已知的 cli.test.ts 那一条，tests/repo 88 条全过；docs/README.md 里 00 那行变了，是 `--index` 按 00-baseline plan.md 的「需要你」重新生成的，和 main 上一致，不是退化。没发现退化。
单点核对：a1e32bf · spec.md：「接口」把「新建三个文件」改成四个，并列上 tests/repo/ci-workflow.test.ts（9b7ce13 已有的文件），「修订记录」加一行；验收标准和「一直要成立的规矩」没动，属澄清，没有放宽要求 · 通过

## 实施 · 2026-12-04 · CI 真跑
- 推送：`gh` 的令牌缺 `workflow` 权限，owner 跑 `gh auth refresh -h github.com -s workflow` 授权；`git push` 自己用的钥匙串凭据仍没有这个权限，推送时用 `git -c credential.helper= -c credential.helper='!gh auth git-credential' push` 让它走 `gh` 的令牌。
- 验收 6：PR yiongq/mortise#2 第一次运行（actions/runs/47257658524，提交 c0690f9）`checks`、`pg`、`spec-check`、`ci-ok` 四项全部成功。
- 用时（开放问题的后一半）：`checks` 2 分 33 秒，`pg` 1 分 38 秒，`spec-check` 20 秒，`ci-ok` 6 秒，整次约 3 分钟。每个 job 若按整分钟向上取整，一次约 7 分钟，每月 2000 分钟约够 280 次；取整规则官方页面没写，这是估计。够正常开发用，没有去问 owner。
- 验收 7：临时分支 `tmp-ci-red-check` 在 `tests/repo/commit-hook.test.ts` 加一条必然失败的断言，开草稿 PR yiongq/mortise#3（actions/runs/47260226238）：`checks` 失败（839 条里 1 条失败），`spec-check` 失败，`pg` 成功，`ci-ok` 失败。PR 已关闭、没合并；临时分支本地和远端都还在，没删。

## 验收 · 2026-12-04
走查：agent 在本机和 GitHub 上跑，原始输出贴在对话里。没有界面，录制是命令和输出的原样留档：`.sdd/local/walkthrough/restore-hooks-ci/run-1.txt`。
- 场景一 · 暂存一个格式不对的 `.ts` 文件再提交，`format` 失败，没有产生新提交（验收 1）
- 场景二 · 提交信息 `update stuff` 被 commitlint 拒绝，没有产生新提交；合规的提交照常通过，一次 3.7 秒左右，沙箱里也能跑（验收 2、3）
- 场景三 · PR yiongq/mortise#2 四项检查全部成功；临时 PR yiongq/mortise#3 弄坏一条测试后 `checks` 和 `ci-ok` 失败（验收 6、7）
- 验收 8（文档）：请 owner 在 PR 的改动里看 README.md 和 AGENTS.md。
- owner 的回复：没有逐个场景说对或不对，直接回了「restore-hooks-ci 改 implemented」。当场记下的不对之处：没有。

