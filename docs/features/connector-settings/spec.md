# connector-settings

Status: implemented
Tier: standard — 改了别处要依赖的格式：系统配置文件多一个键，连接器种类的接口多两项
Changes: systems-config §2. 文件格式（增补）；systems-config §3. 加载函数（增补）；systems-config §4. 检查的先后和报错（增补）
Approved: ready · 2026-12-05 · 「connector-settings 改 ready，feishu-connector 改 ready」 · 对话
Approved: implemented · 2026-12-05 · 「connector-settings 改 implemented」 · 对话

## 给你看的一页
做什么：系统配置文件里每个系统现在只能写「用哪种连接器」和「权限表」。飞书连接器还要知道接哪个多维表格、哪几张表，没地方写。这次给每个系统加一项「设置」，文件加载时原样交给那种连接器自己检查；连接器要的密钥仍然走环境变量，这次顺带让连接器能声明「我需要哪几个环境变量」，缺了就不启动。
你会看到：
- 系统配置文件的每个系统可以多写一个 `settings`，里面写什么由那种连接器定。
- `settings` 写错了（键拼错、形状不对、这种连接器根本不收设置）服务起不来；离线检查命令 `systems-check` 会说出第几条、哪个位置、什么问题。
- 连接器声明了要某个环境变量、启动时没设，服务和后台进程都不启动。检查命令不查环境变量。
- 不写 `settings` 的旧文件照样能用，演示连接器不受影响。
不做：
- 不做飞书连接器本身，它在自己的 spec 里；这次没有任何内置连接器收设置。
- 不做同一种连接器接两份；不做不重启就生效。
- 不把密钥放进配置文件：`settings` 里不放密钥，这一点靠各连接器的 spec 和评审守，文件格式本身分不出哪个值是密钥。
代价和已知限制：
- 报错里仍然不带文件里写的值，所以 `settings` 里某个编号写错时，只告诉你位置和原因，不会把你写的编号印出来。
- 设置里的值格式对、内容错的（比如表格编号写成了另一张表的）加载时查不出来，要到连接器真去连的时候才知道。
- 环境变量只查「设了、不是空的」，不查值对不对。
- 检查命令说没问题，服务仍可能因为缺环境变量起不来。
要你定的：没有新的卡。这份是飞书连接器决策卡 D2 选了「给配置文件加一项连接器设置」之后的落地；agent 自定了 3 项，见决策卡文件。
怎么算做完：
1. 旧文件和不设环境变量时的行为都不变（验收 1）
2. 连接器种类能收到文件里写的设置，工具名按带设置创建出来的连接器查（验收 2、3）
3. 不收设置的连接器写了 `settings`、设置不是对象、连接器说设置有问题，都报错并读得出位置和原因（验收 4、5、6）
4. 设置里的值不出现在报错里（验收 7）
5. 连接器要的环境变量缺了，服务和后台进程不启动；检查命令不管这个（验收 8、9、10）

## 外部依据
无外部依赖，未调研。依据的是本仓库的现状：`packages/server/src/systems.ts` 的 `ConnectorType` 和 `loadSystemsConfig`，以及 systems-config「接口」第 2 到 5 节。

## 接口

### 1. 文件格式
在 systems-config「接口」第 2 节的基础上，条目多一个可选的键：

```text
SystemEntry  = { connector, rbac, settings? }   settings 可以不写；写了必须是对象
```

`settings` 里面有哪些键、各是什么形状，由 `connector` 指的那种连接器定，本文不规定。保留键检查（`__proto__`）照旧覆盖整份文件，包括 `settings` 里面每一层。

### 2. 连接器种类

```ts
// packages/server/src/systems.ts
export interface SettingsProblem {
  path: readonly (string | number)[]; // 从 settings 往下的键名和数组下标；settings 自己有问题时是空数组
  reason: "unknown_key" | "invalid_shape";
  key?: string; // 只在 unknown_key 时给：那个不认识的键名
}
export interface ConnectorType {
  name: string;
  /** 不提供这个函数，表示这种连接器不收设置。条目没写 settings 时收到 undefined。没问题返回空数组。 */
  checkSettings?(settings: unknown): SettingsProblem[];
  /** 启动服务或后台进程时必须已设、且不是空字符串的环境变量名。 */
  requiredEnv?: readonly string[];
  create(options: { settings: unknown; env: NodeJS.ProcessEnv }): Connector;
}
export function loadSystemsConfig(
  raw: Uint8Array | string,
  types?: readonly ConnectorType[],
  env?: NodeJS.ProcessEnv, // 传给每个 create；不给就是空对象
): SystemBinding[];
export function createRuntimeSystems(options: {
  demoEnabled: boolean;
  systemsConfig?: Uint8Array | string;
  env?: NodeJS.ProcessEnv; // 给了才查 requiredEnv，并原样传给 create；不给就不查，create 收到空对象
  types?: readonly ConnectorType[]; // 不给就用 builtinConnectorTypes
}): SystemBinding[];
```

实现位置：`packages/server/src/systems.ts` → `ConnectorType`、`SettingsProblem`、`loadSystemsConfig`、`createRuntimeSystems`

- `create` 收到的 `settings` 就是条目里 `settings` 的值，没写时是 `undefined`；只有 `checkSettings` 返回空数组（或这种连接器不提供 `checkSettings` 且条目没写 `settings`）时才会调 `create`。
- `create` 不许因为 `env` 里缺东西而抛错：检查命令调它时 `env` 是空对象。缺环境变量由下面的启动检查拦。
- 现有那种不带参数的 `create()` 写法仍然合法，演示连接器不用改行为。

### 3. 检查的先后和报错
在 systems-config「接口」第 4 节的六步上只动两处，其余不变：

- 第 5 步（形状）：条目上认识的键多一个 `settings`。`settings` 写了但不是对象，原因 `invalid_shape`，位置到 `settings`。
- 第 6 步（含义）：对每个条目，先查连接器认不认识、是不是重复，再按下面的顺序查，前一项有问题就不查这个条目的后一项：
  1. 这种连接器不提供 `checkSettings`，条目却写了 `settings`：原因 `unexpected_settings`，位置到 `settings`。
  2. 提供了 `checkSettings`：调它一次，返回的每个问题报一条，位置是 `systems`、条目下标、`settings` 再接上问题自己的 `path`，原因是问题的 `reason`，`unknown_key` 另带 `key`。
  3. 调 `create({ settings, env })`，用它返回的连接器的 `tools()` 查 `unknown_tool`，规则和原来相同。
  这三项里连接器的函数抛了错，按下面说的 `connector_failed` 报。
  这一步里所有条目的所有问题仍然一次报全。

`createRuntimeSystems` 在 `env` 给了的时候，对文件里每个条目的那种连接器查 `requiredEnv`：有哪个名字在 `env` 里没设或是空字符串，就抛错，原因 `missing_env`，`message` 里带那个环境变量的名字；缺了几个报几个。这项检查排在 `loadSystemsConfig` 成功之后、`demo_conflict` 检查之前。

报错的 `message` 仍然不带文件里写的任何值，`settings` 里的值也算。`checkSettings` 返回的 `key` 是键名，可以出现；`SettingsProblem` 里没有别的自由文字；`reason` 不是那两个词时按 `invalid_shape` 报。`path` 里只放键名和数组下标，这一点靠各连接器自己守。连接器的 `checkSettings`、`create`、`tools()` 抛错时（`checkSettings` 返回的东西不合 `SettingsProblem[]`、处理时出错也算），加载函数接住，报原因 `connector_failed`，错误原文不进报错：`checkSettings` 抛的，位置到 `settings`；`create` 或 `tools()` 抛的，位置到条目。这个条目后面的项不再查，别的条目照查。环境变量的值不出现在任何报错里，名字可以出现。

### 4. 服务、后台进程、检查命令
- 服务（`packages/server/src/cli/serve.ts` → `startServe`）和后台进程（`packages/server/src/cli/worker.ts` → `runWorker` 默认的系统工厂）调 `createRuntimeSystems` 时把进程的环境变量传进 `env`。缺环境变量和别的配置错误一样：不启动，服务不建数据库连接池，日志只写一条 `startup_failed`。
- 检查命令（`runSystemsCheck`）调 `loadSystemsConfig` 时不传 `env`，所以不查 `requiredEnv`，`create` 收到空对象。它仍然只读 `INIT_CWD` 这一个环境变量。

### 迁移和回退
只加不改：不写 `settings` 的文件加载结果和以前相同。没有存盘数据，没有迁移。回退就是换回旧版本，并把文件里的 `settings` 删掉（旧版本遇到这个键会按 `unknown_key` 拒绝，这是回不去的点：文件里一旦写了 `settings`，就不能直接被旧版本读）。上线不算这份 spec 的完成条件。

## 对 systems-config 的增补
systems-config「2. 文件格式」：条目多一个可选的 `settings`，见本文「接口」第 1 节。

systems-config「3. 加载函数」：`ConnectorType` 多 `checkSettings`、`requiredEnv` 两个可选成员，`create` 多一个参数；`loadSystemsConfig`、`createRuntimeSystems` 各多一个可选的 `env`，见本文「接口」第 2 节。

systems-config「4. 检查的先后和报错」：第 5 步认识 `settings` 键；第 6 步多 `unexpected_settings` 和连接器自己报的设置问题；`createRuntimeSystems` 多 `missing_env`，见本文「接口」第 3 节。

## 一直要成立的规矩
- systems-config 的验收 1 到 17 对应的现有测试一条不改就全部通过。
- 把一个 12 个字符以上、别处不会出现的标记串放在 `settings` 里任何一个值的位置上，并让这份文件在那里或别处出错，`loadSystemsConfig` 抛出的 `message` 里都没有这个标记串。
- `createRuntimeSystems` 抛 `missing_env` 时，`message` 里没有 `env` 里任何一个变量的值。
- `checkSettings` 返回了问题或抛了错的条目，`create` 不被调用。
- 连接器的函数抛出的错误文字不出现在 `loadSystemsConfig` 抛出的 `message` 里。
- `packages/core`、`packages/connectors` 的公开导出不变；内置连接器种类清单这次仍然只有 `demo`。

## 防谁和怎么定级
- 不防什么：有权改文件的人故意写错设置；设置里的值格式对、内容错；连接器自己的 `checkSettings` 漏查；环境变量的值不对；有人把密钥写进了 `settings`。
- 资源预算：`settings` 算在整份文件 1,048,576 字节的上限里，不另设上限。检查只在启动时跑一次。
- 定级表：
  - blocker：`settings` 有问题的文件加载成功；不收设置的连接器写了 `settings` 还能加载；报错或检查命令的输出带出了 `settings` 里的值或环境变量的值；旧文件的加载结果变了；缺必需的环境变量时服务或后台进程启动了。
  - major：报错里读不出位置或原因；同一步里多处写错只报出一部分；缺环境变量时服务先连了数据库；检查命令因为缺环境变量失败；验收写得测不出它要守的行为。
  - 建议：报错文字的措辞和格式；只有自造种类清单才出现的情形。

## 验收标准
下面沿用 systems-config「验收标准」开头说的「最小文件」和「种类 T(名字, 工具名…)」。另外定义「种类 S(名字)」：`name` 是那个名字；`checkSettings` 接受的设置是只有一个键 `tables` 的对象，`tables` 是非空的字符串数组，别的情形按下面的规则报问题；`create` 记下收到的 `options`，返回的连接器 `system` 等于名字，`tools()` 给 `tables` 里每个字符串 x 返回一个名叫 `<名字>_<x>_read` 的读工具（形状同 T）。

S 的 `checkSettings` 规则：收到的不是对象（含 `undefined`），返回 `{ path: [], reason: "invalid_shape" }`；对象上除 `tables` 外每多一个键，返回 `{ path: [], reason: "unknown_key", key: 那个键 }`；`tables` 不是非空数组，返回 `{ path: ["tables"], reason: "invalid_shape" }`；`tables` 里第 i 项不是字符串，返回 `{ path: ["tables", i], reason: "invalid_shape" }`。

没写种类清单的验收用内置清单。测试用例名带「connector-settings 验收 N」。

1. `createRuntimeSystems({ demoEnabled: false, systemsConfig: 最小文件 })` 的返回值和 systems-config 验收 2 写的相同；`createRuntimeSystems({ demoEnabled: true })` 的返回值和 systems-config 验收 1 写的相同；种类清单是 T(alpha, a_read)（`create` 写成不带参数的函数）、文件里一条 `alpha` 且不写 `settings` 时，`loadSystemsConfig` 加载成功。
2. 种类清单是 S(bravo)，文件里一条 `{ connector: "bravo", settings: { tables: ["x", "y"] }, rbac: { roles: { r: { tools: ["bravo_x_read", "bravo_y_read"] } } } }`，`loadSystemsConfig(文件, 清单, { A: "1" })` 加载成功，返回一项，`connector.tools()` 的名字是 `bravo_x_read`、`bravo_y_read`；S 的 `create` 正好被调用一次，收到的 `settings` 和 `{ tables: ["x", "y"] }` 深度相等，收到的 `env` 和 `{ A: "1" }` 深度相等。不传第三个参数再调一次，`create` 收到的 `env` 是空对象。
3. 同验收 2 的清单和条目，只把角色的 `tools` 改成 `["bravo_z_read"]`，抛错，`message` 里有 `unknown_tool`、`systems`、`0`、`rbac`。
4. 最小文件的那一条加 `settings: {}`（内置清单，`demo` 不收设置），抛错，`message` 里有 `unexpected_settings`、`systems`、`0`、`settings`。
5. 种类清单是 S(bravo)。条目的 `settings` 依次写成字符串 `"x"`、数字 5、数组 `[]`、`null`，各自抛错，`message` 里有 `invalid_shape`、`systems`、`0`、`settings`，而且 S 的 `checkSettings` 和 `create` 都没被调用。条目不写 `settings` 时也抛错，`message` 里有 `invalid_shape`、`systems`、`0`、`settings`，`checkSettings` 被调用一次、收到 `undefined`，`create` 没被调用。
6. 种类清单是 S(bravo)、S(charlie)。一份文件两条：第 0 条 `bravo` 的 `settings` 是 `{ tables: ["x", 7], tabels: 1 }`，第 1 条 `charlie` 的 `settings` 是 `{ tables: [] }`，两条的 `rbac` 都是 `{ roles: { r: { tools: [] } } }`。一次抛出的 `message` 里 `unknown_key`、`tabels`、`invalid_shape` 都在，位置里读得出 `systems`、`0`、`settings`、`tables`、`1`，也读得出 `systems`、`1`、`settings`、`tables`；两种的 `create` 都没被调用。
7. 种类清单是 S(bravo)。下面五处各做一次，每次抛出的 `message` 里都没有对应的标记串，不分大小写也没有 `sentinel` 这八个字母：`settings` 是 `{ tables: ["x"], extra: "SENTINEL-1a2b-sett" }`；`settings` 是 `{ tables: "SENTINEL-3c4d-tabl" }`；`settings` 是 `{ tables: ["SENTINEL5e6f"] }` 且角色的 `tools` 是 `["bravo_nosuch_read"]`；`settings` 是字符串 `"SENTINEL-9g0h-shap"`；内置清单下 `demo` 条目的 `settings` 是 `{ k: "SENTINEL-2i3j-unex" }`。
8. 种类清单里 S(bravo) 另带 `requiredEnv: ["BRAVO_SECRET", "BRAVO_OTHER"]`，文件是验收 2 的那一条。下面都调 `createRuntimeSystems({ demoEnabled: false, systemsConfig: 文件, types: 清单, env })`。`env` 是 `{ BRAVO_SECRET: "SENTINEL-7a8b-envv" }` 时抛错，`message` 里有 `missing_env`、`BRAVO_OTHER`，没有 `BRAVO_SECRET`，没有 `SENTINEL-7a8b-envv`；`env` 是 `{ BRAVO_SECRET: "", BRAVO_OTHER: "v" }` 时抛错，`message` 里有 `missing_env`、`BRAVO_SECRET`；`env` 是 `{ BRAVO_SECRET: "a", BRAVO_OTHER: "b" }` 时成功；不给 `env` 时成功。文件里没有 `bravo` 这一条（`{ "systems": [] }`）、`env` 是空对象时也成功。
9. `runSystemsCheck` 的参数是一份合法的最小文件的路径、`env` 传 `{}` 时结果是 0；参数是验收 4 那份文件的路径时结果是 1，错误输出里有 `unexpected_settings`。
10. 服务和后台进程这一侧，测试用模块替换把内置清单换成只有带 `requiredEnv: ["BRAVO_SECRET"]` 的 S(bravo)，`SYSTEMS_CONFIG_FILE` 指向验收 2 那一条的文件。调 `startServe`（其余准备照 systems-config 验收 14）：环境变量里没有 `BRAVO_SECRET` 时返回的 Promise 被拒绝，`message` 里有 `missing_env`，`createPool` 一次都没被调用；加上 `BRAVO_SECRET=v` 后 `createPool` 被调用，S 的 `create` 收到的 `env.BRAVO_SECRET` 是 `v`。调 `runWorker`（其余准备照 systems-config 验收 15）：没有 `BRAVO_SECRET` 时 `startRuntime` 没被调用；加上后 `startRuntime` 被调用，收到的 `systems` 有一项且 `connector.system` 是 `bravo`。同样的替换下，`runSystemsCheck` 检查这份文件、`env` 传 `{}` 时结果是 0。
11. 自造三种 `bravo`，分别在 `checkSettings`、`create`、`tools()` 里抛 `message` 是 `SENTINEL-6m7n-thro` 的错；文件两条，第 0 条 `bravo` 的 `settings` 是 `{ tables: ["x"] }`，第 1 条 S(charlie) 的 `settings` 是 `{}`。三种各加载一次，都抛错，`message` 里有 `connector_failed`，位置读得出 `systems`、`0`（`checkSettings` 抛的还读得出 `settings`），同时有第 1 条的 `invalid_shape`，不分大小写没有 `sentinel`；`checkSettings` 抛错的那种，`create` 没被调用。

## 开放问题
（无）

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
- 2026-12-05 · 接口第 3 节、验收 7 · 独立评审：验收 7 多守两处（`settings` 不是对象、不收设置的连接器），写明 `reason` 乱写时按 `invalid_shape` 报、连接器抛错不由加载函数接（都是收紧或澄清） · 见 log.md 评审记录
- 2026-12-05 · 接口第 3 节、规矩、验收 11 · 新增机制，owner 点名「加载函数接住连接器的错」：连接器的函数抛错时报 `connector_failed`、不带错误原文，取代上一行里「加载函数不接」的写法；同时写明 `path` 只放键名和下标、`checkSettings` 返回的东西处理时出错也按抛错算（澄清） · 见 log.md 第 2、3 轮评审
