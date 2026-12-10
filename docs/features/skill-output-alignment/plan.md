# skill-output-alignment · plan

## 当前 / 需要你
当前：实现已合进 main（yiongq/mortise#27，合并提交 0092bb7a，2026-12-11，owner 说「同意，合并 #27」）。Status 仍是 ready，没改 implemented。2026-12-07 真跑发现的五处修完后没再真跑：「回复的内容等于记录文件的 `draft.description`」只经过评审和测试，没在真模型上验过。owner 说不需要演示了，演示环境已清掉。
需要你：
1. 验收 10、11 的真跑和你的验收 12 还开着；不真跑的话，这三条怎么了结、Status 什么时候改，要你定。
2. Open 第 5 条：要不要加脚本守住「回复内容等于写进去的内容」，留着等你定。
3. 请认一下修订记录里的一条：编号的数据问题表不受「每个列表最多 10 行」限制。建议接受。
4. 这份 PR 的评审超过了三轮，spec-check 有一条警告，照细则告诉你一声。
5. `docs/README.md` 重新生成和总参考「以后再说」留给收尾 PR，还没做。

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
2026-12-11：yiongq/mortise#27 已普通合并进 main（0092bb7a），CI 在 head b581cf83 上全绿，没改门禁文件。合并后这笔记录在 `skill-output-alignment-merge-notes`（从合并后的 main 起，只改这份 plan）。没做第 8、10、11 步；第 9 步里的检查和评审做过，`docs/README.md` 没重新生成。修复后没再真跑，草稿内容和写入内容一致这一点没在真模型上验过。评审里标「不修」的几条见 log.md。下一个会话：等 owner 定「需要你」第 1、2 条；Status 不要自己改。

## Open
1. 页头的写法：已定。owner 2026-12-06 同意沿用仓库里已有的不写类别的写法，不开逐条替换模块，不动门禁文件（decisions.md D4）。
2. maintenance-workorder 页头的 `Changed by` 行：已定。它的实现 2026-12-06 合进 main（yiongq/mortise#16），合最新 main 进本分支时没有冲突，这一行还在。
3. 对照的 maintenance-workorder 版本：已定。合进 main 后重核过，对得上（spec「开放问题」第 3 条和修订记录）。
4. 保养工单 `SKILL.md`「第 4 步：提交和审批」里「草稿在三处一致」那句：已定。yiongq/mortise#23 合进 main 后，本分支 merge 时改成了 spec「接口」第 6 节第 3 条的说法。
5. 「回复的内容等于记录文件的 `draft.description`」现在只靠说明和人工判（验收 11）。要脚本守，可以给 `draft.py` 加一个从记录文件印出回复第 7 段的用法，模型照抄它的输出；这是新机制，要 owner 点名才做。owner 2026-12-11 定了先不加；之后 owner 说不再真跑，这条留着。
