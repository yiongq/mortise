# 探针 P1：上游计算脚本原样跑演示数据

日期：2026-12-06。上游：`anthropics/claude-plugins-official` 提交 `0222014`（2026-12-04），`plugins/claude-for-manufacturing/skills/morning-plant-pulse/scripts/pulse_compute.py`，没改一个字。数据：本仓库 `demo-data/factory/`（种子 20261204）。

怎么跑（上游仓库稀疏检出到临时目录 `$UP`，输出到临时目录 `$OUT`）：

```bash
python3 -I $UP/plugins/claude-for-manufacturing/skills/morning-plant-pulse/scripts/pulse_compute.py \
  --exports demo-data/factory --out $OUT --tz Asia/Shanghai \
  --manifest docs/features/morning-brief/research/engine-probe-manifest.json
```

不带 `--manifest` 时，`production_output.csv`、`production_work_orders.csv` 表头认不出（列名 `production_wo` 不在别名里），引擎报「MES 产量没到」。带上这份列映射以后：

| 埋点 | 认出来没有 | 引擎的输出 |
|---|---|---|
| ANS-02 最后一天停机还没结束 | 认出 | `downtime.window.ongoing` = 1 |
| ANS-06 有一天少夜班产量 | 没认出 | 35 天都 `data_complete: true` |
| ANS-07 料号写法漂移 | 认出 | `data_problems.numbered` 第 2 类 `sop8a01`，标「proposed, awaiting approval」 |
| ANS-08 产量重复行 | 认出 | 第 8 类，PWO-2611-005 在 2026-11-03 白班两行 |
| ANS-09 停机原因多是「其他」或没填 | 部分 | 只数空白（7/46），`QT`（其他）当成正常代码 |
| ANS-10 计划和产量单位对不上 | 没认出 | `unit_conflicts` 为空（计划里有 35 行单位是「万颗」） |
| ANS-11 生产工单拖期 | 认出，但带误报 | 报了 11 条拖期，ANS-11 的 PWO-2611-011 在内，另 10 条是误报：状态「已关闭」「已完工」不认，当成没完工 |

结论：原样跑，干净认出的只有 3/7（ANS-02、07、08）；ANS-11 认出但混着 10 条误报。改编要处理的是中文取值（工单状态、维修类型、原因代码「其他」、班次标签）、单位「万颗」和「颗」、按班次判断一天的数据齐不齐、`production_wo` 列名。OEE 三项都是 `None`：演示数据没有标准节拍和计划工时，算不出来。
