# skill-output-alignment · 先核实

上游指 `anthropics/claude-plugins-official` 仓库的 `plugins/claude-for-manufacturing/`，提交 `0222014`（全号 `0222014ee4c005916dd3662a736fa3d0409b89ab`）。下面的路径都相对这个目录，2026-12-06 从 `raw.githubusercontent.com` 按这个提交号取原文读的。

### E1 · 晨报：回复是摘要，整页在看板或文件里
`skills/morning-plant-pulse/SKILL.md`「Output」：回复约 150 词的摘要；发布没拿到地址时，把整页存成 `pulse-output/operations-<site>-<YYYY-MM-DD>.html` 并在回复里写出路径；写不了文件也发布不了时，才把整页印在回复里。「Degradation」：没有 `Artifact` 工具时照这条退路走，不说「已更新」。`shared/replies.md`「Reports are the exception」：摘要 200 词封顶，不放表格，顺序是安全、厂和生产日和数据是否齐、头条、最多三条例外、等着拍板的事、整页在哪。这条退路只要能写文件，不依赖 `Artifact` 工具。

### E2 · 页面的面板和顺序
`skills/morning-plant-pulse/reference/operations-dashboard.md`：页头两个时刻（发布或生成、数据截至）加生产日和起点；「Today」面板依次是安全标记的诊断、「安全状态不明」而被挡下的记录、数据新鲜度（没有安全块时排最前）、今天的事项、产量对计划、OEE、停机两种排名、折成钱的损失、例外、编号的数据问题、「查过，没问题」；「Trend」面板从存下来的日记录画 14 天和 30 天的线。页面是静态的，数字在运行时由代码算好写进 HTML。没有历史时趋势面板写一句话，不放空图；读不到存档时，趋势可以用这次取到的数据临时搭，并标明不是存档的历史。

### E3 · 统一样式
`shared/artifact-style.md`：颜色和字号全写成 CSS 变量，浅色、深色两套；卡片式面板、状态小标签、细线表格、数字和编号等宽；数据新鲜度那一块是唯一不能省的组件；不要大横幅和装饰。字体 IBM Plex 用一行 `<link>` 从 `fonts.googleapis.com` 加载，仓库里没有字体文件。除它以外，只有短页面的渲染脚本 `render_short.py` 里也写了这个地址。

### E4 · 记录存下来，只给摘要；文档照样整份印
`shared/replies.md`「Documents are printed in full; records are summarised」：交给别的技能或存储的记录「never pasted into the reply as a raw YAML or JSON block」，做法是存成文件并在回复里点名、给一张不超过十来行的字段表；存不了时整份印成表格、不用代码块，标明没存；用户要看原始记录时再印。同一节规定诊断、报价这类给人读的文档要整份印在回复里。`skills/breakdown-diagnosis/SKILL.md`「Output」照这两条写。

### E5 · 保养工单的页面
`skills/breakdown-diagnosis/SKILL.md`「Output」最后一项是「The Operations command-center page, maintenance section」：诊断和它的现状，做成一页交给用户自己放，不写进任何系统。`shared/command-center.md`：运营看板只由晨报那条链发布，保养工单这条链只在对话里给出页面；页面没发布就不能说「已更新」。

### E6 · 许可证和出处
上游目录自带 `LICENSE`（Apache-2.0 全文），没有 `NOTICE` 文件；E1 到 E5 读的六个文件开头都是标题行，没有版权文件头。README 写明是参考实现、不维护、不收贡献。改编时要做的和晨报那份一样：包里留许可证全文（已有），改过的文件各加一行出处并写明改过，登记进仓库根 `NOTICE`。字体是另外的许可证（SIL OFL），这份不用它。

### E7 · 本仓库计算脚本现在给什么
2026-12-06 在本仓库跑 `pulse_compute.py`（`demo-data/factory/`，`--day 2026-11-30 --run-time 2026-12-01T08:00:00+08:00`）：`figures.csv` 402 行，其中 42 行是 `not computable`；OEE 四项都是 `null`；报废折成 191.51 CNY，停机金额是 `null`，原因是没有每小时停机成本；`day_records.json` 有 35 天，`week_over_week` 是按这次取到的数据算的；数据问题编号 3 条；`downtime.window` 是 46 次、其中 14 次没写原因。`freshness` 的缺口说明、`data_problems` 的 `what` 和 `fix`、`checked_nothing_wrong` 的 `line`、`today.unpriced` 这几处是英文整句；OEE 没有给出算不出的原因（`oee_by_asset`、`oee_excluded` 都是空的）；`figures.csv` 里没有拖期天数、逐条停机的分钟和合计完成率。
