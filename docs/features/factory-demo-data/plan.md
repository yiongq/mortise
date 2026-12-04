# factory-demo-data · plan

## 当前 / 需要你
当前：第 8 步做完。评审第 2 轮（审过 560a776，记录在 a49a83c）通过，没有 blocker 和 major。下一步是第 9 步：带你走查三个场景。
需要你：走查后验收，同意就说「factory-demo-data 改 implemented」。第 2 轮留了 4 条建议，都按「不修」处置，你可以推翻：不带 `--out` 写到仓库根这条没有测试；待料文字按机台分、待处理保养工单往前推一个周期这两条规则只有验收 12 守着；`data_as_of` 不早于停机只在默认种子上成立（别的种子不交付）；停机和保养之间还有几处对不上（「计划保养」停机没有对应工单等），归验收 13 你翻表时定。

## 步骤
- [x] 1. 按 D6 的结果定封测内容：选 A，批 ready 之前派调研子 agent 和核查 agent，结论改进 spec 的「表和列」「答案」两节和开放问题，调研记录进 log.md；选 C，等 owner 给清单再照着改；选 B，跳过
- [x] 2. 生成器骨架：`scripts/factory-demo-data/generate.ts` → `generateFactoryDemoData`，带种子的随机数，命令行参数 `--seed`、`--out`；`package.json` 加 `demo-data:factory`，并把 `scripts/factory-demo-data` 和 `demo-data` 加进 `format`、`format:check` 的路径清单。先写验收 1–3 的测试（`tests/repo/factory-demo-data.test.ts`，用例名带「factory-demo-data 验收 N」），看它红再写实现。命令行的测试用 node 加 tsx 直接起，不经 pnpm（沙箱里 pnpm 读 `~/.npmrc` 会报 EPERM）
- [x] 3. 按「接口」生成 9 张表和 `manifest.json`：先写验收 4–7、14 的测试，再实现
- [x] 4. 埋 11 处，写 `answers.json`：先写验收 9、10 的测试，再实现
- [x] 5. 「生成的」标记和个人信息检查：先写验收 8、11 的测试，再实现
- [x] 6. 用默认种子生成 `demo-data/factory/` 和 `demo-data/factory-answers/` 并提交；写验收 12 的测试
- [x] 7. AGENTS.md「开发」一节的目录布局加一行：`demo-data/` 放什么，用哪条命令重新生成
- [x] 8. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；在新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 9. 准备走查：带 owner 看三个场景，确认每个都有自动测试守着（第二个是人工验收）。一是同一种子跑两次，两份输出比对没有差别；二是打开设备台账、停机记录、维修保养工单三张 CSV，看叫法像不像封测厂（验收 13）；三是答案目录和数据目录分开放，数据目录里搜不到 `ANS-`。agent 先自己开着录制走通一遍
- [ ] 10. owner 验收 → 改 Status

## 交接
2026-12-04：分支 `factory-demo-data`（叠在 `phase1-specs` 上，没推送）。评审两轮：第 1 轮（审过 213d02b）不通过，处置在 aeca83a；第 2 轮（审过 560a776）通过，记录在 a49a83c。之后只改了 log.md 和 plan.md。`demo-data` 不进 `format` 的路径清单（oxfmt 会改写生成的 JSON）。`spec-check` 的 `review` 还会替 systems-config 报拦，等它的 PR 合进 main 后把这个分支变基过去；变基后提交号会变，按细则要补一次复审或核对。`pnpm test:pg` 这份不涉及。下一步：第 9 步走查，然后等 owner 验收。

## Open
（无）
