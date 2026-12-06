# skill-output-alignment · log

## 评审 · 2026-12-06 · 审过 a8d776ca
草稿评审，一轮，新上下文（Opus），只读 spec、决策卡、evidence 和对照材料，实跑了计算脚本。审的是修订前的草稿，下面的处置都已在 a8d776ca 里。1 条 blocker、7 条 major、5 条建议。
- [blocker] 页面和摘要要的几类数 `figures.csv` 里没有（合计完成率、拖期天数、「另有 N 条」、逐条停机分钟），而渲染脚本不许做算术：已修。拖期天数和逐条停机分钟由计算脚本补成新的 figures 行；合计只留计划和良品，不写合计完成率；超过 10 行只写「只显示前 10 行」。
- [major] 「还在停」和「算不出」两条规定相撞：已修，写成唯一的例外。
- [major] 要改成中文的英文整句列得不对（列了不存在的 OEE 原因，漏了 `checked_nothing_wrong` 的 `line` 等）：已修，清单改过，并以验收 4 为准。
- [major] 晨报的手算退路和几份 reference 没交代：已修，「接口」第 1、4 节补上。
- [major] 改了晨报第 1 节却没进页头；改晨报哪几条验收没说：已修。
- [major] 对照的保养工单 spec 不是最新（验收 16 已改、第 5 节第 6 步提到结构化记录）：已修，改对照实现分支上的版本，页头加第 5 节。
- [major] D3 两处代价写错：已修。
- [major] 四处没照上游、没写明：已修，记成两条自定并在「给你看的一页」里点出。
- [建议] D1 的理由措辞、自检「地址」改「属性值」、八张表的覆盖格、evidence 两处转述、代号放句末：都已改。
- [建议] 「不写 Markdown」和记录文件名该出卡：不改成卡，写进 D1 的前言和自定并请 owner 留意；理由是两样都只动技能包里的文件，没有别处读它们，可逆。

## 实施 · 2026-12-06 · 合 main 后重核
maintenance-workorder 的实现合进 main（yiongq/mortise#16，1f7e5a8e）后，把最新 main 合进本分支，没有冲突；两份旧 spec 页头的 `Changed by` 行都在。对着合进来的 maintenance-workorder spec 重核这份引用它的地方：第 4 节第 8 段还是「结构化记录：一个 JSON 代码块」；第 5 节第 6 步的原句和这份引的一字不差；两条规矩、真跑通则里「取回复里最后一个 JSON 代码块」、验收 14 的「提交前最近一条回复的结构化记录」都还在；验收 16 按工具调用记录判、用词「超声功率」，和这份验收 11 用的一样；验收 11 不再指定劈刀，这份没引那部分。结论：spec 的要求不用改，只把「开放问题」第 3 条改成已定并记一行修订。技能文件里还有六处「结构化记录」，是这份实现时要改的（plan 第 7 步）。

## 实施 · 2026-12-06 · 线下部分（plan 第 4 到 7 步）
分支 `skill-output-alignment-impl`，从 main（7759d765）起。测试先写：`tests/skill-packs/manufacturing/render.test.ts`（验收 1 到 8）和 `format.test.ts` 里的验收 9，先跑了一遍，9 条全红，再写实现。
- 样式：`shared/scripts/page_style.css` 和晨报 `scripts/` 里的拷贝，改编自上游 `shared/artifact-style.md`，首行出处，`NOTICE` 各一行。变量名和色值照上游；字体换成系统字体、中文在前；去掉 `data-theme` 手动切换和车间平面图。
- 渲染脚本：`render_page.py`，新写，没抄上游 `render_short.py`。面板、自检、退出码、摘要要点照「接口」第 2、4 节。
- 计算脚本：写给人看的英文句子换成中文（缺口、数据问题的 `what` 和 `fix`、「查过，没问题」的 `line`、`today.unpriced`、`context.day_boundary`、`context.unavailable` 的 `not_computable`，另加 OEE 各机台的 `why_not`，页面会显示它）；补 4 类 figures 行（见 spec 修订记录）。前后各跑一次演示数据对过：原有 402 行里只有 `problem.1.what` 到 `problem.3.what` 和 `figures.rows` 这 4 行的值变了，别的 `id` 和 `value` 都没变。`fix` 两句里的行数去掉了（「这 3 行」改成「这几行」），页面上不留没有 `data-fig` 的数。
- 说明文件：`brief-page.md` 重写成改编件（上游 `operations-dashboard.md`），晨报 `SKILL.md` 改成四步，`compute-engine.md` 的「页面怎么用」一列和日记录那句照改；保养工单 `SKILL.md` 第 8 段换成记录文件，两份 reference 里的「结构化记录」改成「记录文件」；包 README 改了晨报和故障诊断的说明、`.gitignore` 提示（顺带补上 `breakdown-data/`）、「新写的文件」。
- 没改的：`mismatch-classes.md` 和 `absent-is-not-zero.md`（连同 `shared/` 的源头）读过，里面说到页面的句子（「页面上标待确认」「新鲜度写在最上面」）和第 4 节不冲突，一个字没动。
- 晨报已有的测试一条没改：`compute.test.ts` 断言的 `status` 英文值、缺口里的「夜班」都还成立。`format.test.ts` 是加：出处行检查的范围加上 `.css`，新增验收 9 的用例，没有删改已有断言。
- 已知的小处：OEE 的原因、`unmatched` 那类数据问题里夹的归一规则说明（`why`）还可能带英文短语，演示数据里不出现；页面没在浏览器里看过样子（本机的预览工具打不开本地文件的截图），留给验收 12。
- 检查：`pnpm check` 全绿（84 个文件、1206 条，沙箱外、Homebrew 的 python3）。没做：第 8 步真跑、第 10、11 步；没调飞书；没动 `docs/README.md`、总参考「以后再说」和门禁文件。

