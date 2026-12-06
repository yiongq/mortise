# skill-output-alignment · plan

## 当前 / 需要你
当前：spec 草稿写完，等 owner 回决策卡。
需要你：回 3 张决策卡（D1 页面由脚本出还是模型写；D2 保养工单要不要也出页面；D3 这份和两份旧 spec 谁先收口），确认档位 standard；都定了再说「skill-output-alignment 改 ready」。

## 步骤
- [x] 1. 读上游原文和两份旧 spec，起草 spec、决策卡、evidence，新上下文评审一遍
- [ ] 2. owner 回 D1 到 D3 和档位，原话记进 decisions.md，按选择改 spec；owner 批 ready
- [ ] 3. 等依赖：maintenance-workorder 的实现合进 main（现在在草稿 PR yiongq/mortise#16）；D3 选「旧的先收口」时，等两份旧 spec 改成 implemented
- [ ] 4. 样式文件 `shared/scripts/page_style.css` 和拷贝，出处行、`NOTICE`；先写验收 9 的测试
- [ ] 5. 渲染脚本 `render_page.py`：先写验收 1 到 8 的测试，看它红再写；`pulse_compute.py` 里几处英文整句改成中文、补拖期天数和逐条停机分钟两类 figures 行，晨报已有的测试要是断言了这些英文，写一行「测试改动」
- [ ] 6. 改 `brief-page.md`、晨报 `SKILL.md`、`compute-engine.md`、包 README（晨报不再写 Markdown，流程四步）
- [ ] 7. 改保养工单的 `SKILL.md` 和两份 reference：第 8 段换成记录文件，README 提醒忽略 `breakdown-output/`
- [ ] 8. 真跑验收 10、11（每次真调飞书前问 owner），结果记进 log.md
- [ ] 9. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，按细则处置；重新生成 `docs/README.md`
- [ ] 10. 准备走查：带 owner 在浏览器里打开页面、读两个回复（验收 12）
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-06：起草完，分支 `claude/dreamy-tharp-ca3ae9`，没推送、没开 PR。两份旧 spec 只在页头各加了一行 `Changed by`，正文没动。上游原文读的是提交 `0222014`，要点在 evidence.md。下一个会话：等 owner 回卡；D1 选了 B 的话，「接口」第 1 到 4 节和验收 1 到 9 要重写成「模型照样式参考文件手写」，改动不小。

## Open
1. 页头没写「增补」或「替换」，沿用仓库里已有的写法。要不要开逐条替换模块，跟 D3 一起由 owner 定；什么时候定：回 D3 时。
2. maintenance-workorder 的 `Changed by` 这一行加在 main 上的版本里；它的实现分支合进来时页头可能要手工合一下。什么时候定：那个 PR 合并时，由合并的会话处理。
3. 这份对照的是 `maintenance-workorder-impl` 分支上的 spec。什么时候定：那个分支合进 main 时再核一遍「接口」第 5 节和验收 11。
