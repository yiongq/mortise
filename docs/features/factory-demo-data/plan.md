# factory-demo-data · plan

## 当前 / 需要你
当前：spec 是 draft，6 张决策卡等你定。D6 选 A 的话，批 ready 之前先做第 1 步的调研，改完 spec 再请你批。
需要你：读 spec.md 的「给你看的一页」和 decisions.md 的 6 张卡。D1 选错难退，要单独回一行，比如「D1=A」；其余可以整批回，比如「factory-demo-data D2–D6 按推荐」。卡定了以后（D6 选 A 就等调研改完 spec），回一句「factory-demo-data 改 ready」。

## 步骤
- [ ] 1. 按 D6 的结果定封测内容：选 A，批 ready 之前派调研子 agent 和核查 agent，结论改进 spec 的「表和列」「答案」两节和开放问题，调研记录进 log.md；选 C，等 owner 给清单再照着改；选 B，跳过
- [ ] 2. 生成器骨架：`scripts/factory-demo-data/generate.ts` → `generateFactoryDemoData`，带种子的随机数，命令行参数 `--seed`、`--out`；`package.json` 加 `demo-data:factory`，并把 `scripts/factory-demo-data` 和 `demo-data` 加进 `format`、`format:check` 的路径清单。先写验收 1–3 的测试（`tests/repo/factory-demo-data.test.ts`，用例名带「factory-demo-data 验收 N」），看它红再写实现。命令行的测试用 node 加 tsx 直接起，不经 pnpm（沙箱里 pnpm 读 `~/.npmrc` 会报 EPERM）
- [ ] 3. 按「接口」生成 9 张表和 `manifest.json`：先写验收 4–7、14 的测试，再实现
- [ ] 4. 埋 11 处，写 `answers.json`：先写验收 9、10 的测试，再实现
- [ ] 5. 「生成的」标记和个人信息检查：先写验收 8、11 的测试，再实现
- [ ] 6. 用默认种子生成 `demo-data/factory/` 和 `demo-data/factory-answers/` 并提交；写验收 12 的测试
- [ ] 7. AGENTS.md「开发」一节的目录布局加一行：`demo-data/` 放什么，用哪条命令重新生成
- [ ] 8. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；在新上下文里独立评审，带证据的问题按细则分类处置
- [ ] 9. 准备走查：带 owner 看三个场景，确认每个都有自动测试守着（第二个是人工验收）。一是同一种子跑两次，两份输出比对没有差别；二是打开设备台账、停机记录、维修保养工单三张 CSV，看叫法像不像封测厂（验收 13）；三是答案目录和数据目录分开放，数据目录里搜不到 `ANS-`。agent 先自己开着录制走通一遍
- [ ] 10. owner 验收 → 改 Status

## 交接
2026-12-04：spec、plan、决策卡的草稿都写完了，行业按 owner 当天定的「半导体封测」改过。没写代码，也没生成数据。下一步：等 owner 回 6 张卡；D6 选 A 就先做第 1 步的调研，再请批 ready。

## Open
（无）
