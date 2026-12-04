# restore-hooks-ci · log

## 实施 · 2026-12-04
- CI 额度（开放问题的前一半）：GitHub 官方计费页（docs.github.com/en/billing/concepts/product-billing/github-actions，2026-12-04 读）写的是：GitHub Free 每月含 12 美元的计算用量和 500 MB 的产物存储；Linux 2 核标准机每分钟 0.006 美元；账号没有有效付款方式时，用完含的用量就停，不会扣钱。页面没写分钟数，12 ÷ 0.006 = 2000 分钟是自己算的；不足一分钟怎么计、`ubuntu-latest` 对应哪一档，页面没写。
- 装钩子：`pnpm exec lefthook install` 在 Claude 的沙箱里写不了 `.git/hooks`，要到沙箱外跑。第一次没注意，一条说明是 `update stuff` 的提交进了本地分支，装好钩子后用 `git commit --amend` 改成了合规的说明（没推送过）。已写进 AGENTS.md「开发」一节。
- 钩子在沙箱里能跑：不合规的提交说明被拒，合规的通过。
