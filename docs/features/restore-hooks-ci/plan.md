# restore-hooks-ci · plan

## 当前 / 需要你
当前：spec 是草稿，还没开工。
需要你：读 spec 开头的「给你看的一页」，定决策卡 D1（推荐 A），然后回一句「restore-hooks-ci 改 ready，D1=A」。agent 自定的 5 项在 decisions.md，不同意就说。

## 步骤
- [ ] 1. 查 GitHub 官方计费文档里私有仓库免费套餐的 CI 额度，记进 log.md；`pnpm add -D lefthook`
- [ ] 2. 写 `tests/repo/commit-hook.test.ts`（验收 4），改 `tests/repo/pg-gate.test.ts`（验收 5，去掉 skip），先确认是红的。测试改动：tests/repo/pg-gate.test.ts ·「01 验收 19」· 原断言要求 oauth、browser、mutants 三个 job，这次 CI 没有，改成对四个 job
- [ ] 3. 写 `lefthook.yml` 和 `.github/workflows/ci.yml`，`package.json` 的格式检查路径加上这两处；测试转绿；本机装钩子
- [ ] 4. 改 `README.md` 和 `AGENTS.md`（验收 8）；总参考「以后再说」里把这一项拿掉
- [ ] 5. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；推分支开 PR，看验收 6；另开临时草稿 PR 做验收 7，看完关掉；实际用时记进 log.md
- [ ] 6. 新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 7. 准备走查：带 owner 看三个场景（格式不对提交被拒、提交信息不对被拒、PR 上 `ci-ok` 绿和故意弄坏后变红），agent 先自己走通一遍
- [ ] 8. owner 验收 → 改 Status

## 交接
2026-12-04：刚起草完 spec、plan、决策卡，等 owner 定 D1、批 ready。半成品：无，分支 `restore-hooks-ci` 上只有这三份文档。下一步：owner 批了就从第 1 步做。这个 PR 改门禁文件，不开自动合并，由 owner 合。

## Open
（无）
