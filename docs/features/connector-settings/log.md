# connector-settings · log

## 实施 · 2026-12-05
步骤 1 到 4 一次做完。先写 `tests/server/connector-settings.test.ts`，12 条里 8 条红，再改 `packages/server/src/systems.ts`、`cli/serve.ts`、`cli/worker.ts`。沙箱外 `pnpm test` 63 个文件 898 条通过；`tests/server/systems-config.test.ts` 没改。

## 评审 · 2026-12-05 · 审过 ee42be2
评审人：新上下文的 Opus 子 agent，只读。评审时改动还在工作区，处置完以后提交成 ee42be2；评审看的是处置前的同一批改动。
结论：没有 blocker；2 条 major 都是测试缺口，8 条建议。

| 编号 | 级别 | 问题 | 证据 | 处置 |
|---|---|---|---|---|
| 1 | major | 报错不带 `settings` 里的值，测试只守了三处；`settings` 不是对象、不收设置的连接器这两处泄值测不出 | 评审的突变（两处报错各带出值）测试全过 | 已修：验收 7 多两例，spec 验收 7 跟着改并记修订记录 |
| 2 | major | 验收 6 没断言 `unknown_key` 的位置到了 `settings` | 位置少一段的突变测试全过 | 已修：断言 `systems.0.settings: unknown_key tabels` |
| 3 | 建议 | `unexpected_settings` 之后不调 `create` 没有测试守 | 去掉 `return` 的突变存活 | 已修：验收 4 加一个会数 `create` 次数的种类 |
| 4 | 建议 | `missing_env` 排在加载成功之后、`demo_conflict` 之前，顺序没有测试守 | 两个调顺序的突变存活 | 已修：加一条规矩用例 |
| 5 | 建议 | 连接器的 `checkSettings`、`create`、`tools()` 自己抛错时原文会穿出去，检查命令会打出来 | 评审的探针：`create` 里 `BigInt(settings.id)` 的报错带出了值 | 不加新机制。spec「接口」第 3 节写明加载函数不接，收设置的连接器要保证不抛错；feishu-connector「接口」第 2 节已写明。两份都记了修订记录 |
| 6 | 建议 | `runWorker` 的系统工厂参数多了必填的 `env`，改了已合入的接口 | `cli/worker.ts` 的签名 | 已修：签名改回，默认工厂里传 `env` |
| 7 | 建议 | 验收 1 演示那一半只比了角色名 | 测试原文 | 已修：改成深度相等 |
| 8 | 建议 | 验收 10 的模块替换里 `builtinConnectorTypes` 那一项不起作用 | 真实函数用的是模块内部的绑定 | 已修：删掉 |
| 9 | 建议 | `ConnectorType` 的文档注释落到了 `SettingsProblem` 头上 | `systems.ts` 顶部 | 已修 |
| 10 | 建议 | `reason` 收窄成两个词没有测试守 | 原样输出的突变存活 | 已修：加一条规矩用例，spec 写明乱写时按 `invalid_shape` 报 |

突变（都改 `packages/server/src/`，跑 `tests/server/connector-settings.test.ts`，跑完还原）：

| 编号 | 改坏什么 | 结果 |
|---|---|---|
| M1 | `settings` 不是对象不报 | 杀死（验收 5） |
| M2 | 不收设置的写了 `settings` 不报 | 杀死（验收 4、9） |
| M3 | `checkSettings` 有问题仍然 `create` | 杀死（验收 5） |
| M4 | 设置问题不带自己的 `path` | 杀死（验收 6） |
| M5 | `create` 收不到 `settings` | 杀死（验收 2） |
| M6 | 空字符串算已设 | 杀死（验收 8） |
| M7 | 缺几个只报第一个 | 杀死（验收 8） |
| M8 | 服务不传 `env` | 杀死（验收 10） |
| M9 | 后台进程不传 `env` | 杀死（验收 10） |
| M10 | `create` 收不到 `env` | 杀死（验收 2） |
| M11 | 不给 `env` 也查 `requiredEnv` | 杀死（验收 8） |
| M12 | `unknown_key` 不带键名 | 杀死（验收 6） |
| R1 | `unexpected_settings` 后仍 `create` | 修前存活，补测试后杀死 |
| R2 | `unexpected_settings` 带出值 | 修前存活，补测试后杀死 |
| R3 | `unknown_key` 位置少 `settings` | 修前存活，补测试后杀死 |
| R4 | `demo_conflict` 挪到 `missing_env` 前 | 修前存活，补测试后杀死 |
| R6 | 形状报错带出值 | 修前存活，补测试后杀死 |
| R8 | 原因词原样输出 | 修前存活，补测试后杀死 |

没查的：`pnpm test:pg` 没跑（这次没碰数据库）；没起真的命令行进程看缺环境变量时日志是否只有一条 `startup_failed`，靠的是 `serve.ts` 原有的处理和验收 10。
