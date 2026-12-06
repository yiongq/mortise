# skill-output-alignment · plan

## 当前 / 需要你
当前：线下部分做完了（第 4 到 7 步），页面排法照 owner 2026-12-07 同意的示意图改过（D5），复审通过。分支 `skill-output-alignment-impl`，owner 同意评审过了就推、开草稿 PR。第 9 步还差收尾时重新生成 `docs/README.md`。
需要你：
1. 请认一下修订记录里的一条：编号的数据问题表不受「每个列表最多 10 行」限制（自检要求表头条数等于表里的行数，两条相撞，取了不截断）。建议接受；不接受的话改成截断并在表头写总条数。
2. 真跑的验收 10、11 和你的验收 12 等 morning-brief 的真跑一起，到时再找你。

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
2026-12-07：线下部分和页面改版都在 `skill-output-alignment-impl`（从 main 7759d765 起），草稿 PR 只含线下部分。`docs/README.md` 和总参考「以后再说」没动，留给收尾 PR；评审里标「不修」并写了「收尾时挪进以后再说」的几条见 log.md。没做第 8、10、11 步，没调飞书。页面浅色、深色在无头 Chrome 里看过，窄屏没验证。下一个会话：等 morning-brief 的真跑，一起做第 8 步。

## Open
1. 页头的写法：已定。owner 2026-12-06 同意沿用仓库里已有的不写类别的写法，不开逐条替换模块，不动门禁文件（decisions.md D4）。
2. maintenance-workorder 页头的 `Changed by` 行：已定。它的实现 2026-12-06 合进 main（yiongq/mortise#16），合最新 main 进本分支时没有冲突，这一行还在。
3. 对照的 maintenance-workorder 版本：已定。合进 main 后重核过，对得上（spec「开放问题」第 3 条和修订记录）。
4. yiongq/mortise#23 合进 main、本分支 merge 之后：把保养工单 `SKILL.md`「第 4 步：提交和审批」里「草稿在三处一致这条照样要守」改成 spec「接口」第 6 节第 3 条的说法（`draft` 和写工具参数一字不差，回复第 7 段是可读子集）。现在不动是因为 #23 改的就是它上一行，动了会冲突。
