# systems-config

Status: draft
Tier: heavy — 碰权限：每个系统的权限配置从代码搬到部署的人写的文件里，写错了放出去的权限就和预期不一样；同时新增一个配置文件格式和一个环境变量
Phase: 1
Changes: 00 §11. 环境变量和后台进程的配置（增补）；00 §14. 命令行（增补）；00 §15. 连接器包（增补）

## 给你看的一页
做什么：现在服务接哪些系统、每个系统的权限怎么配，是写死在 `packages/server/src/systems.ts` 里的，只有一个演示系统，想接新系统或改一个角色的权限都得改代码。这次改成从一个配置文件读：文件里列出要接的系统，每个系统写它用哪种连接器、连接器的选项、各角色的权限。服务和后台进程读同一个文件。接飞书时就只需要加一种连接器、在文件里加一条。
你会看到：
- 写一个文件、设好环境变量 `SYSTEMS_CONFIG_FILE`，重启后服务里就有文件里列的系统；改文件里某个角色的权限，重启后生效。
- 文件写错了（键拼错、连接器名不认识、权限里写了这个连接器没有的工具名）服务起不来。
- 多了一条离线检查命令 `systems-check <文件>`，不用起服务、不用数据库，直接告诉你文件第几条、哪个位置、什么问题。
- 不设这个环境变量时，一切和现在一样。
不做：
- 不做飞书连接器，这次文件里能写的连接器只有现有的演示连接器 `demo`。
- 不从文件加载代码：连接器种类只能是编进程序里的那几种。
- 不做不重启就生效；不做同一种连接器接两份（比如两个飞书多维表格）。
- 不规定连接器的密钥放哪，这由各连接器自己的 spec 定；这个文件里不放密钥。
- 不动演示开关 `SERVER_DEMO_ENABLED`，不动权限怎么判。
代价和已知限制：
- 权限从代码搬到文件后，代码评审看不到权限改动了，谁能改这个文件谁就能改权限。有权改文件的人故意把权限写宽，不防。
- 键名和工具名都对、意思写错的查不出来：角色名写错只会少给；该审批的工具忘了写进 `approval` 会少一道审批。
- 文件里同一个对象里同一个键写了两遍，后一个悄悄盖掉前一个，查不出来。现有的两个配置文件也是这样。
- 服务和后台进程要指向同一个文件。指向了不同的文件、后台进程少了某个系统时，那个系统的待投递消息一直留在队列里不发，没有报错。
- 服务日志里仍然只有一句 `startup_failed`，看不出错在哪；要看细节得跑检查命令。
- 报错里不带文件里写的值，所以连接器名拼错时只告诉你是第几条，不会把你写的名字印出来。
要你定的：4 张卡，都标了推荐，其中 2 张选错难退（D1 文件放哪、D3 演示开关和已冻结的 00 怎么连）。agent 另外自定了 7 项，见决策卡文件的「agent 自定」，你可以推翻。
怎么算做完：
1. 不设环境变量时和现在完全一样（验收 1）
2. 文件里列的系统被接上，权限照文件里写的来（验收 2、3）
3. 连接器名不认识、同一种写了两条、条目或权限里有不认识的键、选项不对，加载都报错，报错里读得出位置（验收 4、5、6、7、9）
4. 权限里写了连接器没有的工具名，加载报错（验收 8）
5. 多处写错一次全报；报错里不带文件里的值（验收 10、11）
6. 演示开关开着、文件里又写了 `demo`，启动失败（验收 12）
7. 文件太大、条目太多、不是合法 JSON，都拒绝（验收 13）
8. 文件有错时服务和后台进程都不启动，也不去连数据库（验收 14、15）
9. 检查命令对的退出 0、错的退出 1 并打印位置和原因（验收 16）

## 外部依据
- 校验库 zod 4.6.7 的严格对象遇到不认识的键会拒绝，报错带位置和键名、不带值。E1
- `JSON.parse` 遇到同一个对象里重复的键，取后一个，不报错。E2

## 接口

### 1. 环境变量
`SYSTEMS_CONFIG_FILE`：系统配置文件的路径，服务（`serve`）和后台进程（`worker run`）都读，可以不设。相对路径的解析方式和 `SERVER_CONFIG_FILE` 相同（相对 `INIT_CWD`，没有就相对当前目录）。设成空字符串算配置错误，不算没设。`worker health` 不读它。

实现位置：`packages/server/src/runtime-config.ts` → `parseServeRuntimeConfig`

### 2. 文件格式
严格的 JSON，UTF-8，不超过 1,048,576 字节。

```text
SystemsFile  = { systems: SystemEntry[] }                  顶层只有 systems 一个键；0 到 32 条
SystemEntry  = { connector, options?, rbac }               只有这三个键
connector    = 连接器种类的名字，非空字符串
options      = 对象，交给这种连接器自己校验；不写等于 {}
rbac         = 权限配置，形状见 fix-rbac-rows「接口」里的「权限配置的完整形状」，由 loadRbacConfig 校验
```

一份合法的最小文件，下文叫「最小文件」：

```json
{ "systems": [{ "connector": "demo", "rbac": { "roles": { "r": { "tools": ["demo_read"] } } } }] }
```

系统名不在文件里写，取连接器自己的系统名（`Connector.system`）。

### 3. 加载函数

```ts
// packages/server/src/systems.ts
export interface ConnectorType {
  name: string;
  create(options: Record<string, unknown>): Connector; // 选项不对就抛错
}
export const builtinConnectorTypes: readonly ConnectorType[]; // 这次只有 demo
export function loadSystemsConfig(
  raw: Uint8Array | string,
  types?: readonly ConnectorType[], // 不给就用 builtinConnectorTypes
): SystemBinding[];
export function createRuntimeSystems(options: {
  demoEnabled: boolean;
  systemsConfig?: Uint8Array | string; // 文件内容；不给就是没设环境变量
}): SystemBinding[];
```

实现位置：`packages/server/src/systems.ts` → `loadSystemsConfig`、`createRuntimeSystems`、`builtinConnectorTypes`

`loadSystemsConfig` 返回的数组和 `systems` 的顺序一致，每项的 `connector` 是 `create(options)` 的返回值，`rbac` 是 `loadRbacConfig(条目的 rbac)` 的返回值。内置的 `demo` 种类不接受任何选项，`options` 只能不写或写 `{}`。

`createRuntimeSystems` 返回：演示开关开着时的那一个演示系统（和现在相同）在前，后面接 `loadSystemsConfig(systemsConfig)` 的结果。

演示开关那份写死的权限配置不变，抄在这里供写测试用：

```ts
{ roles: {
  requester: { tools: ["demo_read", "demo_write"], rows: [{ field: "owner", equals: "$self.userId" }], mask: ["secret"], approval: ["demo_write"] },
  reviewer: { tools: [], approver: true },
  readOnly: { tools: ["demo_read"], rows: [{ field: "owner", equals: "$self.userId" }], mask: ["secret"] },
} }
```

### 4. 检查的先后和报错
`loadSystemsConfig` 按下面的顺序检查，前一步有错就抛错，不做后面的：

1. 大小：超过 1,048,576 字节，原因 `too_large`。这一步在解析 JSON 之前。
2. 解析：不是合法的 UTF-8 或 JSON，或顶层不是对象，原因 `invalid_json`。
3. 条数：`systems` 是数组且超过 32 条，原因 `too_many_systems`。这一步在逐条检查之前。
4. 形状：顶层和每个条目上不认识的键、缺键、类型不对；每条 `rbac` 交给 `loadRbacConfig`。这一步里所有条目的所有问题一次报全。
5. 含义，对每个条目：
   - `connector` 不在种类清单里，原因 `unknown_connector`；
   - 和前面某条是同一种连接器，原因 `duplicate_connector`，位置是后出现的那条；
   - `create(options)` 抛错，原因 `invalid_options`；
   - 某个角色的 `tools`（写成数组时）里、`approval` 的字符串条目里、或 `approval` 的 `{ tool, when }` 条目的 `tool` 里，有这个连接器的 `tools()` 没有的名字，原因 `unknown_tool`。`tools` 写成 `"*"` 时不查。
   这一步里所有条目的所有问题一次报全。前三种问题出在哪条，那条就不再查 `unknown_tool`。

`createRuntimeSystems` 在演示开关开着、文件里又有一条 `connector` 是 `demo` 时抛错，原因 `demo_conflict`。

抛出的是 `Error`，`message` 里有：

- 位置：从顶层到出错处一路的键名和数组下标（下标从 0 数），比如第 1 条的权限里角色 `clerk` 第 2 条行规则：`systems`、`0`、`rbac`、`roles`、`clerk`、`rows`、`1`。`too_large`、`invalid_json`、`too_many_systems`、`demo_conflict` 没有位置；
- 原因：第 4 步的问题带不认识的键名（如果有）；其余带上面写的那个原因词。

`message` 里没有文件里写的任何字符串值和数字值：连接器名、工具名、选项的值、权限规则的值都不出现；`create` 抛出的错误的文字也不带进来。对象的键名（包括角色名）可以出现。验收里说 `message` 里「有」或「没有」某个词，都按子串判断；位置各部分的格式、顺序、分隔符不规定。

### 5. 检查命令

```text
systems-check <文件>     离线检查一份系统配置文件；不读环境变量，不连数据库
```

合法：标准输出打印一行 `ok`，退出 0。不合法或文件读不了：标准错误打印 `loadSystemsConfig` 的 `message`（读不了时打印 `unreadable`），退出 1。不给参数或多给参数：退出 1。它只检查文件本身，不知道演示开关开没开，所以查不出 `demo_conflict`。

```ts
// packages/server/src/cli/systems-check.ts
export function runSystemsCheck(
  args: string[], // 命令名之后的参数
  io: { out(text: string): void; err(text: string): void }, // 命令行入口传 process.stdout / stderr 的写函数
): Promise<0 | 1>; // 退出码
```

实现位置：`packages/server/src/cli/systems-check.ts` → `runSystemsCheck`

相对路径相对 `INIT_CWD`（没有就相对当前目录）解析，和现有命令一样。

### 6. 启动时
服务和后台进程在启动时读一次文件，之后不再读。读文件、`createRuntimeSystems` 抛错时不启动，日志照旧只写一条 `startup_failed`，不带细节；这发生在建数据库连接池之前。

### 迁移和回退
只加不改：不设 `SYSTEMS_CONFIG_FILE` 的部署不受影响。没有存盘数据，没有迁移。回退就是去掉环境变量、换回旧版本；文件留着不碍事。回不去的点：没有。上线不算这份 spec 的完成条件。

## 对 00 的增补
00「11. 环境变量和后台进程的配置」：服务和后台进程各多读一个可选的 `SYSTEMS_CONFIG_FILE`，含义见本文「接口」第 1、2 节。

00「14. 命令行」：多一条 `systems-check <文件>`，见本文「接口」第 5 节。

00「15. 连接器包」：演示连接器除了在 `SERVER_DEMO_ENABLED=true` 时注册，也可以在系统配置文件里写一条 `connector` 为 `demo` 的条目来注册，这时它的权限配置来自文件；两边同时开，启动失败。

## 一直要成立的规矩
- 不给 `systemsConfig` 时，`createRuntimeSystems` 的返回值和这份 spec 之前相同；现有测试不改就通过。
- `loadSystemsConfig` 抛出的 `message` 里，没有输入文件中任何字符串值或数字值。
- 文件里的每个系统，权限配置里是对象的每一层（顶层、角色、`rows` 的条目、`{ tool, when }` 的审批条目、审批条件）上多一个不认识的键，`loadSystemsConfig` 都抛错。
- 连接器只能来自传给 `loadSystemsConfig` 的种类清单；文件里的内容不会被当成模块路径或代码去加载。
- `packages/server/src/safe-log.ts` 的 `SafeEventCategory` 不增加成员，`logEvent` 输出的字段不变。
- `packages/core`、`packages/connectors` 的公开导出不变；connectors 仍然只依赖 core。

## 防谁和怎么定级
- 保护什么：每个系统的权限（哪个角色能调哪些工具、能碰哪些行、哪些写操作要审批），怕被写错；服务日志，怕带出配置里的值。
- 边界：系统配置文件到 `loadSystemsConfig`。文件由部署的人写，是可信的人写的、可能写错的内容。检查全在 `loadSystemsConfig` 和 `createRuntimeSystems`。
- 防谁：防写文件的人手误或记错写法，不是防恶意输入。依据：能写这个文件的人已经能改环境变量和密钥文件。
- 不防什么：有权改文件的人故意写宽权限，由部署方管文件的写权限兜底；键名和工具名都对、意思写错；同一个对象里重复的键；服务和后台进程指向不同的文件；不经过 `loadSystemsConfig`、在代码里手拼的绑定。
- 资源预算：文件不超过 1,048,576 字节，在解析之前判；`systems` 不超过 32 条，在逐条检查之前判；超了都是拒收。加载只在启动时跑一次，不在请求路径上。
- 定级表：
  - blocker：有 `unknown_tool`、不认识的键或不认识的连接器的文件加载成功；不给文件时行为变了；文件里的内容被当成代码加载；报错或日志带出了文件里的值；演示开关和文件同时开了 `demo` 还能启动。
  - major：报错里读不出位置或原因；同一步里多处写错只报出一部分；文件有错时先连了数据库；检查命令的退出码不对；超限的文件没在解析或逐条检查之前被拒。
  - 建议：报错文字的措辞和格式；只有手拼对象才出现的情形；检查命令的输出排版。

## 验收标准
下面说的「种类 T(名字, 工具名…)」是测试里造的连接器种类：`name` 是那个名字，`create` 不看选项、返回一个 `system` 等于名字、`tools()` 返回这些工具名（都是读工具）的连接器。没写种类清单的验收用内置清单。

1. `createRuntimeSystems({ demoEnabled: false })` 返回空数组；`createRuntimeSystems({ demoEnabled: true })` 返回一项，`connector.system` 是 `demo`，`rbac` 和 `loadRbacConfig(「接口」第 3 节抄的那份写死的权限配置)` 深度相等。
2. `createRuntimeSystems({ demoEnabled: false, systemsConfig: 最小文件 })` 返回一项，`connector.system` 是 `demo`，`rbac` 和 `loadRbacConfig({ roles: { r: { tools: ["demo_read"] } } })` 深度相等。
3. 种类清单是 T(alpha, a_read)、T(bravo, b_read)，文件里先写 `bravo` 再写 `alpha`，各带一份合法权限，`loadSystemsConfig` 返回两项，`connector.system` 依次是 `bravo`、`alpha`。
4. 最小文件里把 `connector` 改成 `nosuch`，`loadSystemsConfig` 抛错，`message` 里有 `systems`、`0`、`unknown_connector`。
5. 最小文件里把那一条原样再写一遍（共两条 `demo`），抛错，`message` 里有 `systems`、`1`、`duplicate_connector`。
6. 最小文件的条目上多一个键 `rabc`，抛错，`message` 里有 `systems`、`0`、`rabc`；顶层多一个键 `sytems`，抛错，`message` 里有 `sytems`；条目缺 `rbac`，抛错，`message` 里有 `systems`、`0`、`rbac`。
7. 最小文件里角色 `r` 加 `rows: [{ field: "owner", equals: 1 }, { field: "owner", operator: "lt", equals: 1 }]`，抛错，`message` 里有 `systems`、`0`、`rbac`、`roles`、`r`、`rows`、`1`、`operator`。
8. 下面三种写法各自抛错，`message` 里都有 `unknown_tool`、`systems`、`0`、`rbac`、`roles`、`r`：最小文件里 `tools` 改成 `["demo_read", "demo_raed"]`（另有 `tools`、`1`）；`tools` 是 `["demo_write"]`、`approval` 是 `["demo_wirte"]`（另有 `approval`、`0`）；`tools` 是 `["demo_write"]`、`approval` 是 `[{ tool: "demo_wirte", when: { field: "n", gt: 1 } }]`（另有 `approval`、`0`）。`tools` 是 `"*"`、不写 `approval` 时加载成功。
9. 最小文件的条目加 `options: { x: 1 }`，抛错，`message` 里有 `systems`、`0`、`invalid_options`；加 `options: {}` 时加载成功。种类清单里某个种类的 `create` 抛出 `new Error("LEAK-41c7")` 时，`message` 里有 `invalid_options`、没有 `LEAK-41c7`。
10. 种类清单是 T(alpha, a_read)、T(bravo, b_read)。一份文件里第 0 条多键 `rabc`、第 1 条多键 `optoins`，一次抛出的 `message` 里 `rabc`、`optoins` 都在。另一份文件形状合法，第 0 条 `connector` 是 `nosuch`、第 1 条是 `bravo` 且 `tools` 是 `["b_raed"]`，一次抛出的 `message` 里 `unknown_connector`、`unknown_tool` 都在。
11. 最小文件分别做下面四处改动，四次抛出的 `message` 里都没有对应的值：条目多一个键 `rabc`，值是 `"SENTINEL-7f3a"`；`connector` 改成 `"SENTINEL-9c1d"`；`tools` 改成 `["sentinel_tool_5b2e"]`；加 `options: { token: "SENTINEL-2d8e" }`。
12. `createRuntimeSystems({ demoEnabled: true, systemsConfig: 最小文件 })` 抛错，`message` 里有 `demo_conflict`。
13. 四种输入各自抛错：长度 1,048,577 字节、内容全是字母 `x` 的输入，`message` 里有 `too_large`、没有 `invalid_json`；内容是 `not json` 的输入，有 `invalid_json`；内容是 `[]` 的输入，有 `invalid_json`；`systems` 有 33 条、每条 `connector` 都是 `nosuch` 的文件，有 `too_many_systems`、没有 `unknown_connector`。`{ "systems": [] }` 加载成功，返回空数组。
14. 调 `packages/server/src/cli/serve.ts` 的 `startServe`，环境里其它配置合法、`SYSTEMS_CONFIG_FILE` 指向一份条目多了键 `rabc` 的文件：返回的 Promise 被拒绝，传进去的 `createPool` 一次都没被调用。`SYSTEMS_CONFIG_FILE` 设成空字符串、或指向不存在的文件时也一样。
15. 调 `packages/server/src/cli/worker.ts` 的 `runWorker`（命令是 `run`），环境里其它配置合法：`SYSTEMS_CONFIG_FILE` 指向最小文件、后台配置里演示关着时，传进去的 `startRuntime` 收到的 `systems` 有一项且 `connector.system` 是 `demo`；指向一份条目多了键 `rabc` 的文件时，`startRuntime` 没被调用。
16. 调 `runSystemsCheck`，下面说的「输出」「错误输出」是传进去的 `io.out`、`io.err` 收到的全部文本：参数是最小文件的路径时结果是 0、输出是 `ok` 加一个换行、错误输出为空；参数是一份 `connector` 为 `nosuch` 的文件的路径时结果是 1、错误输出里有 `unknown_connector`、`systems`、`0`；路径不存在时结果是 1、错误输出里有 `unreadable`；参数是空数组、或有两个参数时结果是 1。

## 开放问题
（无）

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
