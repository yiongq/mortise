# restore-hooks-ci · plan

## 当前 / 需要你
当前：第 1–7 步做完。评审通过；CI 在 GitHub 上真跑过，验收 6（四项全绿）、验收 7（故意弄坏后 `ci-ok` 变红）都成立；走查的场景 agent 已自己走通。
需要你：看走查的三个场景，逐个回一句对或不对；都对就回「restore-hooks-ci 改 implemented」。之后这个 PR（yiongq/mortise#2）改了门禁文件，由你合。

## 步骤
- [x] 1. 查 GitHub 官方计费文档里私有仓库免费套餐的 CI 额度，记进 log.md；`pnpm add -D lefthook`
- [x] 2. 写 `tests/repo/commit-hook.test.ts`（验收 4），改 `tests/repo/pg-gate.test.ts`（验收 5，去掉 skip），先确认是红的。测试改动：tests/repo/pg-gate.test.ts ·「01 验收 19」· 原断言要求 oauth、browser、mutants 三个 job，这次 CI 没有，改成对四个 job
- [x] 3. 写 `lefthook.yml` 和 `.github/workflows/ci.yml`，`package.json` 的格式检查路径加上这两处；测试转绿；本机装钩子
- [x] 4. 改 `README.md` 和 `AGENTS.md`（验收 8）；总参考「以后再说」里把这一项拿掉
- [x] 5. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；推分支开 PR，看验收 6；另开临时草稿 PR 做验收 7，看完关掉；实际用时记进 log.md
- [x] 6. 新上下文里独立评审，带证据的问题按细则分类处置
- [x] 7. 准备走查：带 owner 看三个场景（格式不对提交被拒、提交信息不对被拒、PR 上 `ci-ok` 绿和故意弄坏后变红），agent 先自己走通一遍
- [ ] 8. owner 验收 → 改 Status

## 交接
2026-12-04：已做：第 1–7 步；PR yiongq/mortise#2（草稿）四项检查全绿；临时 PR yiongq/mortise#3 验证过 `ci-ok` 会变红，已关闭。半成品：无。临时分支 `tmp-ci-red-check` 本地和远端都没删，等 owner 说删。下一步：owner 走查验收 → 改 Status、记验收、PR 标成可评审，由 owner 合。

## Open
（无）
