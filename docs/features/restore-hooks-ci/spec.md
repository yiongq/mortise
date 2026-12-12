# restore-hooks-ci

Status: implemented
Tier: standard — 新建门禁文件（CI 工作流、提交钩子），别的 spec 的把关都要靠它
Approved: ready · 2026-12-04 · 「restore-hooks-ci 改 ready，D1=A」 · 对话
Approved: implemented · 2026-12-04 · 「restore-hooks-ci 改 implemented」 · 对话
Changed by: deploy-tunnel（§接口）
Changed by: deploy-tunnel（§验收标准）
Changed by: ci-replay（§接口）
Changed by: ci-replay（§验收标准）

## 给你看的一页
做什么：把搬迁时拿掉的两道自动检查补回来。一道在提交时跑（钩子）：格式、lint、类型检查、spec-check、提交信息格式，几秒钟。一道在 GitHub 上跑（CI）：每个 PR 和每次推到 `main`，在干净机器上跑全量测试、真数据库测试和 spec-check。现在这两道都没有，全靠提交前自己记得跑。
你会看到：格式不对或提交信息不合规时，`git commit` 当场被拒；PR 页面上多出几项检查，最后一项叫 `ci-ok`，它绿了才说明全部通过。
不做：登录（OAuth）和浏览器两组测试这次不进 CI（要你定，见下面「要你定的」）；不做「只改文档就跳过测试」这类提速；不做突变测试的分片；不补分层守卫测试和 Python 检查（README 里另外两项）。
代价和已知限制：
- GitHub 不让免费套餐的私有仓库设「必需检查」，所以 `ci-ok` 红了，GitHub 自己不会拦合并。这次在 AGENTS.md 加一条规矩：`ci-ok` 不绿不合。仓库公开或升级套餐后，再把它设成必需检查。
- 提交钩子能被 `--no-verify` 跳过，AGENTS.md 已经禁止；真正兜底的是 CI。
- 提交时不跑测试：全量测试要 14 秒左右，其中一条在 Claude 的沙箱里必然失败，放进钩子会让 agent 提交不了。测试交给 CI。
- 钩子要每个克隆手动装一次（一条命令，写进 README 和 AGENTS.md）；忘了装就没有提交时这一道，只剩 CI。
- 多一个开发依赖 lefthook。
- 私有仓库的 CI 用量有月度免费额度，具体数字还没核实（见开放问题）。
要你定的：1 张卡（登录和浏览器两组测试这次进不进 CI，推荐「这次不进」，选错不难退）。agent 另外自定了 5 项，见决策卡文件的「agent 自定」，你可以推翻。
怎么算做完：
1. 格式不对的改动提交不了（验收 1）
2. 提交信息不合规提交不了（验收 2）
3. 正常的提交照常通过，沙箱里也一样，耗时在 30 秒上限内（验收 3）
4. 钩子的内容被测试钉死，悄悄删一项会红（验收 4）
5. CI 工作流的结构被测试钉死：四个 job、真库 job 不许跳过、`ci-ok` 等齐前三个（验收 5）
6. 这份 spec 自己的 PR 上，`ci-ok` 是绿的（验收 6）
7. 故意弄坏一条测试推上去，`ci-ok` 变红（验收 7）
8. README 和 AGENTS.md 里「还没补回」的说法改成现状（验收 8）

## 外部依据
- 工作流用到的 action 版本标签都存在：`actions/checkout@v7`、`pnpm/action-setup@v6`、`actions/setup-node@v7`、`actions/upload-artifact@v7`、`actions/download-artifact@v8`。来源：2026-12-04 用 GitHub 接口逐个查标签。
- lefthook 最新版是 2.2.4（2026-11-26 发布），npm 上同号。来源：2026-12-04 查 GitHub 发布页接口和 npm。
- 免费套餐的私有仓库不能设分支保护：查本仓库 `main` 的分支保护，接口回 403「Upgrade to GitHub Pro or make this repository public」；自动合并同样不可用。来源：2026-12-04 实际调用。
- 被跳过的 job 在 GitHub 上算成功，所以汇总检查要逐个要求 `success`。来源：sdd skill 的 `references/ci.md`（查证 2026-11-28），未重查。
- 起点是两份现成文件：sdd skill 的 `assets/templates/standard/ci.yml`、`lefthook.yml`，和原仓库 biz-agent-kit 的 `.github/workflows/ci.yml`、`lefthook.yml`（Apache-2.0，同一个 owner）。

## 接口
新建四个文件，改四个。

`lefthook.yml`（新建），完整内容：

```yaml
pre-commit:
  piped: true
  jobs:
    - name: sdd
      run: python3 .sdd/spec-check.py --staged
    - name: format
      run: python3 .sdd/spec-check.py --run format:check
    - name: lint
      run: python3 .sdd/spec-check.py --run lint
    - name: typecheck
      run: python3 .sdd/spec-check.py --run typecheck

commit-msg:
  jobs:
    - name: commitlint
      run: pnpm exec commitlint --edit {1}
```

`.github/workflows/ci.yml`（新建）。触发：`pull_request`，和推到 `main`。权限只有 `contents: read`。四个 job：

```text
checks      ubuntu-latest    装依赖 → format:check → lint → typecheck → test → 上传 reports（名字 test-reports）
pg          ubuntu-24.04     服务容器 postgres:18.6 → 装依赖 → test:pg → 上传 reports（名字 test-reports-pg）
spec-check  needs checks、pg；拉全部历史；下载 test-reports* → spec-check.py；
            PR 事件里再跑 --red-on-base 和 --mutants
ci-ok       needs checks、pg、spec-check；前三个有一个不是 success 就失败（被跳过也算失败）
```

`pg` job 的写法沿用原仓库：服务容器镜像和 `scripts/pg-test-up.sh` 里的 `PG_IMAGE` 相同，环境变量只有 `POSTGRES_HOST_AUTH_METHOD: trust`，带健康检查；job 和 `pnpm run test:pg` 那一步上都没有 `if`、`continue-on-error`。

改动的文件：
- `package.json`：`devDependencies` 加 `lefthook`；`format`、`format:check` 的路径清单加上 `lefthook.yml` 和 `.github`。
- `tests/repo/pg-gate.test.ts`：去掉「01 验收 19」那条的 `skip`，断言改成对上面四个 job（原来还要求 `oauth`、`browser`、`mutants` 三个 job，这次没有）。
- `tests/repo/commit-hook.test.ts`（新建）：把 `lefthook.yml` 整份钉死。
- `tests/repo/ci-workflow.test.ts`（新建）：钉死触发条件、`checks` 和 `spec-check` 里拦人的步骤，并把 `ci-ok` 的判断脚本真跑一遍。
- `README.md`、`AGENTS.md`：见验收 8。

### 迁移和回退
没有存盘数据，没有格式变化。回退：删掉这两个文件并 `pnpm exec lefthook uninstall`。上线不算这份 spec 的完成条件。

## 一直要成立的规矩
- `lefthook.yml` 解析出来的内容和测试里写的那一份完全相等；多一个 `skip`、少一个 job 都让测试变红。
- CI 的 `pg` job 的键只有 `name`、`runs-on`、`services`、`steps`；跑 `test:pg` 的那一步的键只有 `env`、`run`。
- `ci-ok` 的 `needs` 包含工作流里其它每一个 job。
- 工作流文件里没有 `paths`、`paths-ignore`；`ci-ok` 的条件只有「没被取消就跑」。
- 钩子里不出现 `test`、`test:pg`、`test:oauth`。

## 验收标准
1. 装好钩子后，暂存一个格式不对的 `.ts` 文件再 `git commit`，退出码非 0，没有产生新提交。（人工）
2. 装好钩子后，用提交信息 `update stuff` 提交，退出码非 0，没有产生新提交；换成 `docs: fix typo` 就通过。（人工）
3. 在 Claude 的 Bash 沙箱里提交一处合规的文档改动，提交成功；`.sdd/local/timing.jsonl` 里这次提交各项耗时合计不超过 `.sdd/config.json` 的 `commit_time_limit_s`。（人工）
4. `tests/repo/commit-hook.test.ts` 里有一条测试，把 `lefthook.yml` 解析后和「接口」一节那份内容做深度相等比较。
5. `tests/repo/pg-gate.test.ts` 里那条测试不再是 skip，并断言：工作流的 job 恰好是 `checks`、`pg`、`spec-check`、`ci-ok`；`pg` job 满足上面第二条规矩，镜像和 `scripts/pg-test-up.sh` 一致；`ci-ok` 和 `spec-check` 的 `needs` 都含 `pg`；`spec-check` 有一步按 `test-reports*` 下载报告；没配 `TEST_DATABASE_URL` 时真库测试的全局准备报错而不是跳过。
6. 这份 spec 的 PR 上，`checks`、`pg`、`spec-check`、`ci-ok` 四项都是成功。（live）
7. 在一个临时分支上把任意一条单元测试改成必然失败，开一个草稿 PR：`checks` 失败，`ci-ok` 失败。看完关掉这个 PR，不合并。（live）
8. `README.md`「搬迁时暂时拿掉的东西」里不再列提交钩子和 CI，并写了装钩子的那条命令；`AGENTS.md`「开发」一节里「提交钩子和 CI 搬迁时拿掉了、还没补回」那句改成现状，写明装钩子的命令和「`ci-ok` 不绿不合」。（人工）

## 开放问题
- 私有仓库免费套餐每月有多少 CI 分钟、一次完整运行用掉多少：实施第 1 步查 GitHub 官方计费文档，并从验收 6 那次运行读实际用时，记进 log.md。如果一个月撑不住正常开发，停下来问 owner。

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
- 2026-12-04 · 接口 · 评审指出汇总检查和另外两处门禁步骤没有测试守，补了一个测试文件，这里列上（澄清，不改要求） · 9b7ce13
