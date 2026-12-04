# connector-settings · log

## 实施 · 2026-12-05
步骤 1 到 4 一次做完。先写 `tests/server/connector-settings.test.ts`，12 条里 8 条红，再改 `packages/server/src/systems.ts`、`cli/serve.ts`、`cli/worker.ts`。沙箱外 `pnpm test` 63 个文件 898 条通过；`tests/server/systems-config.test.ts` 没改。

## 第 1 轮评审记录（旧格式）· 2026-12-05
更正：这一节原来的标题写成「评审 · 审过 ee42be2」，不准确。第 1 轮看的是提交前的工作区，处置完才提交成 ee42be2；按项目格式写的三轮记录在本文件末尾。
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

## 评审 · 2026-12-05 · 审过 57a89ba
结论：通过    评审：standard，共三轮，都是新上下文的 Opus 子 agent，只读，突变在临时副本里跑。第 1 轮看提交前的工作区（没有 blocker，2 条 major、8 条建议，原始表格在上面「第 1 轮评审记录」）；第 2 轮另派一个没看过作者对话的子 agent，增量复审 ee42be2，10 条处置都属实，另报 3 条建议，其中一条指出「加载函数不接连接器抛的错」等于给规矩开了例外，owner 点名选「加载函数接住连接器的错」；第 3 轮（最后一轮，同一个评审人）增量看 ee42be2..57a89ba，实现和 spec 新写的几句、新规矩、验收 11 对得上，只有 `loadSystemsConfig` 一处会碰到 `settings` 里的值，没有别的口子，接住之后没有吞掉该报的问题，spec 的修订没有超出 owner 点名的范围。`tests/server/connector-settings.test.ts`、`systems-config.test.ts`、`worker.test.ts` 49 条全过，`typecheck`、`lint`、`format:check` 通过；`tests/server/systems-config.test.ts` 相对 main 没改。作者在沙箱外跑全量 `pnpm test`：63 个文件 901 条通过。`pnpm test:pg` 没跑（没碰数据库）。未开自动合并：还没有 PR
突变：三轮共 39 个，最后都被杀死。作者 13 个（表在上面），全杀。第 1 轮评审出 8 个，修前存活 6 个，补测试后在 ee42be2 上复跑全杀。第 2 轮复跑那 6 个加「加载之前就查环境变量」共 7 个，另新出 5 个，12 个全杀。第 3 轮新出 8 个，存活 1 个（X7：只把 `checkSettings` 的调用放进 try，处理返回值的部分挪到外面），定建议；b67f17b 补了用例，单点核对时复跑已杀死
发现：
- [major] 报错不带 `settings` 里的值，测试只守了验收 7 列的三处，`settings` 不是对象、不收设置的连接器两处泄值测不出 · 证据：第 1 轮存活突变（两处报错各带出值），三份测试全过 · 已修 ee42be2，第 2 轮已复审：验收 7 多两例，各杀一个突变
- [major] 验收 6 没断言 `unknown_key` 的位置到了 `settings` · 证据：位置少一段的突变下报错变成 `systems.0: unknown_key tabels`，测试全过 · 已修 ee42be2，第 2 轮已复审
- [建议] `unexpected_settings` 之后不调 `create` 没有测试守 · 证据：去掉 `return` 的突变存活 · 已修 ee42be2，第 2 轮已复审
- [建议] `missing_env` 排在加载成功之后、`demo_conflict` 之前，顺序没有测试守 · 证据：两个调顺序的突变存活 · 已修 ee42be2，第 2 轮已复审
- [建议] 连接器的 `checkSettings`、`create`、`tools()` 自己抛错时原文会穿出去，检查命令会打出来；ee42be2 只在 spec 里写「连接器保证不抛错」，等于给「报错不带值」的规矩开了例外 · 证据：探针里 `create` 写 `BigInt(settings.id)`，报错带出了值 · 已修 57a89ba，第 3 轮已复审：owner 点名「加载函数接住连接器的错」，抛错时报 `connector_failed`，错误原文丢弃；验收 11 三例杀死 7 个突变
- [建议] `runWorker` 的系统工厂参数多了必填的 `env`，改了已合入的接口 · 证据：`cli/worker.ts` 的签名 · 已修 ee42be2，第 2 轮已复审：签名和 main 相同，默认工厂里传 `env`
- [建议] 验收 1 演示那一半只比了角色名 · 证据：测试原文 · 已修 ee42be2，第 2 轮已复审
- [建议] 验收 10 的模块替换里 `builtinConnectorTypes` 那一项不起作用 · 证据：真实函数用的是模块内部的绑定 · 已修 ee42be2，第 2 轮已复审
- [建议] `ConnectorType` 的文档注释落到了 `SettingsProblem` 头上 · 证据：`systems.ts` 顶部 · 已修 ee42be2，第 2 轮已复审
- [建议] `reason` 收窄成两个词没有测试守 · 证据：原样输出的突变存活 · 已修 ee42be2，第 2 轮已复审
- [建议] `SettingsProblem.path` 里的字符串原样进报错 · 证据：探针让 `checkSettings` 返回 `path: [某个值]`，报错里出现了它；只有自造种类清单会出现 · 已修 57a89ba，第 3 轮已复审：接口第 3 节写明 `path` 只放键名和数组下标，靠各连接器自己守
- [建议] feishu-connector 没有守「设置畸形时不抛错」的验收 · 证据：它的验收 2 只试了几处定点改动 · 不修：加载函数现在接住连接器抛的错，带不出值，最坏只是报得不具体；第 3 轮评审同意
- [建议] ee42be2 在 feishu spec 里压缩了约 10 处措辞，修订记录没记 · 证据：`git diff 0b20c79 ee42be2 -- docs/features/feishu-connector/spec.md` · 已修 57a89ba，第 3 轮已复审：修订记录补了一句
- [建议] `checkSettings` 返回的东西不成样子时也被接住，这一点没有测试守，spec 也只写了「抛错时」 · 证据：第 3 轮存活突变 X7 · 已修 b67f17b：加一条用例，接口第 3 节写明这种情形也算
- [建议] 修订记录第 1 行在 57a89ba 里被改写了，和 ee42be2 当时的原文不一样 · 证据：`git show ee42be2:docs/features/connector-settings/spec.md` 里没有「只放键名」 · 已修 b67f17b：第 1 行还原，那句挪到第 2 行
单点核对：b67f17b · 看了 `git diff 57a89ba b67f17b`（只改 spec 和测试，没碰生产代码）：修订记录第 1 行和 ee42be2 逐字节相同；新用例通过，20 条全过，X7 被它杀死；接口第 3 节新加的括号把已有的行为写明，没有放宽 · 通过

## 验收 · 2026-12-05
走查：agent 在 owner 本机、提交 0b894e7 上当面跑命令，命令和原始输出留在 `.sdd/local/walkthrough/connector-settings/recording-2026-12-05.txt`（不进仓库）。走了三个场景：
- 场景 1（验收 1、4、9）：旧写法的文件 `systems-check` 说 ok；给演示连接器的条目加 `settings`，报 `systems.0.settings: unexpected_settings`、退出码 1，不带写的值。
- 场景 2（验收 2、3、6）：用临时造的种类 `sheets`，设置里写两张表就有两个工具；设置减成一张表而权限里还写着另一张的工具，报 `unknown_tool`；键拼成 `tabels`，两个问题一次报全。
- 场景 3（验收 8）：`sheets` 声明要 `SHEETS_SECRET`，没设或是空字符串都报 `missing_env SHEETS_SECRET`，设了就接上；离线检查不查环境变量。
场景 2、3 调的是加载函数，没有真起服务；真起服务和后台进程的路径由验收 10 的自动测试守着，走查时已向 owner 说明。
第一遍只贴了命令和输出，owner 说「没看懂」；用平常话把三个场景各在证明什么重讲了一遍，没有重跑。
owner 原话：「1 对，2 对，3 对」。没有记下不对之处。

CI：草稿 PR yiongq/mortise#6（提交 c0507d4）四项检查全过，`pg` 在内。
owner 原话：「connector-settings 改 implemented」。Status 改成 implemented。
