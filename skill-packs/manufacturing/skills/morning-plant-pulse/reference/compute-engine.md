<!-- 改编自 anthropics/claude-plugins-official · plugins/claude-for-manufacturing/skills/morning-plant-pulse/reference/compute-engine.md · 提交 0222014 · Apache-2.0 · 本仓库改过 -->

# 计算脚本写了什么、怎么读

用户追问某一节、要读计算结果时读。脚本是本技能目录下的 `scripts/pulse_compute.py`，只用 Python 标准库，每次晨报跑一次。它读取数目录（每张表一个 CSV，文件名就是表名），算出页面上要印的每一个数。页面由 `scripts/render_page.py` 照它的输出写，那个脚本只挑选和排版，不做算术。

```
python3 -I <本技能目录>/scripts/pulse_compute.py --exports mortise-export --out brief-output \
  [--day 2026-11-30] [--run-time 2026-12-01T08:00:00+08:00]
```

- `--day` 是要出晨报的生产日。不给时取计划、产量、停机三张表都覆盖到的最近一天，并在 `freshness.day_source` 里写明怎么选的。
- `--run-time` 是「现在」，拖期按它算。不给时取运行时刻；要复现同一份结果时给定它。
- 取数目录里有 `fetch_report.json` 时，脚本读它：不是 `ok` 的表、被抹掉的列列进 `context.unavailable`，依赖它们的数一律是 `null`。没有这个文件时，当作每张表都取到、没有被抹掉的列。
- 工厂时区、生产日起点、班次和币种取自 `site_profile`。
- 退出码：0 正常；2 自检没过（小计对不上合计等），这时不留下任何输出文件，列出没过的检查；64 命令行写错。

## `figures.csv`：数字块

一个数一行：`id, figure, value, unit, period, source, filter`。算不出的数写 `not computable`，绝不写 0。页面上的每个数都抄这个文件，所在的元素带 `data-fig="<id>"`；页面上有、这里没有的数就是错，渲染脚本的自检会拦。

给页面补的几行：`exc.late.<工单号>.days_late`（拖了几天）、`stop.<生产日>.<第几条>.minutes`（生产日每条停机的分钟，顺序同 `today.stops`）、`down.<第几条>.minutes`（还停着的停机，顺序同 `exceptions.items` 里停着的机台；没结束之前是 `not computable`）、`decide.count`（要拍板的事几条：待确认的归一、单位冲突、重复的产量行）。`problem.<n>.what` 的值是一句话，页面原样显示。

## `pulse_model.json`：页面从这里搭

写给人看的句子是中文：`freshness` 的缺口说明、`data_problems` 各条的 `what` 和 `fix`、`checked_nothing_wrong` 的 `line`、`today.unpriced`、`context.day_boundary`、`context.unavailable` 各项的 `not_computable`、`data_problems.class7`。`status`、`name`、`day_source` 这类状态词还是英文，渲染脚本用一张对照表换成中文。

| 键               | 放什么                                                                                                                                                      | 页面怎么用                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `context`        | 工厂、时区（是否推定）、生产日起点和跨零点规则、班次、币种、运行时刻、`fetch_report`、`unavailable`（看不到的表和列，以及因此算不出的数）、用了和没用的文件 | 看不到的表和列排在「数据来源和缺口」面板最前，下面列出因此算不出的数                                                       |
| `freshness`      | 生产日和怎么选的、最新一天和它有多旧、`data_as_of`、`data_complete`、`gaps`、`incomplete_days`、各表的覆盖范围、时间在未来的记录                            | 「数据来源和缺口」面板：各表覆盖到哪天、生产日缺什么；少了一个班的那天也是缺口                                             |
| `normalizations` | 每个靠归一对上的写法：原文、归一后、规则、类别、行数、`status`                                                                                              | 没被认可的都是「待确认」，靠它对上的行是暂定的                                                                             |
| `today`          | 生产日：各料号的计划、良品、差额、状态、两种写法、不计的行；按机台的 OEE 和算不出的原因；报废和折算金额                                                     | 料号的 `status` 就是页面上的状态：可比、单位冲突（不算差额）、不计、没有产量记录。OEE 的分项是 `null` 就写「算不出」和原因 |
| `periods`        | `day`、`week`（周一到当天）、`month`（1 日到当天）的汇总                                                                                                    | 数据不全的那天、有重复行的料号不进汇总                                                                                     |
| `downtime`       | `day`、`week`、`month`、`window` 的排名：按机台、按原因，各有次数、分钟、还停着的、名次（按分钟、按次数）；没归因的次数和分钟                               | 两种排名都要。按原因的排名里没有「其他」和空白：先单列「N 次里 M 次没写原因」。还停着的那条算一次、没有分钟                |
| `data_problems`  | `numbered`（编号的数据问题，各带 `n` 和 `source_refs`）、`count`、`waiting_on_decision`（单位冲突、待确认的归一）、`class7`、`checked_nothing_wrong`        | 编号的表就是 `numbered`，条数就是 `count`。「查过，没问题」单独一块，不编号、不计数                                        |
| `exceptions`     | `items`（拖期、停着的机台等）、`late_jobs`、`late_undeterminable`、各机台的 `maintenance_history`                                                           | 「拖期」面板照 `late_jobs`；`maintenance_history` 页面不用，维修工单看不到时它是 `null`                                    |
| `week_over_week` | 本周和上周，标明靠哪几天                                                                                                                                    | 页面不用：本页不含趋势                                                                                                     |
| `checks`         | 自检跑了几条、没过几条                                                                                                                                      |                                                                                                                            |

每条发现都带 `source_refs`：它依据的那些数据行的 `source_ref`。页面的「数据问题」面板每条列出两到三行「涉及的记录」。

金额相关的键名沿用上游（`scrap_priced_usd`、`loss_usd` 等），值的币种是 `context.currency`（演示数据是人民币），页面上照 `context.currency` 写币种，不写美元。

## `day_records.json`

数据覆盖到的每个生产日一条，键是 `<厂>_<YYYY-MM-DD>`。`data_complete` 为假的那天，`gaps` 写明缺了什么（比如少了夜班），那天的产量是 `null`，不当成产量低。本技能不存这些记录；页面的「数据来源和缺口」面板给生产日那条一行：键和数据齐不齐。回复里不放。
