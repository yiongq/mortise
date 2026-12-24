# systems-config

Status: implemented
Tier: heavy — 碰权限：每个系统的权限配置从代码搬到部署的人写的文件里，写错了放出去的权限就和预期不一样；同时新增一个配置文件格式和一个环境变量
Phase: 1
Changes: 00 §11. 环境变量和后台进程的配置（增补）；00 §14. 命令行（增补）；00 §15. 连接器包（增补）
Changed by: connector-settings（§2. 文件格式）；connector-settings（§3. 加载函数）；connector-settings（§4. 检查的先后和报错）
Changed by: page-polish（§2. 文件格式）；page-polish（§4. 检查的先后和报错）
Approved: ready · 2026-12-04 · 「systems-config 改 ready」 · 对话
Approved: implemented · 2026-12-04 · 「systems-config 改 implemented」 · 对话

## 给你看的一页
做什么：现在服务接哪些系统、每个系统的权限怎么配，是写死在 `packages/server/src/systems.ts` 里的，只有一个演示系统，想接新系统或改一个角色的权限都得改代码。这次改成从一个配置文件读：文件里列出要接的系统，每个系统写它用哪种连接器、各角色的权限。服务和后台进程读同一个文件。接飞书时就只需要加一种连接器、在文件里加一条。
你会看到：
- 写一个文件、设好环境变量 `SYSTEMS_CONFIG_FILE`，重启后服务里就有文件里列的系统；改文件里某个角色的权限，重启后生效。
- 文件写错了（键拼错、连接器名不认识、权限里写了这个连接器没有的工具名）服务起不来。
- 多了一条离线检查命令 `systems-check <文件>`，不用起服务、不用数据库，直接告诉你文件第几条、哪个位置、什么问题。
- 不设这个环境变量时，一切和现在一样。
不做：
- 不做飞书连接器，这次文件里能写的连接器只有现有的演示连接器 `demo`。
- 不做连接器的选项（比如飞书的应用编号、表格编号）：演示连接器用不上，等第一个要选项的连接器的 spec 再加。
- 不从文件加载代码：连接器种类只能是编进程序里的那几种。
- 不做不重启就生效；不做同一种连接器接两份（比如两个飞书多维表格）。
- 不规定连接器的密钥放哪，这由各连接器自己的 spec 定；这个文件里不放密钥。
- 不动演示开关 `SERVER_DEMO_ENABLED`，不动权限怎么判。
代价和已知限制：
- 权限从代码搬到文件后，代码评审看不到权限改动了，谁能改这个文件谁就能改权限。有权改文件的人故意把权限写宽，不防。
- 键名和工具名都对、意思写错的查不出来。角色名写错只会少给；但下面两种会多给：该审批的工具忘了写进 `approval`，会少一道审批；`mask`（要抹掉的字段）里字段名拼错，那个字段会原样返回。
- 文件里同一个对象里同一个键写了两遍，后一个悄悄盖掉前一个，查不出来。现有的两个配置文件也是这样。
- 服务和后台进程要指向同一个文件，指向不同的文件不会报错，后果有两个：后台进程少了某个系统时，那个系统的待投递消息一直留在队列里不发；两边同一个系统的 `mask` 不一样时，后台进程存下的投递回执里可能留着服务那边本该抹掉的字段。
- 服务日志里仍然只有一句 `startup_failed`，看不出错在哪；要看细节得跑检查命令。
- 检查命令只查这一个文件。服务的配置文件里也写着工具名（各集成能用哪些工具），那些名字必须是已接上的工具；所以从系统配置里删掉一个系统后，检查命令说没问题，服务仍可能因为另一个文件里还写着它的工具而起不来。
- 报错里不带文件里写的值，所以连接器名拼错时只告诉你是第几条，不会把你写的名字印出来。键名（包括角色名）会印出来。
要你定的：5 张卡，都标了推荐，你都选了推荐项（其中 D1 文件放哪选错难退）。agent 另外自定了 9 项，见决策卡文件的「agent 自定」，你可以推翻。
怎么算做完：
1. 不设环境变量时和现在完全一样（验收 1）
2. 文件里列的系统被接上，权限照文件里写的来（验收 2、3）
3. 连接器名不认识、同一种写了两条、条目或权限里有不认识的键或形状不对，加载都报错，报错里读得出位置和原因（验收 4、5、6、7）
4. 权限里写了连接器没有的工具名，加载报错，角色的工具写成「全部」时审批里的名字照查（验收 8）
5. 名字叫 `__proto__` 的键一律拒绝（验收 9）
6. 多处写错一次全报；报错里不带文件里的值（验收 10、11）
7. 演示开关开着、文件里又写了 `demo`，启动失败（验收 12）
8. 文件太大、条目太多、不是合法 JSON，都拒绝，而且是在费时的处理之前（验收 13）
9. 文件有错时服务和后台进程都不启动，服务不去连数据库；读文件只读普通文件、超限就拒绝（验收 14、15、17）
10. 检查命令对的退出 0、错的退出 1 并打印位置和原因（验收 16）

## 外部依据
- 校验库 zod 4.6.7 的严格对象遇到不认识的键会拒绝，报错带位置和键名、不带值；类型不对时报错也不带收到的值。E1
- `JSON.parse` 遇到同一个对象里重复的键，取后一个，不报错；它的报错文字会带出输入的片段。E2
- zod 的记录类型会跳过名字叫 `__proto__` 的键，不校验它下面的内容。E3
- pnpm 10.30.2 和 node 直接调用脚本时，命令行里的 `--` 都会原样传给脚本。E4

## 接口

### 1. 环境变量和读文件
`SYSTEMS_CONFIG_FILE`：系统配置文件的路径，服务（`serve`）和后台进程（`worker run`）都读，可以不设。`worker health` 不读它。

```ts
// packages/server/src/runtime-config.ts
/** 没设返回 undefined；超过上限抛 message 为 too_large 的错；设成空字符串、文件读不了、不是普通文件抛 message 为 unreadable 的错。 */
export function readSystemsConfigFile(env: NodeJS.ProcessEnv): Uint8Array | undefined;
```

实现位置：`packages/server/src/runtime-config.ts` → `readSystemsConfigFile`

- 相对路径相对 `env.INIT_CWD` 解析，没有就相对当前目录；服务和后台进程都这样。
- 只读普通文件，最多读 1,048,577 字节，读到这么多就按超限抛错，不把更大的文件读完。
- 服务和后台进程都调它，都在建数据库连接池之前。

### 2. 文件格式
严格的 JSON，UTF-8，不超过 1,048,576 字节。

```text
SystemsFile  = { systems: SystemEntry[] }      顶层只有 systems 一个键；0 到 32 条
SystemEntry  = { connector, rbac }             只有这两个键，都必填
connector    = 连接器种类的名字，非空字符串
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
  create(): Connector;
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

```ts
// packages/server/src/cli/worker.ts → runWorker 的第二个参数改成
systemsFactory: (options: { demoEnabled: boolean; systemsConfig?: Uint8Array }) => Promise<SystemBinding[]>
```

实现位置：`packages/server/src/systems.ts` → `loadSystemsConfig`、`createRuntimeSystems`、`builtinConnectorTypes`

`loadSystemsConfig` 返回的数组和 `systems` 的顺序一致，每项的 `connector` 是那个种类 `create()` 的返回值，`rbac` 是 `loadRbacConfig(条目的 rbac)` 的返回值。

`createRuntimeSystems` 返回：演示开关开着时的那一个演示系统（和现在相同）在前，后面接 `loadSystemsConfig(systemsConfig)` 的结果。演示开关那份写死的权限配置不变，抄在这里供写测试用：

```ts
{ roles: {
  requester: { tools: ["demo_read", "demo_write"], rows: [{ field: "owner", equals: "$self.userId" }], mask: ["secret"], approval: ["demo_write"] },
  reviewer: { tools: [], approver: true },
  readOnly: { tools: ["demo_read"], rows: [{ field: "owner", equals: "$self.userId" }], mask: ["secret"] },
} }
```

### 4. 检查的先后和报错
`loadSystemsConfig` 按下面的顺序检查，前一步有错就抛错，不做后面的：

1. 大小：超过 1,048,576 字节（字符串按它的 UTF-8 编码算），原因 `too_large`。这一步之前不调 `JSON.parse`。
2. 解析：不是合法的 UTF-8 或 JSON，或顶层不是对象，原因 `invalid_json`。
3. 条数：`systems` 是数组且超过 32 条，原因 `too_many_systems`。这一步之前不看任何条目的内容。
4. 保留键：文件里任何一层对象有名字叫 `__proto__` 的键，原因 `reserved_key`，位置到那个对象为止。
5. 形状：顶层和每个条目上不认识的键、缺键、类型不对；每条 `rbac` 交给 `loadRbacConfig`。不认识的键，原因 `unknown_key`，并带上那个键名；其它形状问题，原因 `invalid_shape`。这一步里所有条目的所有问题一次报全。形状检查不看 `approval` 里的工具名在不在同一个角色的 `tools` 里；审批条件里 `gt`、`gte`、`lt`、`lte` 的值不是数字算 `invalid_shape`。
6. 含义，对每个条目：
   - `connector` 不在种类清单里，原因 `unknown_connector`；
   - 和前面某条写的是同一个 `connector` 名字，原因 `duplicate_connector`，位置是后出现的那条；
   - 某个角色的 `tools`（写成数组时）里、`approval` 的字符串条目里、或 `approval` 的 `{ tool, when }` 条目的 `tool` 里，有这个连接器的 `tools()` 没有的名字，原因 `unknown_tool`。`tools` 写成 `"*"` 时只是不查 `tools` 本身，同一个角色的 `approval` 照查。
   这一步里所有条目的所有问题一次报全。出了 `unknown_connector` 的那条不查 `unknown_tool`。

`createRuntimeSystems` 在演示开关开着、文件里又有一条 `connector` 是 `demo` 时抛错，原因 `demo_conflict`。服务的演示开关是 `SERVER_DEMO_ENABLED`，后台进程的是它配置文件里的 `demoEnabled`，两边都这样。

抛出的是 `Error`，`message` 里有：

- 位置：从顶层到出错处一路的键名和数组下标（下标从 0 数）。`too_large`、`invalid_json`、`too_many_systems`、`demo_conflict` 没有位置。第 5 步的 `invalid_shape` 至少到出错的那个键为止（比如 `tools` 类型不对，位置到 `tools`）；出错处在 `approval` 的某个条目里面时，到那个条目的下标为止就算够。
- 原因：上面写的那个原因词；`unknown_key` 另带键名。

`message` 里没有文件里写的任何值：连接器名、工具名、权限规则里的值都不出现，`JSON.parse` 和读文件的报错文字也不带进来。对象的键名（包括角色名）可以出现。验收里说 `message` 里「有」或「没有」某个词，都按子串判断；位置各部分的格式、顺序、分隔符不规定。

### 5. 检查命令

```text
systems-check <文件>     离线检查一份系统配置文件；不连数据库
```

```ts
// packages/server/src/cli/systems-check.ts
export function runSystemsCheck(
  args: string[], // 命令名之后的参数
  io: { out(text: string): void; err(text: string): void }, // 命令行入口传 process.stdout / stderr 的写函数
  env?: NodeJS.ProcessEnv, // 只用来取 INIT_CWD；不给就用 process.env
): Promise<0 | 1>; // 退出码
```

实现位置：`packages/server/src/cli/systems-check.ts` → `runSystemsCheck`

- `args` 开头有一个 `--` 时先去掉它（经 pnpm 调用时会带上）；剩下的必须正好是一个参数，否则结果是 1。
- 相对路径相对 `INIT_CWD` 解析，没有就相对当前目录。除了 `INIT_CWD`，不读别的环境变量。读文件的规则和「接口」第 1 节相同，就是调 `readSystemsConfigFile`。
- 合法：输出一行 `ok`，结果 0。不合法：错误输出 `loadSystemsConfig` 的 `message`，结果 1。文件读不了、不是普通文件：错误输出 `unreadable`，结果 1；超过上限：错误输出 `too_large`，结果 1。
- 它只检查这一个文件，不知道演示开关开没开，也不看服务的配置文件，所以查不出 `demo_conflict`，也查不出服务配置文件里写了已经不存在的工具名。

### 6. 启动时
服务和后台进程在启动时读一次文件，之后不再读。`readSystemsConfigFile`、`createRuntimeSystems` 抛错时不启动，日志照旧只写一条 `startup_failed`，不带细节。

### 迁移和回退
只加不改：不设 `SYSTEMS_CONFIG_FILE` 的部署不受影响。没有存盘数据，没有迁移。回退就是去掉环境变量、换回旧版本；文件留着不碍事。回不去的点：没有。上线不算这份 spec 的完成条件。

## 对 00 的增补
00「11. 环境变量和后台进程的配置」：服务和后台进程各多读一个可选的 `SYSTEMS_CONFIG_FILE`，含义见本文「接口」第 1、2 节。

00「14. 命令行」：多一条 `systems-check <文件>`，见本文「接口」第 5 节。

00「15. 连接器包」：演示连接器除了在演示开关打开时注册（服务的 `SERVER_DEMO_ENABLED=true`，后台进程配置里的 `demoEnabled`），也可以在系统配置文件里写一条 `connector` 为 `demo` 的条目来注册，这时它的权限配置来自文件；两边同时开，启动失败。

## 一直要成立的规矩
- 不给 `systemsConfig` 时，`createRuntimeSystems` 的返回值和这份 spec 之前相同（由验收 1 守）；现有的测试用例一条不改就全部通过。`systemsConfig` 给了空字符串或零字节算给了，按 `invalid_json` 抛错。
- 把一个 12 个字符以上、别处不会出现的标记串放在文件里任何一个值的位置上，并让这份文件在那里或别处出错，`loadSystemsConfig` 抛出的 `message` 里都没有这个标记串。要测的位置就是验收 11 列的九处。
- 在最小文件那一条的 `rbac` 里，是对象的五层（`rbac` 自己、角色、`rows` 的条目、`{ tool, when }` 的审批条目、审批条件）各自多加一个不认识的键，`loadSystemsConfig` 都抛错。条目和文件顶层的多余键由验收 6 守。
- 连接器只能来自传给 `loadSystemsConfig` 的种类清单：`connector` 写成 `./x.js`、`/tmp/x.js`、`node:fs`、`DEMO`（名字要一字不差，大小写也算）时都按 `unknown_connector` 抛错；种类清单只有 T(alpha, a_read) 时，`connector` 写 `demo` 也按 `unknown_connector` 抛错。
- `packages/server/src/safe-log.ts` 的 `SafeEventCategory` 不增加成员，`logEvent` 输出的字段不变。这是类型，不写运行时测试：`SafeEventCategory` 现在的七个成员是 `startup_failed`、`worker_delivery_failed`、`worker_anchor_failed`、`worker_health_failed`、`shutdown_failed`、`export_failed`、`database_connection_lost`，`logEvent` 输出 `time`、`category`、`traceId` 三个字段；评审对着这次的差异核对这个文件没被改。
- `packages/core`、`packages/connectors` 的公开导出不变；connectors 仍然只依赖 core。由现有的 `tests/repo/baseline-guards.test.ts` 和依赖方向检查守着，这次不改它们，也不另写用例。

## 防谁和怎么定级
- 保护什么：每个系统的权限（哪个角色能调哪些工具、能碰哪些行、哪些字段要抹掉、哪些写操作要审批），怕被写错；检查命令的输出和服务日志，怕带出配置里的值。
- 边界：系统配置文件到 `loadSystemsConfig`。文件由部署的人写，是可信的人写的、可能写错的内容。检查全在 `readSystemsConfigFile`、`loadSystemsConfig` 和 `createRuntimeSystems`。
- 防谁：防写文件的人手误或记错写法，不是防恶意输入。依据：能写这个文件的人已经能改环境变量和密钥文件。
- 不防什么：有权改文件的人故意写宽权限，由部署方管文件的写权限兜底；键名和工具名都对、意思写错（含 `mask` 的字段名拼错）；同一个对象里重复的键；服务和后台进程指向不同的文件；系统配置和服务配置文件对不上；不经过 `loadSystemsConfig`、在代码里手拼的绑定；刻意构造的输入（比如把审批条件嵌套几万层让校验栈溢出）。
- 资源预算：读文件最多读 1,048,577 字节；超过 1,048,576 字节在解析之前拒收；`systems` 超过 32 条在看条目内容之前拒收。加载只在启动时跑一次，不在请求路径上。
- 定级表：
  - blocker：有 `unknown_tool`、不认识的键、`__proto__` 键或不认识的连接器的文件加载成功；不给文件时行为变了；文件里的内容被当成代码加载；报错、检查命令的输出或日志带出了文件里的值；演示开关和文件同时开了 `demo` 还能启动。
  - major：报错里读不出位置或原因；同一步里多处写错只报出一部分；文件有错时服务先连了数据库；检查命令的退出码不对；超限的文件没在解析或看条目内容之前被拒；验收写得测不出它要守的行为。
  - 建议：报错文字的措辞和格式；只有手拼对象或自造种类清单才出现的情形；检查命令的输出排版。

## 验收标准
下面说的「种类 T(名字, 工具名…)」是测试里造的连接器种类：`name` 是那个名字，`create` 返回一个符合 `packages/core/src/types.ts` 的 `Connector` 的对象：`system` 等于名字；`tools()` 给每个工具名返回一项 `{ name, description: "", input: z.strictObject({}), output: z.unknown(), effect: "read" }`；`execute` 直接抛错；别的成员不写。没写种类清单的验收用内置清单。「改成」「加」都是指在最小文件上只做这一处改动。测试怎么调起被测的函数（直接调还是起子进程）不规定。

验收 15 的准备：环境变量和后台配置文件（`WORKER_CONFIG_FILE` 指向的 JSON，演示开关是里面的 `demoEnabled` 键）的写法见 `packages/server/src/runtime-config.ts` 的 `parseWorkerRuntimeConfig`，另外要设 `WORKER_DATABASE_URL`、`WORKER_HEALTH_FILE`（仓库之外的绝对路径）和审计签名密钥的两个环境变量；现有调 `runWorker` 的例子在 `tests/server/signal-shutdown.test.ts`。`runWorker` 失败时不拒绝，所以只看 `startRuntime` 有没有被调用。

1. `createRuntimeSystems({ demoEnabled: false })` 返回空数组；`createRuntimeSystems({ demoEnabled: true })` 返回一项，`connector.system` 是 `demo`，`rbac` 和 `loadRbacConfig(「接口」第 3 节抄的那份写死的权限配置)` 深度相等。
2. `createRuntimeSystems({ demoEnabled: false, systemsConfig: 最小文件 })` 返回一项，`connector.system` 是 `demo`，`rbac` 和 `loadRbacConfig({ roles: { r: { tools: ["demo_read"] } } })` 深度相等。
3. 种类清单是 T(alpha, a_read)、T(bravo, b_read)，文件里先写 `bravo` 再写 `alpha`，各带一份合法权限，`loadSystemsConfig` 返回两项，`connector.system` 依次是 `bravo`、`alpha`。
4. `connector` 改成 `nosuch`，`loadSystemsConfig` 抛错，`message` 里有 `systems`、`0`、`unknown_connector`。
5. 把那一条原样再写一遍（共两条 `demo`），抛错，`message` 里有 `systems`、`1`、`duplicate_connector`。
6. 四种改动各自抛错：条目上加一个键 `rabc`，`message` 里有 `systems`、`0`、`unknown_key`、`rabc`；顶层加一个键 `sytems`，有 `unknown_key`、`sytems`；条目去掉 `rbac`，有 `systems`、`0`、`rbac`、`invalid_shape`；角色名改成 `clerk`、它的 `tools` 改成字符串 `"demo_read"`，有 `systems`、`0`、`rbac`、`roles`、`clerk`、`tools`、`invalid_shape`。另外三种也各自抛错，`message` 里有 `systems`、`0`、`connector`、`invalid_shape`：条目去掉 `connector`；`connector` 改成数字 5；`connector` 改成空字符串。
7. 角色名改成 `clerk`，并给它加 `rows: [{ field: "owner", equals: "a" }, { field: "owner", operator: "lt", equals: "a" }]`，抛错，`message` 里有 `systems`、`rbac`、`roles`、`clerk`、`rows`、`unknown_key`、`operator`；把第 2 条行规则挪到第 1 条的位置后再跑一次，两次的 `message` 不相同。
8. 下面四种写法各自抛错，`message` 里都有 `unknown_tool`、`systems`、`rbac`、`roles`，角色名都用 `clerk`：`tools` 是 `["demo_read", "demo_raed"]`（另有 `clerk`、`tools`）；`tools` 是 `["demo_write"]`、`approval` 是 `["demo_wirte"]`（另有 `approval`）；`tools` 是 `["demo_write"]`、`approval` 是 `[{ tool: "demo_wirte", when: { field: "amount", gt: 1 } }]`（另有 `approval`）；`tools` 是 `"*"`、`approval` 是 `["demo_wirte"]`（另有 `approval`）。`tools` 是 `"*"`、`approval` 是 `["demo_write"]` 时加载成功。
9. 把 `{"systems":[{"connector":"demo","rbac":{"roles":{"__proto__":{"tools":["demo_raed"],"rabc":1},"r":{"tools":["demo_read"]}}}}]}` 这段文本交给 `loadSystemsConfig`，抛错，`message` 里有 `reserved_key`、`systems`、`rbac`、`roles`。把 `{"systems":[{"connector":"demo","__proto__":{},"rbac":{"roles":{"r":{"tools":["demo_read"]}}}}]}` 交给它，抛错，`message` 里有 `reserved_key`、`systems`。
10. 种类清单是 T(alpha, a_read)、T(bravo, b_read)。一份文件里第 0 条多键 `rabc`、第 1 条多键 `extraKey`，一次抛出的 `message` 里 `rabc`、`extraKey` 都在。另一份文件形状合法，第 0 条 `connector` 是 `nosuch`、第 1 条是 `bravo` 且角色的 `tools` 是 `["b_raed"]`，一次抛出的 `message` 里 `unknown_connector`、`unknown_tool` 都在。还有一份文件两条都是 `nosuch`，`message` 里 `unknown_connector` 和 `duplicate_connector` 都在。同一处有几个错也要报全：一条 `alpha` 的条目上多两个键 `rabc`、`extraKey`，它的角色 `clerk` 有一条行规则多两个键 `operator`、`zzz`，另一个角色 `other` 的 `tools` 是字符串，一次抛出的 `message` 里 `rabc`、`extraKey`、`operator`、`zzz`、`other`、`invalid_shape` 都在。工具名只按这一条自己的连接器查：`alpha` 的角色写 `["b_read"]`，有 `unknown_tool`。
11. 下面九处各做一次，每次抛出的 `message` 里都没有对应的标记串，不分大小写也没有 `sentinel` 这八个字母（`JSON.parse` 的报错只带出错处附近十来个字符，整串比不出来），也没有 `Unexpected`、`is not valid JSON` 这两段 `JSON.parse` 的报错文字：条目加键 `rabc`，值是 `"SENTINEL-7f3a-rabc"`；`connector` 改成 `"SENTINEL-9c1d-conn"`；`tools` 改成 `["sentinel_tool_5b2e_x"]`；角色加 `rows: [{ field: "owner", equals: "SENTINEL-2d8e-rows" }, { field: "owner", bad: 1, equals: "a" }]`；`tools` 改成 `["demo_write"]` 并加 `approval: [{ tool: "demo_write", when: { field: "SENTINEL-6a0b-cond", gt: "x" } }]`；输入是文本 `{"systems":[{"connector":SENTINEL-json-5a1c}]}`（不合法的 JSON）；两条的 `connector` 都是 `"SENTINEL-8b1f-dupl"`；`tools` 改成 `["demo_write"]` 并加 `approval: ["SENTINEL-4e7c-appr"]`；`tools` 改成 `["demo_write"]` 并加 `approval: [{ tool: "SENTINEL-3c9a-when", when: { field: "amount", gt: 1 } }]`。
12. `createRuntimeSystems({ demoEnabled: true, systemsConfig: 最小文件 })` 抛错，`message` 里有 `demo_conflict`。
13. 四种输入各自抛错：长度 1,048,577 字节、内容全是字母 `x` 的输入，`message` 里有 `too_large`，而且这次调用里 `JSON.parse` 一次都没被调用；内容是 `not json` 的输入，有 `invalid_json`；内容是 `[]` 的输入，有 `invalid_json`；`systems` 有 33 条、每条都是 `{ "connector": "nosuch", "rabc": 1 }` 的文件，有 `too_many_systems`，没有 `rabc`，也没有 `unknown_connector`。另外：`systems` 有 33 条、最后一条是 `{ "__proto__": {} }` 的文本，有 `too_many_systems`、没有 `reserved_key`；空字符串，有 `invalid_json`；60 万个 `é` 组成的字符串（120 万字节），有 `too_large`；最小文件的角色加 `mask: ["größe"]` 后按 Latin-1 编码成的字节（不是合法的 UTF-8），有 `invalid_json`；长度正好 1,048,576 字节、全是 `x` 的输入，有 `invalid_json`、没有 `too_large`。`{ "systems": [] }` 加载成功，返回空数组；种类清单有 32 种、文件里 32 条各写一种时加载成功，返回 32 项。
14. 调 `packages/server/src/cli/serve.ts` 的 `startServe(env, createPool)`，`createPool` 传一个记录调用次数的函数；环境变量和假连接池照 `tests/server/serve.test.ts` 里现有用例的做法准备，演示关着指不设 `SERVER_DEMO_ENABLED`。先做对照：`SYSTEMS_CONFIG_FILE` 指向最小文件时，`createPool` 被调用了（之后 `startServe` 成不成功不管）。然后只改 `SYSTEMS_CONFIG_FILE` 这一项，下面三种情形返回的 Promise 都被拒绝，`createPool` 一次都没被调用：指向一份条目多了键 `rabc` 的文件；设成空字符串；指向不存在的文件。再做一种：`SERVER_DEMO_ENABLED` 设成 `true`、`SYSTEMS_CONFIG_FILE` 指向最小文件，Promise 被拒绝，`message` 里有 `demo_conflict`，`createPool` 没被调用。
15. 调 `packages/server/src/cli/worker.ts` 的 `runWorker(env, systemsFactory, args, startRuntime)`：`systemsFactory` 传 `undefined` 用默认的，`args` 是空数组（表示 `run`），`startRuntime` 传一个记录调用的函数。准备和判据见上面「验收 15 的准备」。先做对照：演示关着、`SYSTEMS_CONFIG_FILE` 指向最小文件时，`startRuntime` 被调用，收到的那个对象的 `systems` 有一项且 `connector.system` 是 `demo`。
    然后只改 `SYSTEMS_CONFIG_FILE` 这一项，下面两种情形 `startRuntime` 都没被调用：指向一份条目多了键 `rabc` 的文件；设成空字符串。再做一种：后台配置里 `demoEnabled` 是 true、`SYSTEMS_CONFIG_FILE` 指向最小文件，`startRuntime` 没被调用。
16. 调 `runSystemsCheck`，下面说的「输出」「错误输出」是传进去的 `io.out`、`io.err` 收到的全部文本，路径都用绝对路径：参数是 `[最小文件的路径]` 时结果是 0、输出是 `ok` 加一个换行、错误输出为空；参数是 `["--", 最小文件的路径]` 时结果也是 0；参数是一份 `connector` 为 `nosuch` 的文件的路径时结果是 1、错误输出里有 `unknown_connector`、`systems`、`0`；路径不存在时结果是 1、错误输出里有 `unreadable`；参数是空数组、`["--"]`、或有两个路径时结果是 1。另外，`env` 传 `{ INIT_CWD: 最小文件所在的目录 }`、参数是最小文件的文件名（相对路径）时结果是 0。命令行入口也要测：用 node 起 `packages/server/src/cli/systems-check.ts`，参数是 `--` 和最小文件的路径时进程退出码是 0、标准输出是 `ok` 加换行；参数是 `--` 和那份 `nosuch` 文件的路径时退出码是 1、错误输出里有 `unknown_connector`。
17. 调 `readSystemsConfigFile(env)`：不设 `SYSTEMS_CONFIG_FILE` 返回 undefined；指向正好 1,048,576 字节的文件，返回这么长的内容；指向 1,048,577 字节的文件，抛错，`message` 是 `too_large`；设成空字符串、指向目录、指向一个命名管道（没有写的一端，调用不能卡住）、指向不存在的路径，都抛错，`message` 是 `unreadable`；`INIT_CWD` 设成最小文件所在的目录、`SYSTEMS_CONFIG_FILE` 设成它的文件名，返回最小文件的内容。`runSystemsCheck` 的参数是那份 1,048,577 字节的文件时结果是 1，错误输出里有 `too_large`。

## 开放问题
（无）

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
- 2026-12-04 · 接口第 4 节 · 第 3、4 步对调（先数条数再查保留键）：原来的顺序和第 4 步自己那句「这一步之前不看任何条目的内容」、资源预算的「在看条目内容之前拒收」矛盾；只影响同时超过 32 条又带 `__proto__` 的文件报哪个原因，两种都是拒绝。实现后的追加评审 B2 · 见本次实现的提交
- 2026-12-04 · 验收 11、13、6 · 收紧：验收 11 原来比整串，`JSON.parse` 报错原样带进来也能过；验收 13 补对调后的顺序、正好上限和 32 条的边界、空输入；验收 6 的角色名 `r` 是 `roles` 的子串，恒真，改成 `clerk`。追加评审 B1 和建议项 · 同上
- 2026-12-04 · 验收 17（新增）、接口第 1、5 节 · 读文件这一半原来没有验收，把读取上限去掉也全绿；补一条，并写明两种报错词和检查命令调的是同一个函数。不新增行为。追加评审 B3 · 同上
- 2026-12-04 · 验收 15 的准备 · 原文指的 `tests/server/worker.test.ts` 里没有 `runWorker`，改成指对的地方；验收 15 那一行超 600 字符，拆成两行。追加评审 B4 · 同上
- 2026-12-04 · 验收 6、10、11、13、14、16，规矩第 2、4 条 · 收紧，不新增行为：独立评审第 1 轮出的存活突变说明这几条测不出它要守的事（报错带值只测了六处；同一处多个错只报第一个；缺 `connector`；不合法的 UTF-8；服务一侧的 `demo_conflict`；命令行入口的退出码）。各补了情形。评审记录见 log.md · 见修复的提交

