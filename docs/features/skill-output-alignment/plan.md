# skill-output-alignment · plan

## 当前 / 需要你
当前：线下部分做完了（第 4 到 7 步），在分支 `skill-output-alignment-impl`，只在本机提交，没推送、没开 PR。验收 1 到 9 的测试全绿，独立评审三轮，最后一轮通过。第 9 步还差收尾时重新生成 `docs/README.md`。
需要你：
1. 推送和开 PR 要你说了才做。
2. 请认一下修订记录里的一条：编号的数据问题表不受「每个列表最多 10 行」限制（自检要求表头条数等于表里的行数，两条相撞，取了不截断）。建议接受；不接受的话改成截断并在表头写总条数。
3. 真跑的验收 10、11 和你的验收 12 等 morning-brief 的真跑一起，到时再找你。

## 步骤
- [x] 1. 读上游原文和两份旧 spec，起草 spec、决策卡、evidence，新上下文评审一遍
- [x] 2. owner 批 ready
  - [x] 2.1 owner 回 D1 到 D3 和档位，原话记进 decisions.md，按选择改 spec
  - [x] 2.2 owner 定页头的写法（沿用现有写法，不开逐条替换模块）
  - [x] 2.3 owner 看过两项自定，点名改 ready（2026-12-06「skill-output-alignment 改 ready」）
- [x] 3. 先后（D3 改判）：线下部分不等旧 spec 收口，现在做；第 8、10、11 步等 morning-brief 的真跑一起
- [x] 4. 样式文件 `shared/scripts/page_style.css` 和拷贝，出处行、`NOTICE`；先写验收 9 的测试
- [x] 5. 渲染脚本 `render_page.py`：先写验收 1 到 8 的测试，看它红再写；`pulse_compute.py` 里几处英文整句改成中文、补拖期天数和逐条停机分钟两类 figures 行，晨报已有的测试要是断言了这些英文，写一行「测试改动」
- [x] 6. 改 `brief-page.md`、晨报 `SKILL.md`、`compute-engine.md`、包 README（晨报不再写 Markdown，流程四步）
- [x] 7. 改保养工单的 `SKILL.md` 和两份 reference：第 8 段换成记录文件，README 提醒忽略 `breakdown-output/`
- [ ] 8. 真跑验收 10、11（每次真调飞书前问 owner），结果记进 log.md
- [ ] 9. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，按细则处置；重新生成 `docs/README.md`
- [ ] 10. 准备走查：带 owner 在浏览器里打开页面、读两个回复（验收 12）
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-06：线下部分实现在 `skill-output-alignment-impl`（从 main 7759d765 起），没推送。做了第 4 到 7 步和第 9 步的检查、评审；`docs/README.md` 和总参考「以后再说」没动，留给收尾 PR。没做第 8、10、11 步，没调飞书。评审三轮，最后一轮通过；标了「不修：留给以后」的几条建议见 log.md 第 3 轮评审记录，收尾时挪进「以后再说」。页面没在浏览器里看过样子。下一个会话：等 owner 说推送；之后等 morning-brief 的真跑，一起做第 8 步。

## Open
1. 页头的写法：已定。owner 2026-12-06 同意沿用仓库里已有的不写类别的写法，不开逐条替换模块，不动门禁文件（decisions.md D4）。
2. maintenance-workorder 页头的 `Changed by` 行：已定。它的实现 2026-12-06 合进 main（yiongq/mortise#16），合最新 main 进本分支时没有冲突，这一行还在。
3. 对照的 maintenance-workorder 版本：已定。合进 main 后重核过，对得上（spec「开放问题」第 3 条和修订记录）。
