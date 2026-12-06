# factory-demo-feishu-load · evidence

这里放这份 spec 依赖的飞书事实，和动手前先跑的探针。调研 2026-12-06 做，两个子 agent 分头读飞书官方文档（文档页网址后加 `.md` 取原文）和官方 Go SDK 源码，原始材料在 `research/tables-and-fields.md`、`research/batch-records-and-permissions.md`，下面每条写的是那两份里的节号。连接器那一轮核过的事实不重抄，见 `docs/reference/feishu.md`。

## 事实

### E1 · 建数据表能一次带上全部列，没有防重参数
结论：`POST /open-apis/bitable/v1/apps/:app_token/tables` 的请求体可以带 `table.name` 和 `table.fields`（1 到 300 个）；`fields` 的第一项就是索引列，文本、数字、日期都能当索引列。返回 `table_id`、`default_view_id`、`field_id_list`。表名 1 到 100 个字符，同名返回 1254013。没有 `client_token` 参数。频控 10 次/秒。
一手来源：[新增一个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/create)；`research/tables-and-fields.md` 第 1 节。
核查：2026-12-06 另一个子 agent 自己取原文核过，数字和名字没有被推翻，措辞按它的意见改过；见 log.md「实施 · 2026-12-06」。
什么时候重核：建表请求被拒或返回的结构对不上时。

### E2 · 四种列的类型和格式
结论：文本是 `type` 1，没有属性。数字是 `type` 2，`property.formatter` 的枚举里有 `"0"`（整数）和 `"0.0000"`（四位小数），它是显示格式。单选是 `type` 3，`property.options` 给 `[{name}]`。日期是 `type` 5，`property.date_formatter` 的枚举是 `yyyy/MM/dd`、`yyyy-MM-dd HH:mm`、`MM-dd`、`MM/dd/yyyy`、`dd/MM/yyyy`，没有到秒的（字段指南自己的示例用了枚举外的 `yyyy/MM/dd HH:mm`，枚举可能不全；这份只用枚举里的两个）；值是毫秒时间戳。数字列不指定 `formatter` 时默认是 `"0.0"`。列说明是列一级的 `description: { disable_sync, text }`，建表时可以带；这是写入时的样子，列出字段读回时默认是字符串。列出字段返回 `field_name`、`type`、`property`、`is_primary`。文档没写的：单选选项保不保序、显示格式会不会改存的值、日期的秒保不保留。
一手来源：[字段编辑指南](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/guide)、[列出字段](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-field/list)；`research/tables-and-fields.md` 第 3 节。
核查：同 E1。
什么时候重核：读出的值翻不成配置的类型时。

### E3 · 批量新增一次最多 1,000 条
结论：`POST .../records/batch_create`，请求体 `{ records: [{ fields }] }`，一次最多 1,000 条。文本写字符串，数字写数字，单选写选项名，日期写毫秒时间戳。概述页写批量接口「全部成功或者失败，不存在部分成功」，接口页没写；探针 P2 实测过一次：一批里有一个坏值时整批没写进去（别的失败情形没测）。返回顺序是否等于请求顺序，文档没写（P2 那一次是相同的，不当保证）。单选写一个表里没有的选项名不报错，会自动给表加这个选项。另有查询参数 `ignore_consistency_check`（默认 false），这份不用。有 `client_token` 参数，批量时的行为没实测过。权限 `base:record:create`，50 次/秒。
一手来源：[新增多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_create)；`research/batch-records-and-permissions.md` 第 1 节。
核查：同 E1。
什么时候重核：批量新增返回的条数和请求对不上时。

### E4 · 批量删除一次最多 500 条，没有防重参数
结论：`POST .../records/batch_delete`，请求体 `{ records: ["rec…"] }`，一次最多 500 条，返回每条的 `deleted`。权限 `base:record:delete`，50 次/秒。删一个不存在的编号是整批失败还是只标那一条，文档没有定论：概述页说批量接口没有部分成功，这个接口的应答却有逐条的 `deleted`；错误码表里有 1254043「record_id 不存在」，常见问题把它归在「刚创建完可能因主从延迟找不到」那一类。 探针 P3 实测：不存在的编号不报错，整批 `code` 0，应答的 `records` 里只有真删掉的那几条。
一手来源：[删除多条记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_delete)；`research/batch-records-and-permissions.md` 第 2 节。
核查：同 E1。
什么时候重核：删除报错或删完行还在时。

### E5 · 查询记录能翻页
结论：`page_size`（最大 500）和 `page_token` 都是地址里的查询参数；应答带 `has_more`、`page_token`、`total`。不带视图时的返回顺序文档没写。表格开了高级权限而应用不是「可管理」时，文档写查询「可能出现调用成功但返回数据为空」。
一手来源：[查询记录](https://open.feishu.cn/document/docs/bitable-v1/app-table-record/search)；`research/batch-records-and-permissions.md` 第 4 节。
核查：同 E1。
什么时候重核：翻页读到的总数和 `total` 对不上时。

### E6 · 要加的应用权限和表格的文档权限
结论：建数据表要 `base:table:create`，列出数据表要 `base:table:read`，删除记录要 `base:record:delete`；列出字段的 `base:field:read`、查询的 `base:record:retrieve`、新增的 `base:record:create` 应用已经有（feishu-connector evidence.md 的探针 P2）。新加的三项在 owner 的企业里是不是免审，文档查不到，要在后台看。文档级：建表、写记录、删记录的页面都写要「编辑等文档权限」，最低是不是正好「可编辑」没写明；表格开了高级权限时应用要「可管理」。
一手来源：各接口页的「权限要求」；[如何为应用开通云文档相关资源的权限](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app)；`research/batch-records-and-permissions.md` 第 5、6 节。
核查：同 E1。
什么时候重核：接口返回 99991672 或 1254302 时。

### E7 · 同一个多维表格不能并发写，文档建议加延迟重试
结论：1254291 出现在批量新增、批量删除、建表的错误码表里，写的是「同一个数据表不支持并发调用写接口」；概述页的说法范围更大，建议对一个多维表格同时只发一个写请求。接口之间加 0.5 到 1 秒延迟并重试的建议只写在批量新增（和查询、列出字段）页，建表和批量删除页没写。1254290、1254607、1255040 写的是稍后重试（建表页没列 1255040）。刚建好的资源马上访问可能因主从延迟报找不到，文档建议等几秒重试。
一手来源：[多维表格概述](https://open.feishu.cn/document/server-docs/docs/bitable-v1/bitable-overview)、[多维表格常见问题](https://open.feishu.cn/document/docs/bitable-v1/faq)；`research/batch-records-and-permissions.md` 第 7 节。
核查：同 E1。
什么时候重核：装载时重试用完的次数变多时。

### E8 · 容量够用
结论：一个多维表格里数据表加仪表盘最多 100 个，字段最多 300 个（概述页写在「单一多维表格」的限制下，建表接口的 `fields` 上限也是 300）；基础免费版一张表原有 2,000 行，可免费再领 1.8 万行，接口错误码 1254103 写的上限是 20,000。这次 9 张表、最多 11 列、最大一张 208 行。批量接口按请求计月调用量还是按条数计，文档没写（推断按请求）。
一手来源：[多维表格概述](https://open.feishu.cn/document/server-docs/docs/bitable-v1/bitable-overview)、[多维表格行数扩容](https://www.feishu.cn/hc/zh-CN/articles/389918352455)；`research/tables-and-fields.md` 第 5 节。
核查：同 E1。
什么时候重核：演示数据的表或行数变多一个量级时。

### E9 · 知识库里的多维表格，文档要求先换编号
结论：表格地址以 `/wiki/` 开头时，文档要求先调「获取知识空间节点信息」`obj_type` 为 `bitable` 时拿 `obj_token` 当 `app_token`，要 `wiki:node:read` 一类应用权限，应用还要有那个知识空间节点的阅读权限。连接器那一轮实测过把节点编号直接当 `app_token` 做查询能成（feishu-connector evidence.md 的探针 P4）；这份的探针 P1、P2 实测过列出数据表、建表、批量新增也能成，探针 P3 实测过批量删除也能成。另：用应用身份调「创建多维表格」建出来的表格在应用自己的云空间，人要另加协作者才看得到（这一句是从「创建在云空间根目录」「应用身份只能指定应用创建的文件夹」推出来的，官方页面没有原话；D1 的 C 项因此不选）。
一手来源：[新增一个数据表](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table/create) 的 `app_token` 说明、[获取知识空间节点信息](https://open.feishu.cn/document/server-docs/docs/wiki-v2/space-node/get_node)；`research/tables-and-fields.md` 第 6、7 节。
核查：同 E1。
什么时候重核：用节点编号调接口报表格不存在时。

### E10 · 本仓库：连接器按配置的类型严格翻单元格
结论：`packages/connectors/src/feishu.ts` → `cell`：配置成 `text` 的列，飞书返回的不是分段数组就抛 `feishu_bad_value`；`select` 要字符串，`number` 要数字，`date` 要毫秒数。所以飞书里的列类型必须和系统配置里的 `type` 一致。晨报实现分支（`claude/morning-brief-impl`）的 `skill-packs/manufacturing/examples/systems.json` 里日期、时刻列是 `date`，数量列是 `number`，其余是 `text`，`maintenance_work_orders` 的 `type`、`status` 也是 `text`；maintenance-workorder「接口」第 2 节要求这两列是 `select`。查询工具一次最多 500 行、不翻页，超了抛 `feishu_too_many_rows`。
一手来源：上面写的代码和文件，2026-12-06 读的。
核查：起草的会话直接读的代码，没有另派核查。
什么时候重核：这份 spec 开工时（那时晨报的实现应该已合进 main）。

## 探针
三个探针都要真调飞书、要写表格，跑之前逐个问 owner。前提是 owner 已建好表格「Mortise 演示封测厂」、把应用加成文档应用、加了三项权限。密钥只按 AGENTS.md 写的钥匙串条目取，只传给进程的环境变量。探针在表格里建一张临时表 `zz_probe`，跑完留在那里（脚本没有删表的权限），请 owner 手删。

### P1 · 建表：权限够不够、建出来什么样
做什么：用地址栏里的编号（如果表格在知识库里，就是节点编号）列出数据表；建一张 `zz_probe`，带四列（文本、数字 `0.0000`、单选三个选项、日期 `yyyy-MM-dd HH:mm`），每列带说明；马上列出字段、查询一次行数。
结果是 X 就改什么：
- 节点编号建不了表（报表格不存在）→ spec「接口」第 1 节写明 `--app-token` 要填多维表格自己的编号，运维手册写怎么找到它。
- 应用是「可编辑」时建表被拒 → 运维手册写加文档应用时选「可管理」，「代价和已知限制」加一句。
- 新表自带空行或默认列 → 第 4 节第 3 步已写「每建完一张读一次它的行」，空行在第 4 步删，不用改；在假飞书里照着复现（新表带同样条数的空行），验收 2 的假飞书跟着改。有默认列的话「多出来的列不管」不用改。
- 列序或单选选项顺序和请求不同 → 验收 2 的「列序」「选项顺序」改成按集合比，第 2 节去掉「按这个顺序」。
- 建完马上列字段报找不到 → 这个错误码加进第 6 节的可重试清单。
- 新加的三项权限要管理员审核 → 运维手册写明等待步骤。
实际结果（2026-12-06，对「Mortise 演示封测厂」，表格在知识库里，用的是地址栏里的节点编号；应用是「可编辑」，没开高级权限）：
- 列出数据表：`code` 0，回 1 张表「Table」（表格自带的那张），`has_more` 为 false。节点编号能直接当 `app_token` 用。
- 建 `zz_probe`：`code` 0，约 2.5 秒；应答有 `table_id`、`default_view_id` 和 4 个 `field_id`。「可编辑」够建表，三项权限不用审核、不用另发版。
- 马上列出字段：`code` 0，没有报找不到。4 列的顺序和请求一样，第一列 `is_primary` 为真；`description` 读回是字符串，和写的一样；数字列 `formatter` 是 `0.0000`；日期列 `date_formatter` 是 `yyyy-MM-dd HH:mm`（另带 `auto_fill: false`）；单选 3 个选项顺序和请求一样，`color` 依次 0、1、2。没有多出来的默认列。
- 马上查询：`code` 0，`total` 0。用接口带 `fields` 建的新表不带空行。（界面上新建表格时自带的「Table」有 5 个空行，那是界面建的，不在清单里，脚本不碰。）
- 对照上面的分支：都落在不用改的一支。第 4 节第 3 步「每建完一张读一次它的行」保留，代价是每张新表多一次读；假飞书新表默认 0 行，和验收的公共前提一致。
- 原始输出：本机 `.sdd/local/walkthrough/factory-demo-feishu-load/probe-p1-*.json`（不进仓库）。

### P2 · 批量写再读回：值和顺序
做什么：往 `zz_probe` 批量新增 3 行：小数 0.0862、一个秒不为 0 的时刻、带逗号和换行的文本、一行只填文本列；一行里放一个不合法的值（数字列给字符串）另发一次。然后查询读回，用连接器的读法翻一遍。
结果是 X 就改什么：
- 读回的小数不等于 0.0862（存的值被显示格式取整）→ 数字列存不住四位小数，`std_cost` 改成文本列不行（样例是 `number`）；交 owner 定怎么办，出卡。
- 时刻的秒被抹掉 → 不用改（演示数据的秒都是 0），在 E2 记一笔；第 2 节「秒不是 00 报错」保留。
- 一条不合法时其余两条写进去了（部分成功）→ 第 4 节加一句：批量新增报错后本次运行直接失败，靠重跑收敛（现在的写法已经如此），在假飞书里复现部分成功，验收 8 加这一种。
- 读回的顺序和写入顺序不同 → 不用改（已写明行序不保证）。
- 批量新增后马上查询读不全 → 第 4 节第 5 步的核对前等一等再读，等多久按实测。
实际结果（2026-12-06，写进 `zz_probe`）：
- 批量新增 3 行：`code` 0，约 3.2 秒；应答里 3 行的顺序和请求一样。
- 马上查询：`code` 0，`total` 3，读得全，不用等；顺序和写入一样（只此一次，不当保证）。
- 小数：写 0.0862，读回 0.0862（JSON 数字）。`formatter` 只管显示，不取整存的值。
- 时刻：写 `1795997737000`（秒是 37），读回同一个数，秒没被抹掉。
- 文本：带逗号和换行的原样读回，形状是 `[{"text": …, "type": "text"}]`，连接器的 `cell` 认这个形状；单选读回是字符串，数字和日期读回是数字，都合连接器的读法。
- 只填文本列的那一行：没填的 3 列在读回的 `fields` 里没有这几个键。
- 一批 3 行里第 2 行的数字列给字符串：`code` 1254061（`NumberFieldConvFail`），HTTP 200；之后查询还是 3 行，同批另外两行没写进去。这一种失败是整批不写，E3 已照此改；别的失败情形没测，不推到「一律全成或全败」。1254061 不在可重试清单里，按「其它 `code`」退出码 13，不用改。
- 对照上面的分支：都落在不用改的一支。
- 原始输出：本机 `.sdd/local/walkthrough/factory-demo-feishu-load/probe-p2-*.json`（不进仓库）。

### P3 · 批量删除：不存在的编号怎么回
做什么：删掉 P2 写的 3 行里的 2 行；再发一次同样的删除（两个编号都已不存在）；再发一次一个存在、一个不存在的。
结果是 X 就改什么：
- 含不存在的编号时整批失败 → 第 6 节加一句：批量删除遇到 1254043 时，重新读这张表再算一次要删的行，最多一次；假飞书照此复现。
- 含不存在的编号时成功、只标 `deleted: false` → 不用改。
- 删除要的文档权限高于「可编辑」→ 同 P1 第二条。
实际结果（2026-12-06，删 `zz_probe` 里 P2 写的行，用的还是知识库节点编号，应用是「可编辑」）：
- 删 3 行里的 2 行：`code` 0，约 3.1 秒；应答 `records` 里两条都是 `deleted: true`。马上查询剩 1 行。「可编辑」够删行，节点编号删行也能用。
- 同样的删除再发一次（两个编号都已不存在）：`code` 0，`records` 是空数组，不报错；表里还是 1 行。
- 一个存在、一个不存在：`code` 0，`records` 里只有存在的那一条（`deleted: true`），不存在的那个编号不出现在应答里；表里 0 行。
- 对照上面的分支：不是整批失败，落在「不用改」一支；和预先写的有一点不同：不存在的编号不是标 `deleted: false`，而是应答里直接没有它。所以实际删了几条要数应答里 `deleted: true` 的条数，不能数请求里的编号数；spec 第 6 节输出的 `deleted` 照此写明。
- `zz_probe` 现在是 0 行，表还在。
- 原始输出：本机 `.sdd/local/walkthrough/factory-demo-feishu-load/probe-p3-*.json`（不进仓库）。
