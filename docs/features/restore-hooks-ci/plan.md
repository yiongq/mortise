# restore-hooks-ci · plan

## 当前 / 需要你
当前：钩子、CI 文件、测试、文档都做完并在本地提交；独立评审第一轮报了三条 major，已修，等复审。第 5 步卡在推送：`gh` 的令牌没有 `workflow` 权限，GitHub 拒收含工作流文件的分支。
需要你：在终端跑 `gh auth refresh -h github.com -s workflow`，在浏览器里同意，然后告诉 agent。

## 步骤
- [x] 1. 查 GitHub 官方计费文档里私有仓库免费套餐的 CI 额度，记进 log.md；`pnpm add -D lefthook`
- [x] 2. 写 `tests/repo/commit-hook.test.ts`（验收 4），改 `tests/repo/pg-gate.test.ts`（验收 5，去掉 skip），先确认是红的。测试改动：tests/repo/pg-gate.test.ts ·「01 验收 19」· 原断言要求 oauth、browser、mutants 三个 job，这次 CI 没有，改成对四个 job
- [x] 3. 写 `lefthook.yml` 和 `.github/workflows/ci.yml`，`package.json` 的格式检查路径加上这两处；测试转绿；本机装钩子
- [x] 4. 改 `README.md` 和 `AGENTS.md`（验收 8）；总参考「以后再说」里把这一项拿掉
- [ ] 5. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；推分支开 PR，看验收 6；另开临时草稿 PR 做验收 7，看完关掉；实际用时记进 log.md
- [x] 6. 新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 7. 准备走查：带 owner 看三个场景（格式不对提交被拒、提交信息不对被拒、PR 上 `ci-ok` 绿和故意弄坏后变红），agent 先自己走通一遍
- [ ] 8. owner 验收 → 改 Status

## 交接
2026-12-04：已做：第 1–4、6 步；`lefthook.yml`、`.github/workflows/ci.yml`、三份门禁测试（`tests/repo/commit-hook.test.ts`、`pg-gate.test.ts`、`ci-workflow.test.ts`）、文档；钩子已在本机装好。半成品：第 5 步没做，分支 `restore-hooks-ci` 还没推上去（令牌缺 `workflow` 权限，要 owner 授权）；验收 6、7 要等 CI 真跑。下一步：owner 授权后推分支、开草稿 PR，看四个 job 的结果和用时记进 log.md；再开临时草稿 PR 做验收 7，看完关掉。这个 PR 改门禁文件，不开自动合并，由 owner 合。

## Open
（无）
