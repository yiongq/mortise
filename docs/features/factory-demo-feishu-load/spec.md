# factory-demo-feishu-load（演示数据装进飞书）

Status: ready
Approved: ready · 2026-12-06 · 「factory-demo-feishu-load 改 ready」 · owner 和主会话的对话，由主会话转达
Tier: heavy — 装载脚本要拿飞书应用的密钥，要给应用加建表和删行的权限，建表、批量写、删行几个飞书接口要先实测
Phase: 1

## 给你看的一页
做什么：写一个能重跑的装载脚本，把 `demo-data/factory/` 的 9 张表装进你新建的飞书多维表格「Mortise 演示封测厂」，让晨报和保养工单两个技能能经 Mortise 从真的飞书里读到这批数据。脚本直接调飞书（不经 Mortise 的写工具，那样要审批几百次），用「Mortise」这个应用的身份。
你会看到：
- 一条命令 `pnpm demo-data:feishu`，带四个子命令：`load` 装、`verify` 核对、`clean` 清、`config` 生成本机配置；`load --dry-run` 只看不写。
- 跑一次 `load`：表格里出现 9 张数据表（表名、列名和 CSV 一样，列说明是中文叫法），共 429 行；日期和时刻是飞书日期列，数量是数字列，维修工单的类型和状态是单选列，其余是文本列。
- 再跑一次 `load`：一行都不写。有人改了、删了、复制了演示行，或者加了空行，再跑就恢复成和 CSV 一样，没问题的行不动。
- `verify` 用 Mortise 飞书连接器自己的读法把 9 张表读回来，和 CSV 逐格比；不一样就报是哪张表哪一行。
- `clean` 删掉演示行，表和列留着，编号不变；`clean --rows skill` 只删保养工单技能真跑时写进去的行。
- `config` 照仓库里的配置样例填上真实的表格编号，写成一份只在本机的系统配置文件。
不做：
- 不装 `demo-data/factory-answers/`，脚本碰不到它。
- 不建多维表格本身、不删数据表、不改列、不更新行（只新增和删除）；不碰这 9 个表名以外的表。
- 不改 Mortise 的核心、服务入口和连接器；不做定时同步。
- 不把真实编号写进仓库；仓库里的配置样例保持占位符。
代价和已知限制：
- 「Mortise」应用多了建数据表、列出数据表、删除记录三项权限，从此 Mortise 服务用的那个密钥也能建表、删行。连接器代码不调这些接口，但拿到密钥的人能；数据是生成的，删了重跑就恢复。
- 你要先在飞书里手动做三件事：新建表格、把应用加成文档应用、在开发者后台加三项权限。步骤写进运维手册。
- 脚本只认行里的出处列：`synthetic/` 开头的是演示行，`mortise/` 开头的是技能写的行，全空的是空行；其它行一概不动，`load` 和 `verify` 会因为它们报不一致，要你手删。表格的协作者要是把自己的行的出处写成这两种开头，会被当成演示行或技能行删掉；他本来就能改这张表，不防。
- 改过的行是删掉再新增，飞书的记录编号会变；行在飞书里的先后顺序不保证和 CSV 一样。
- 装一次约 60 次飞书调用，重跑约 40 次，占月调用量（免费版文档写每月 1 万次）；脚本一次运行最多发 200 个请求。
- 表格的时区要是东八区、没有夏令时的（上海、新加坡都行；你建的这个显示的是新加坡）：日期按上海那天零点存，表格时区不同的话界面显示和按天筛选会偏。脚本不检查表格时区。
- Mortise 正在往同一个表格写的时候跑脚本可能撞并发冲突，脚本会重试几次，还不行就停；重跑即可。
- 维修工单表的类型、状态是单选列，所以配置样例里这两列要写成单选（保养工单 spec 已这么定）；晨报实现的样例现在写的是文本，不改的话主管读这张表会报错。这份的实施里顺手改。
- 表格不要开「高级权限」：开了而应用不是「可管理」时，飞书的查询会成功但返回空，脚本会以为表是空的再装一遍。
- 表格编号填成了别的表格：脚本不会删那里的东西，但会在那里建 9 张表、写 429 行，而且脚本删不了表，要你手删。所以先跑 `--dry-run` 看一眼。那个表格里恰好有 9 张同名同列的表时，脚本分不出来。
- 能读这台机器环境变量的人、拿到密钥的人不防：他们本来就能直接调飞书，出了事靠在开发者后台重置密钥和重跑装载恢复。
要你定的：4 张卡，都标了推荐，你 2026-12-06 都选了 A，选的都不难退（装到你新建的表格、同一个应用加三项权限、真实编号不进仓库、脚本能删行），档位 heavy 也确认了。agent 自定了 13 项，见 decisions.md，批 ready 时一并看。
怎么算做完：
1. 对着空表格先看后装：`--dry-run` 一行不写；`load` 建出 9 张表，列和每一格的值都对（验收 1、2）
2. 重跑不重复，改坏了能恢复，中途断了再跑也收敛（验收 3、4、8）
3. 不是脚本的行不碰；`clean` 只清该清的，表和编号留着（验收 5、6）
4. 表格里同名表的列对不上时，一行都不写就停（验收 7）
5. 飞书忙时重试有上限，请求一个一个发，总数有上限（验收 9）
6. 密钥和令牌只发给飞书那两个地址，不进输出；答案目录装不进去（验收 10、13）
7. `verify` 走连接器的读法核对；`config` 生成的配置能被 Mortise 读入（验收 11、12）
8. 两份技能 spec 要的表和列都有，类型和配置样例一致（验收 14）
9. 对真的飞书表格装一遍、核对通过、重跑零写入，你打开表格看一眼（验收 15）

## 外部依据
见 evidence.md：建表能一次带全部列、没有防重参数（E1）；四种列的类型和格式（E2）；批量新增和写入值的格式（E3）；批量删除（E4）；查询翻页（E5）；要加的三项应用权限和表格的文档权限（E6）；并发写冲突和重试（E7）；容量上限（E8）；知识库里的表格（E9）；本仓库连接器按配置的类型严格翻单元格（E10）。探针 P1 到 P3 的结果也在那里。
两份技能 spec 对这次装载的要求：morning-brief「接口」第 2 节「飞书那边要守的约定」和验收 8 的日期写法；maintenance-workorder「接口」第 2 节对 `maintenance_work_orders` 的要求。表和列的定义：factory-demo-data「接口」的「表和列」。

## 接口

### 1. 命令
实现位置：`scripts/factory-demo-data/feishu-load.ts` → `runFeishuLoad`

```ts
// scripts/factory-demo-data/feishu-load.ts
export interface FeishuLoadIo {
  env: NodeJS.ProcessEnv; // 只取 FEISHU_APP_ID、FEISHU_APP_SECRET
  fetch?: typeof fetch; // 不给就用全局的；测试用它换成假的飞书
  sleep?: (ms: number) => Promise<void>; // 重试前的等待；测试里换成不等
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}
/** 返回退出码。不调 process.exit，不读 argv 和 io 以外的输入（--data、--template 指的文件除外）。 */
export function runFeishuLoad(argv: readonly string[], io: FeishuLoadIo): Promise<number>;
```

```text
pnpm demo-data:feishu load   --app-token <编号> [--data <目录>] [--dry-run]
pnpm demo-data:feishu verify --app-token <编号> [--data <目录>]
pnpm demo-data:feishu clean  --app-token <编号> [--rows synthetic|skill] [--dry-run]
pnpm demo-data:feishu config --app-token <编号> --template <文件> --out <文件>
环境变量：FEISHU_APP_ID（匹配 ^cli_[a-z0-9]{8,32}$）、FEISHU_APP_SECRET，两个都必填
--app-token  目标多维表格的编号，匹配 ^[A-Za-z0-9]{8,64}$；表格在知识库里时填地址栏里的节点编号就行（探针 P1）
--data       默认是仓库根的 demo-data/factory，在哪个目录下跑都一样
--rows       默认 synthetic
退出码：0 成功；2 用法错误；10 缺环境变量或格式不对；11 表格里的表或列对不上；12 飞书不认凭据或没权限；
        13 飞书的其它失败（含重试用完、月调用量用完）；14 核对不一致；15 请求数超过上限
```

- 先查参数和环境变量，不合要求就退出，一个请求都不发。子命令、选项不认识，或缺必填选项，退出码 2。
- `package.json` 加一条 `"demo-data:feishu": "node --import tsx scripts/factory-demo-data/feishu-load.ts"`。
- 标准输出只有一个 JSON 对象（第 6 节），标准错误每行一句进度或原因。两处都不出现密钥、令牌、飞书应答里的 `msg`。

### 2. 表和列
脚本里写死一张清单：9 个表名，每张表的列名、列序和类型。表名和列名、列序就是 `demo-data/factory/` 同名 CSV 的表头（含 `site`、`source_ref`）。`--data` 目录里只读这 9 个 `<表名>.csv`，别的文件不读；缺哪个、表头和清单不一致，退出码 2。

| 类型 | 哪些列 | 飞书里建成 | 写进去的值 |
|---|---|---|---|
| 日期 | `commissioned_date`、`due_date`、`plan_date`、`production_day`（两张表）、`opened_date`、`closed_date`、`last_done_date` | 日期列，格式 `yyyy/MM/dd` | 工厂时区那天零点的毫秒数 |
| 时刻 | `started_at`、`ended_at` | 日期列，格式 `yyyy-MM-dd HH:mm` | 那一刻的毫秒数 |
| 整数 | `qty_ordered`、`planned_qty`、`qty_good`、`qty_scrap`、`duration_minutes`、`interval_days` | 数字列，格式 `0` | 数字 |
| 小数 | `std_cost` | 数字列，格式 `0.0000` | 数字 |
| 单选 | `maintenance_work_orders` 的 `type`〔故障维修、计划保养〕和 `status`〔待处理、处理中、已完成〕 | 单选列，选项按这个顺序 | 选项名 |
| 文本 | 其余所有列（别的表的 `status`、`shift`、`line` 等也是文本） | 文本列 | 字符串 |

- 工厂时区取 `--data` 里 `site_profile.csv` 那一行的 `timezone`；不是合法的 IANA 时区名，退出码 2。
- CSV 里的空格子不写这一列（飞书里就是空）。CSV 的值翻不成该列的类型（日期不是 `YYYY-MM-DD`、时刻不带偏移或秒不是 `00`、数字不是十进制数字、单选不在选项里），退出码 2，一个请求都不发。
- 每列的说明写 factory-demo-data「表和列」里这一列的中文叫法（如 `asset_id` 写「设备编号」），只在建表时写。
- 飞书里的表名等于清单里的表名（如 `assets`），脚本按表名认表。

### 3. 行的归类
对清单里的每张表，把飞书里的每一行归成四类，从上往下判，先中哪类算哪类。读行时不带 `field_names`，飞书返回所有列：

| 类 | 判定 | `load` | `clean` |
|---|---|---|---|
| 演示行 | `source_ref` 以 `synthetic/` 开头 | 让它们正好等于 CSV | `--rows synthetic` 时全删 |
| 技能行 | `source_ref` 以 `mortise/` 开头（保养工单技能写的） | 不动 | `--rows skill` 时全删 |
| 空行 | 飞书返回的这一行一格都没有值（清单外的列也算） | 删 | `--rows synthetic` 时删 |
| 其它行 | 以上都不是 | 不动 | 不动 |

「等于 CSV」：CSV 的每一行在飞书里正好有一条演示行，`source_ref` 相同，清单里每一列按第 2 节翻出来的值都相等（空对空）；此外没有别的演示行。

### 4. `load` 怎么做
1. 读：列出数据表（翻页读完）；对清单里已存在的表列出字段（翻页读完）、翻页读完所有行（一页 500）。这一步不写。
2. 查：已存在的表缺清单里的列、列的飞书类型和第 2 节不同、单选列缺选项，任何一张不合就整体退出，退出码 11，不写任何东西。表里多出来的列不管，单选多出来的选项不管。
3. 建：清单里没有的表，按清单顺序各建一次，建表请求一次带上全部列（第一列 `site` 是索引列）。同名表已存在就不建。每建完一张，照第 1 步读一次它的行（新表可能自带空行）。
4. 修：逐表。先删空行、`source_ref` 不在 CSV 里的演示行、值和 CSV 不等的演示行、同一个 `source_ref` 多出来的演示行（值和 CSV 相等的里面留 `record_id` 字典序最小的一条）；再把飞书里没有的 CSV 行按 CSV 的行序批量新增。删除一批最多 500 条，新增一批最多 500 条。没有要改的表不发写请求。
5. 核：照 `verify` 再读一遍，一致才退出码 0；表里有其它行时这一步报 `other_rows`（只在清单外的列有值的行报 `blank_rows`）、退出码 14，演示行照样已经装好。

`--dry-run`：做第 1、2 步，把第 3、4 步打算做的事算出来写进输出（打算建的表 `created` 为真、`table_id` 为 null），不发任何写请求。
中途失败（任何一步）：以对应的退出码退出，不回滚。再跑一次从第 1 步重新来，结果一样收敛到「等于 CSV」。

### 5. `verify`、`clean`、`config`
- `verify`：列出数据表拿到 9 个编号，照清单拼出飞书连接器的设置（`tenantId` 写 `factory-demo`，每张表 `limit` 500），用 `packages/connectors/src/feishu.ts` → `createFeishuConnector` 的查询工具各读一次（`execute` 的参数：工具名 `feishu_<表名>_search`、`args` 是 `{ limit: 500 }`、调用者是 `{ tenantId: "factory-demo", userId: "factory-demo-load", role: "loader", via: "script" }`、`tx` 是一个一被调用就抛错的占位），把读到的值和 CSV 按第 2 节比。
  - 怎么读：经连接器的读用连接器自己的令牌、时限和「读不重试」，不走第 6 节的重试；交给连接器的 `fetch` 就是脚本自己那个，所以照样计入请求数、不跟重定向，脚本等一张表读完再读下一张。
  - 分不出的行：连接器只读清单里的列，所以这里看到的「清单里的列全空」的行可能是空行，也可能是只在清单外的列有值的其它行，分不出来，统一报 `blank_rows`，在输出的 `rows` 里计进 `empty`。一张表同时有其它行和这种行时，`problem` 报 `other_rows`。
  - 结果：9 张表都没有其它行、没有 `blank_rows`、演示行等于 CSV，退出码 0；技能行只计数，不算不一致。缺表、连接器抛错（不管哪种，含 `feishu_too_many_rows`、`feishu_bad_value`、`feishu_forbidden`、`feishu_busy`）、有任何差异，退出码 14，输出里写明表名、原因词和有差异的 `source_ref`（只列 CSV 里有的，最多 20 个；别的只计数）。
- `clean`：做 `load` 的第 1、2 步，然后按第 3 节删行。不建表、不删表，删完不核对，退出码 0；留下的技能行、其它行只在输出的 `rows` 里计数。`--dry-run` 只算不删。
- `config`：读 `--template`（一份系统配置文件，形状照 systems-config「接口」），找到 `connector` 为 `feishu` 的那一条，把 `settings.appId` 换成 `FEISHU_APP_ID`，每张表的 `appToken` 换成 `--app-token`，`tableId` 换成飞书里同名表的编号，别的一个字节的语义都不改（JSON 重新排版可以），写到 `--out`。模板里有清单外的表名、飞书里缺模板里的某张表，退出码 11，不写文件。`--out` 和 `--template` 是同一个文件，或 `--out` 已存在，退出码 2。只发令牌和列出数据表两种请求。运维手册建议 `--out` 放 `.sdd/local/`（不进 git）。

### 6. 请求、重试和输出
- 只发这几种请求，地址写死，都带 `redirect: "error"`，一次只有一个请求在路上：

```text
POST   https://accounts.feishu.cn/oauth/v3/token                                          换令牌：脚本一次，连接器（verify）一次
GET    https://open.feishu.cn/open-apis/bitable/v1/apps/<appToken>/tables                  列出数据表
POST   https://open.feishu.cn/open-apis/bitable/v1/apps/<appToken>/tables                  建数据表
GET    .../apps/<appToken>/tables/<tableId>/fields                                         列出字段
POST   .../apps/<appToken>/tables/<tableId>/records/search?page_size=500[&page_token=…]    读行
POST   .../apps/<appToken>/tables/<tableId>/records/batch_create                           批量新增
POST   .../apps/<appToken>/tables/<tableId>/records/batch_delete                           批量删除
```

- 飞书返回的 `table_id` 不匹配 `^tbl[A-Za-z0-9]{8,32}$`、`record_id` 不匹配 `^rec[A-Za-z0-9]{6,40}$` 时，按「其它 `code`」处理，不拿它拼地址、不放进请求体；`page_token` 编码后再拼进地址。列出数据表、列出字段一页 100 并翻页。
- 判成败只看响应体的 `code`。`code` 是 99991400、1254290、1254291、1254607、1255040，或读不出 `code` 且 HTTP 是 429 或 5xx，或超时、连不上：等一会重发同一个请求，最多重发 5 次，等待依次是 1、2、4、8、16 秒；还不行，退出码 13。99991403（月调用量用完）不重试，退出码 13。99991663、99991672、1254302、1254304：退出码 12。换令牌的请求超时、连不上或 HTTP 是 5xx 时照上面重发，重发用完同样是退出码 13；其余换不到令牌的情形退出码 12。其它 `code`：退出码 13。单个请求时限 15 秒。
- 输出里的 `deleted` 是飞书确认删掉的条数；一批删除其实删成了但应答超时、重发时飞书回空，这批就计成 0，所以它可能比实际少，不影响结果。
- 批量新增超时后重发前不用特别处理：下一次 `load` 按 `source_ref` 认行，多出来的会被删掉。
- 一次运行发出的请求（含重发）超过 200 个，停下，退出码 15。
- 标准输出的 JSON：

```text
{ "command", "dry_run": bool, "requests": 发出的请求数,
  "tables": { "<表名>": { "table_id": 编号或 null, "created": bool,
      "rows": { "synthetic", "skill", "empty", "other" },      这次运行开始时读到的各类行数（verify 是连接器读到的）
      "added": 新增条数, "deleted": 删除条数,                   dry-run 时是打算做的条数；真删时数应答里 deleted 为真的
      "problem"?: 原因词, "refs"?: [有差异的 source_ref] } },
  "result": "ok" | "schema_mismatch" | "mismatch" | "feishu_forbidden" | "feishu_failed" | "budget_exceeded" }
```

`problem` 的原因词：`missing_table`、`missing_column`、`wrong_type`、`missing_option`、`rows_differ`、`other_rows`、`blank_rows`，或连接器抛出的原因词。

### 迁移和回退
不动 Mortise 的代码、数据库和环境变量；`FEISHU_APP_ID` 只有这个脚本读。要更新的文档：`docs/ops/runbook.md` 加「装演示数据」一节（飞书里的三步、命令、清理），`docs/reference/feishu.md` 加探针核到的行，`package.json` 加命令。回退：`clean` 清掉演示行，或者你在飞书里直接删掉整个表格；应用上加的三项权限在开发者后台去掉。上线不算这份的完成条件。

## 一直要成立的规矩
- `FEISHU_APP_SECRET` 的值只出现在发往 `https://accounts.feishu.cn/oauth/v3/token` 的请求里；令牌只出现在发往 `https://open.feishu.cn/open-apis/bitable/v1/apps/<--app-token 的值>/tables` 开头的地址的 `Authorization` 头里。两者都不出现在标准输出、标准错误和 `config` 写的文件里。
- 脚本发出的每个请求都是第 6 节那七种之一；没有删数据表、改列、更新行的请求。
- `--dry-run`、`verify`、`config` 不发建表、批量新增、批量删除请求。
- 批量删除请求里的每个 `record_id`，都是这次运行在同一张表里读到的演示行或空行（`clean --rows skill` 时是技能行）；其它行的 `record_id` 从不出现在删除请求里。
- 写请求只发给清单里 9 个表名对应的表；表格里别的表不读行、不写。
- `load` 退出码 0 时，9 张表的演示行等于 CSV，没有空行、没有其它行。
- 对一个已经等于 CSV 而且没有空行的表格跑 `load`，不发任何写请求。
- 同一时刻最多一个请求在路上；一次运行的请求数不超过 200。
- 脚本的源码（`scripts/factory-demo-data/feishu-load.ts` 和它引入的 `scripts/` 下的文件）里不出现 `factory-answers`；`--data` 目录里只按清单里的 9 个文件名打开文件。
- 仓库里任何文件都不出现演示表格的真实编号：log.md、evidence.md 里的命令和输出，表格编号、数据表编号、记录编号一律换成 `<…>`（没自动化，靠评审）。

规矩没有单独的用例，由验收守着，从上往下依次是：验收 10、12；验收的公共收尾；验收 1、6、11、12；验收 5、7；公共收尾；验收 2、4；验收 3；验收 9；验收 13；最后一条靠评审。

## 防谁和怎么定级
- 保护什么：飞书应用的密钥和令牌，怕泄漏；表格里不是脚本装的行、别的表，怕被删；答案目录，怕被装进技能看得到的地方。
- 边界：操作的人（可信，有密钥）到脚本；脚本到飞书（应答当不可信的数据：只取编号、列定义和单元格的值，`msg` 不带出来）；表格里的内容（别人能改）到脚本的删除决定，只按 `source_ref` 的前缀和「全空」判。
- 防谁：敲错参数的操作者（表格编号填成别的表格、`--out` 指到样例上）；表格的协作者往表里加了自己的行；飞书应答里的地址和文字（不跟重定向、不打印）。
- 不防什么（每条都写进了「代价和已知限制」）：能读这台机器环境变量的人、有密钥的人直接调飞书（他们已经有全部权限；出事靠重置密钥、重跑装载）；表格协作者把自己的行的出处列写成 `synthetic/` 或 `mortise/` 开头，会被当成演示行或技能行删掉（他本来就能改这张表，行是他自己的，他自己兜底）；表格编号填成别的表格时在那里建表写行（不删那里的东西，owner 手删建出来的表；先跑 `--dry-run`）；填错的表格里恰好有 9 个同名、同列的表（那基本就是另一份演示表格，重跑装载恢复）。
- 资源预算：一次运行最多 200 个请求、单个请求 15 秒、重发最多 5 次；一批最多 500 行；一个请求在路上。
- 定级表：
  - blocker：密钥或令牌出现在输出、文件里，或发到写死的地址之外；删了其它行、清单外的表里的行；`--dry-run`、`verify`、`config` 发了写请求；答案目录的内容进了飞书。
  - major：重跑写出重复行或不收敛；列对不上时仍然写了；`load` 报成功但表和 CSV 不一致；`verify` 该报不一致时报了一致；重试没有上限或并发发了请求；违反任一条验收或规矩；验收写得测不出它要守的行为。
  - 建议：输出的措辞、进度信息、列说明的文字。

## 验收标准
测试用例名带「factory-demo-feishu-load 验收 N」。验收 1 到 14 用假的飞书：一个记在内存里的多维表格，实现第 6 节那六种业务请求和换令牌，行为照 evidence.md 的探针校准，文件头写明它复现了真飞书的哪几条行为。
- 起点：除非另说，数据用 `demo-data/factory/`，开始时表格里一张清单内的表都没有，但有一张清单外的表 `notes`，里面有 2 行。
- 公共收尾，每条验收结束时都要成立：假飞书没收到第 6 节七种以外的请求；`notes` 的行没被读过、没被删、没被加。
- 说法：「写请求」指建表、批量新增、批量删除。没写子命令的情形都用 `load` 跑。
- 新表的空行：假飞书新建的表自带几行空行可以配，默认 0 行；验收 2、8 另用自带 3 行的再跑一遍，结果相同，只是那几张表的 `deleted` 各多 3。
- 故障怎么造：测试经 `runFeishuLoad`的 `io` 换掉 `fetch` 和 `sleep`：「超时」是假 `fetch` 抛 `TimeoutError`，15 秒的时限本身不写用例；「回重定向」是假 `fetch` 见到 `redirect: "error"` 就抛 `TypeError`（和 Node 一样），没带就去请求那个地址。


1. `load --dry-run`：退出码 0；假飞书收到 0 个写请求；输出里 9 张表都是 `created: true`、`table_id: null`，`added` 分别等于各 CSV 的行数，合计 429。
2. `load`：退出码 0。假飞书里正好多出 9 张表，表名是清单里的 9 个；每张表的列名、列序等于 CSV 表头，类型、格式、单选选项和顺序照第 2 节，每列有非空的说明；每张表的行数等于 CSV 行数；逐格的值照第 2 节（抽查写死：`assets` 的 `commissioned_date` 为 `2021-03-18` 的格子是 1615996800000；`downtime_events` 第 1 行的 `started_at` 是 1793059920000；`parts` 第 1 行的 `std_cost` 是数字 0.0862；CSV 里空的格子在飞书里没有值）。新增请求里每批的行序等于 CSV 的行序。输出的 `result` 是 `ok`。
3. 接着再跑一次 `load`：退出码 0，假飞书收到 0 个写请求，每张表 `added`、`deleted` 都是 0。
4. 在验收 2 之后把假飞书改坏：`downtime_events` 改一行的 `reason_text`；`plan` 删一行；`production_output` 把一行原样复制一份；`assets` 加两行全空的；`parts` 加一行 `source_ref` 是 `synthetic/parts/99` 的。再跑 `load`：退出码 0；之后各表等于 CSV、没有空行；没被改坏的行 `record_id` 都没变（被复制的那一对除外，它们留下一条）；`downtime_events` 的 `deleted`、`added` 各是 1，`plan` 是 0 和 1，`production_output` 是 1 和 0，`assets` 是 2 和 0，`parts` 是 1 和 0。
5. 在验收 2 之后往 `maintenance_work_orders` 加一行 `source_ref` 为 `mortise/abc` 的、一行 `source_ref` 为空但 `asset_id` 有值的。`load`、`clean`、`clean --rows skill` 各自单独跑（每次从这个状态开始）：`load` 退出码 14（`maintenance_work_orders` 的 `problem` 是 `other_rows`），两行都在、演示行等于 CSV；`clean` 退出码 0，之后两行都在、演示行没了；`clean --rows skill` 退出码 0，之后只少了 `mortise/abc` 那一行，演示行都在。三次的删除请求里都没有第二行的 `record_id`。
6. 在验收 2 之后先跑 `clean --dry-run`：退出码 0，不发写请求，`deleted` 等于各 CSV 的行数。再跑 `clean`：退出码 0；9 张表都还在，列没变，行数都是 0。`clean` 之后再 `load`：等于 CSV，9 个 `table_id` 和 `clean` 之前相同，没有建表请求。
7. 表格里已有一张 `plan` 表，分三种情况各跑一次 `load`：缺 `uom` 列；`planned_qty` 是文本列；`maintenance_work_orders` 已存在且 `status` 的选项少了「处理中」（这一种里 `plan` 不存在）。每次都是退出码 11、0 个写请求（别的表也不建），输出里那张表的 `problem` 分别是 `missing_column`、`wrong_type`、`missing_option`。另一种：在验收 2 之后给 `plan` 加一列「备注」、给 `maintenance_work_orders` 的 `status` 加一个选项，`load` 退出码 0、0 个写请求；再往 `plan` 加一行只有「备注」有值的，`load` 和 `clean` 都不删它（它是其它行），这时 `load` 退出码 14、`plan` 的 `problem` 是 `blank_rows`。
8. 让假飞书在第 N 个写请求上回一个不可重试的错误（N 取 1 到「一次完整 `load` 的写请求数」的每个值，另加一种：对每一个批量新增请求各试一次，它和它的每次重发都写进去了但应答都超时，表里留下 6 份）：这次 `load` 退出码不是 0；紧接着不带故障再跑一次 `load`，退出码 0，各表等于 CSV，没有重复的 `source_ref`。从验收 4 改坏后的状态起，同样把每个 N 试一遍。
9. 都从验收 2 之后的状态跑，故障只放在点名的那个请求上。假飞书对 `plan` 的列出字段请求连回 3 次 1254291 再成功：`load` 退出码 0，那个请求一共发了 4 次，等待依次要了 1、2、4 秒。连回 6 次：退出码 13。同一个请求回 99991403：不重发，退出码 13。回 1254302：退出码 12。整个过程假飞书从没同时收到两个请求。假飞书读 `plan` 的行时每一页都回 0 行并说还有下一页：`load` 退出码 15，发出的请求数不超过 200。这几次失败的运行，标准输出、标准错误里同样找不到密钥、令牌和应答的 `msg`。
10. 凭据：验收 2 那次运行里，密钥只出现在发往令牌地址的请求体里，令牌只出现在地址以 `https://open.feishu.cn/open-apis/bitable/v1/apps/<app-token>/tables` 开头的请求的 `Authorization` 头里；标准输出、标准错误里找不到这两个值，也找不到假飞书在应答的 `msg` 里放的一句话。假飞书对列出数据表的请求回重定向到另一个地址时，那个地址收到 0 个请求，按连不上重发 5 次后退出码 13，输出里同样找不到密钥、令牌和 `msg`。没设 `FEISHU_APP_SECRET`、`FEISHU_APP_ID` 不合格式：退出码 10，0 个请求。`--app-token` 含 `/`、缺 `--app-token`、不认识的子命令：退出码 2，0 个请求。假飞书在列出数据表的应答里给一个 `table_id` 为 `../../im` 的清单内的表：退出码 13，没有任何请求的地址含 `..`。
11. `verify`：验收 2 之后跑，退出码 0，只发了 2 个换令牌、1 个列出数据表和 9 个查询请求（查询请求的请求体带 `field_names`，地址里 `page_size=500`）。改掉 `plan` 一行的 `planned_qty`：退出码 14，`plan` 的 `problem` 是 `rows_differ`，`refs` 正好是那一行的 `source_ref`。往 `production_output` 加到 501 行：退出码 14，`problem` 是 `feishu_too_many_rows`。加一行 `mortise/x`：仍是退出码 0，那张表 `rows.skill` 是 1。加一行 `source_ref` 为 `x/1` 的：退出码 14，`problem` 是 `other_rows`。加一行全空的：退出码 14，`problem` 是 `blank_rows`。少一张表：退出码 14，`problem` 是 `missing_table`。
12. `config`：模板用一份合 systems-config「接口」的系统配置（`feishu` 那一条里有清单里的几张表，编号是占位符，另有 `rbac`）。验收 2 之后跑：退出码 0；假飞书只收到换令牌和列出数据表两种请求；`--out` 的文件交给 `packages/server/src/systems.ts` → `loadSystemsConfig` 不报错；`appId` 等于 `FEISHU_APP_ID`，每张表的 `appToken` 等于 `--app-token`、`tableId` 等于假飞书里同名表的编号；把这三处换回模板的值后，和模板解析出来的对象深度相等；文件里没有密钥，也没有令牌。`--out` 等于 `--template`、`--out` 已存在：退出码 2，文件没被改。模板里有一张 `inventory` 表：退出码 11，不写文件。
13. 答案装不进去：`--data` 指向一个临时目录，里面除 9 个 CSV 外还有 `answers.json` 和 `extra.csv`（内容各带一个独特的标记串）：`load` 照常，假飞书收到的所有请求里都没有这两个标记串；把这两个名字换成目录（一读就报错）再跑，`load` 照常。规矩里说的脚本源码不含 `factory-answers`。少一个 CSV、某个 CSV 的表头多一列、某个日期格子写成 `2026/11/30`：各自退出码 2，0 个请求。
14. 覆盖：清单（测试从 `load --dry-run` 的输出取表名，从验收 2 建出的表取列）的表名集合包含晨报取的 8 张（`site_profile`、`assets`、`parts`、`production_work_orders`、`plan`、`production_output`、`downtime_events`、`maintenance_work_orders`）和保养工单取的 5 张（`site_profile`、`assets`、`downtime_events`、`maintenance_work_orders`、`pm_plans`），表名在测试里写死；清单每张表的列等于 `demo-data/factory/` 同名 CSV 的表头。`skill-packs/manufacturing/examples/systems.json`（晨报实现建的，这份开工时已在 main 上）里 `feishu` 那一条的每张表都在清单里，每列的 `name` 等于 `column`，而且是那张表 CSV 的一个列名（样例可以只接一部分列），`type` 和第 2 节对得上（日期、时刻对 `date`，整数、小数对 `number`，单选对 `select` 且 `options` 内容和顺序相同，文本对 `text`）。
15. （live）（人工）对真的表格「Mortise 演示封测厂」：`load --dry-run`、`load`、`verify`、再一次 `load`，依次退出码 0、0、0、0，最后一次输出里各表 `added`、`deleted` 都是 0；`config` 生成的文件过 `systems-check`。owner 打开表格看：清单里的 9 张表（探针留下的 `zz_probe` 不算）、行数和 CSV 一样；每张表抽 3 格和 CSV 对：日期是上海那一天、显示成 `yyyy/MM/dd`，时刻显示成 `yyyy-MM-dd HH:mm`，整数不带小数、小数 4 位。每次真调飞书前先问 owner；命令和输出原样存在 `.sdd/local/walkthrough/factory-demo-feishu-load/`（不进仓库），log.md 里记打了码的（表格编号、数据表编号、记录编号换成 `<…>`）。

## 开放问题
1. （已定）探针 P1 到 P3 在 2026-12-06 都跑完了，结果都落在「不用改设计」那一支：节点编号能直接建表、写和删，「可编辑」够，接口建的新表不带空行，列序和选项顺序保住，四位小数和秒都存得住，一批里有一个坏值时整批不写，删不存在的行不报错、应答里没有它（evidence.md「探针」）。
2. 晨报实现的配置样例里 `maintenance_work_orders` 的 `type`、`status` 现在是文本。保养工单 spec 第 2 节定了单选；谁先改样例（这份的实施还是保养工单的实施）看哪份先开工，验收 14 会拦住没改的情况。
3. maintenance-workorder「接口」第 2 节写「`appToken`、`tableId` 写演示表格的真实编号」，和你这次定的「真实编号不进仓库」不一致。那份已 ready，那份改不改、怎么改要 owner 点名那份 spec 定，由那份的实施会话提；什么时候定：那份实施开工时。

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
- 2026-12-06 · 修订记录 · 澄清：退出码 2、10 时一个请求都没发，标准输出为空（第 6 节的 `result` 没有对应的词），原因只写标准错误；不改行为要求 · 实施分支
