# skill-output-alignment · plan

## 当前 / 需要你
当前：owner 2026-12-06 回了 D1、D2、D3（都选 A）和档位（standard），已记进 decisions.md。Status 仍是 draft。
需要你：
1. 页头怎么连到两份旧 spec，两种做法选一种。做法一：开逐条替换模块，页头写「替换」。要你点名批三样：改门禁文件 `.sdd/config.json`（`modules` 加 `replace`，那个 PR 不开自动合并）；在 docs/spec-driven-dev.md「本项目补充」加一条能换的范围（建议「只许替换技能包的产出格式，和按它判的验收、规矩」）；这份「接口」第 4、5 节改写成被换掉那几节的全文。做法二：保持现在不写类别的页头（仓库里已有三份这么写，spec-check 不拦）。要你点名认一件事：这和流程文档「换掉一节要写替换并开模块」的字面不一致，这份照例外处理，原话记进 docs/decisions.md。agent 建议做法二：不动门禁，这份改的几节在正文里已经逐条写明换掉什么。
2. 批 ready 前看一眼两项自定：晨报不再另写 Markdown；四处没照上游（主会话会带给你）。
3. 都定了再说「skill-output-alignment 改 ready」。

## 步骤
- [x] 1. 读上游原文和两份旧 spec，起草 spec、决策卡、evidence，新上下文评审一遍
- [ ] 2. owner 批 ready
  - [x] 2.1 owner 回 D1 到 D3 和档位，原话记进 decisions.md，按选择改 spec
  - [ ] 2.2 owner 定页头的写法；看过两项自定；点名改 ready
- [ ] 3. 等依赖：morning-brief、maintenance-workorder 两份都改成 implemented（后一份的实现现在在草稿 PR yiongq/mortise#16）
- [ ] 4. 样式文件 `shared/scripts/page_style.css` 和拷贝，出处行、`NOTICE`；先写验收 9 的测试
- [ ] 5. 渲染脚本 `render_page.py`：先写验收 1 到 8 的测试，看它红再写；`pulse_compute.py` 里几处英文整句改成中文、补拖期天数和逐条停机分钟两类 figures 行，晨报已有的测试要是断言了这些英文，写一行「测试改动」
- [ ] 6. 改 `brief-page.md`、晨报 `SKILL.md`、`compute-engine.md`、包 README（晨报不再写 Markdown，流程四步）
- [ ] 7. 改保养工单的 `SKILL.md` 和两份 reference：第 8 段换成记录文件，README 提醒忽略 `breakdown-output/`
- [ ] 8. 真跑验收 10、11（每次真调飞书前问 owner），结果记进 log.md
- [ ] 9. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，按细则处置；重新生成 `docs/README.md`
- [ ] 10. 准备走查：带 owner 在浏览器里打开页面、读两个回复（验收 12）
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-06：起草完，分支 `claude/dreamy-tharp-ca3ae9`，没推送、没开 PR。两份旧 spec 只在页头各加了一行 `Changed by`，正文没动。上游原文读的是提交 `0222014`，要点在 evidence.md。owner 同日回了三张卡（都选 A）和档位，spec 不用重写。下一个会话：等 owner 定页头写法、批 ready；实现要等两份旧 spec 都 implemented。

## Open
1. 页头没写「增补」或「替换」，沿用仓库里已有的写法。要不要开逐条替换模块由 owner 定，两种做法写在「需要你」第 1 条；什么时候定：批 ready 之前。
2. maintenance-workorder 的 `Changed by` 这一行加在 main 上的版本里；它的实现分支合进来时页头可能要手工合一下。什么时候定：那个 PR 合并时，由合并的会话处理。
3. 这份对照的是 `maintenance-workorder-impl` 分支上的 spec。什么时候定：那个分支合进 main 时再核一遍「接口」第 5 节和验收 11。
