# skill-output-alignment · plan

## 当前 / 需要你
当前：spec 已 ready（2026-12-06），等依赖：maintenance-workorder 已 implemented，还差 morning-brief 改成 implemented 才开工。
需要你：合 PR yiongq/mortise#24（这份只含文档的 spec）。实现不用你做什么，等依赖。

## 步骤
- [x] 1. 读上游原文和两份旧 spec，起草 spec、决策卡、evidence，新上下文评审一遍
- [x] 2. owner 批 ready
  - [x] 2.1 owner 回 D1 到 D3 和档位，原话记进 decisions.md，按选择改 spec
  - [x] 2.2 owner 定页头的写法（沿用现有写法，不开逐条替换模块）
  - [x] 2.3 owner 看过两项自定，点名改 ready（2026-12-06「skill-output-alignment 改 ready」）
- [ ] 3. 等依赖：morning-brief、maintenance-workorder 两份都改成 implemented（后一份 2026-12-06 已改成 implemented，yiongq/mortise#26；还差 morning-brief）
- [ ] 4. 样式文件 `shared/scripts/page_style.css` 和拷贝，出处行、`NOTICE`；先写验收 9 的测试
- [ ] 5. 渲染脚本 `render_page.py`：先写验收 1 到 8 的测试，看它红再写；`pulse_compute.py` 里几处英文整句改成中文、补拖期天数和逐条停机分钟两类 figures 行，晨报已有的测试要是断言了这些英文，写一行「测试改动」
- [ ] 6. 改 `brief-page.md`、晨报 `SKILL.md`、`compute-engine.md`、包 README（晨报不再写 Markdown，流程四步）
- [ ] 7. 改保养工单的 `SKILL.md` 和两份 reference：第 8 段换成记录文件，README 提醒忽略 `breakdown-output/`
- [ ] 8. 真跑验收 10、11（每次真调飞书前问 owner），结果记进 log.md
- [ ] 9. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，按细则处置；重新生成 `docs/README.md`
- [ ] 10. 准备走查：带 owner 在浏览器里打开页面、读两个回复（验收 12）
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-06：起草完，分支 `claude/dreamy-tharp-ca3ae9`，没推送、没开 PR。两份旧 spec 只在页头各加了一行 `Changed by`，正文没动。上游原文读的是提交 `0222014`，要点在 evidence.md。owner 同日回了三张卡（都选 A）和档位，spec 不用重写。owner 同日批了 ready。下一个会话：spec 分支合进 `main` 后，实现从 `main` 另开分支，从第 3 步起；要等两份旧 spec 都 implemented。

## Open
1. 页头的写法：已定。owner 2026-12-06 同意沿用仓库里已有的不写类别的写法，不开逐条替换模块，不动门禁文件（decisions.md D4）。
2. maintenance-workorder 页头的 `Changed by` 行：已定。它的实现 2026-12-06 合进 main（yiongq/mortise#16），合最新 main 进本分支时没有冲突，这一行还在。
3. 对照的 maintenance-workorder 版本：已定。合进 main 后重核过，对得上（spec「开放问题」第 3 条和修订记录）。
