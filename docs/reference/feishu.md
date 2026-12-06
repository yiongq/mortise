# 飞书开放平台：现行的能力表

Mortise 的飞书连接器（`packages/connectors/src/feishu.ts`）依赖的飞书事实。这张表是现行的：实测出新结果、飞书文档变了，就改那一行和核实日期。每条的文档页地址和探针的原始记录在 `docs/features/feishu-connector/evidence.md`，「来源」一列写的是那里的编号（E 是文档，P 是实测）；编号前写了 `load` 的，指 `docs/features/factory-demo-feishu-load/evidence.md`。

依赖这些事实的 spec：feishu-connector、factory-demo-feishu-load。

| 能力 | 现状 | 核实日期 | 来源 | 什么时候重核 |
|---|---|---|---|---|
| 换应用令牌 | `POST https://accounts.feishu.cn/oauth/v3/token`，表单格式带 `grant_type=client_credentials`、`client_id`、`client_secret`；成功返回 `code` 0、`access_token`、`expires_in`（实测 7200 秒）。每次换都发一个新令牌。旧接口还能用，文档标了不推荐，没公布停用日期 | 2026-12-05 | E1、E2、P1 | 换令牌开始失败，或文档公布旧接口停用日期时 |
| 权限 | 查询记录要 `base:record:retrieve`，新增记录要 `base:record:create`；这两项在 owner 的企业里实测是免审权限，勾上立刻生效；哪些权限算免审由各企业的管理员配置 | 2026-12-05 | E3、E7、P2 | 给应用加新能力时 |
| 发版 | 没发过版的自建应用可能调不通接口。可用范围只含所有者和 5 名以内成员时发版免审核 | 2026-12-05 | E3、P2 | 扩大应用可用范围时 |
| 表格协作者 | 用应用身份调，应用必须是那张多维表格的所有者或协作者；在表格的「… > 更多 > 添加文档应用」里加，新增记录要「可编辑」 | 2026-12-05 | E6、P2 | 接新的多维表格时 |
| 知识库里的多维表格 | 地址栏 `/wiki/` 后面的节点编号可以直接当 `app_token` 用。实测能用，文档没写 | 2026-12-05 | P4 | 查询或新增报表格不存在时 |
| 查询记录 | `POST .../records/search`，`page_size` 写在地址里，最大 500，文档写的默认值是 20；写进请求体会不会被忽略还没实测，要等连接器真调飞书那次走查。文本格子返回分段的数组，数字是数字，单选是选项名，日期是毫秒数，空格子不带键；全空的行也算一行 | 2026-12-05 | E5、P4 | 读出的值翻不成配置的类型时 |
| 查询的筛选 | `is`、`isLess`、`isGreater` 配 `["ExactDate", "<毫秒数>"]` 按表格时区的「天」比较；`isGreater` 是严格晚于那天零点：零点以后的行都算，只漏掉零点整的行，所以「从某天起」要写成 `is` 或 `isGreater`。直接条件和嵌套的「或」可以一起用 | 2026-12-05 | P3、P5 | 日期条件的结果和表里对不上时 |
| 新增记录 | `POST .../records?client_token=<UUID>`。日期只收毫秒时间戳，不收日期字符串。单选列写一个没有的选项，飞书会自动给表格加这个选项 | 2026-12-05 | E4、P3 | — |
| 新增的防重 | 同一个 `client_token` 重发：0 到 3 分钟返回原来那条记录；7 分钟到 1 小时返回 HTTP 403、`code` 1254608，不带记录编号。都没写出第二行。紧接着重发时请求体的键序不影响，7 分钟以后的键序没测过。它一共管多久文档没写，1 小时以后没测过 | 2026-12-05 | E4、P3、P5 | 发件箱的重试时限要放宽到 1 小时以上之前 |
| 建数据表 | `POST .../apps/<app_token>/tables`，请求体 `table.name` 加 `table.fields`（一次可带全部列，第一列是索引列），返回 `table_id`；同名返回 1254013；没有防重参数。要 `base:table:create` 和表格「可编辑」。接口建的新表列序、单选选项顺序和请求一样，没有默认列，没有空行（界面新建表格自带的那张有 5 个空行）；建完马上列字段、查询都不报找不到 | 2026-12-06 | load E1、P1 | 建表被拒或建出的列对不上时 |
| 列出数据表、列出字段 | `GET .../tables`、`GET .../tables/<table_id>/fields`，`page_size` 最大 100、翻页。列字段返回 `field_name`、`type`（文本 1、数字 2、单选 3、日期 5）、`property`、`is_primary`；列说明读回是字符串。列出数据表要 `base:table:read` | 2026-12-06 | load E2、E6、P1 | — |
| 列的格式 | 数字列的 `formatter`（`0`、`0.0000`）只管显示，存的值不取整：写 0.0862 读回 0.0862。日期列的 `date_formatter` 只有 `yyyy/MM/dd`、`yyyy-MM-dd HH:mm` 等几种，没有到秒的，但存的毫秒数保留秒 | 2026-12-06 | load E2、P2 | 读出的值和写的不一样时 |
| 批量新增 | `POST .../records/batch_create`，一次最多 1,000 条；一批里有一个值类型不对（数字列给字符串）时整批不写，返回 1254061。应答里记录的顺序和请求一样（只测过一次，不当保证） | 2026-12-06 | load E3、P2 | 新增的条数和请求对不上时 |
| 批量删除 | `POST .../records/batch_delete`，一次最多 500 条，要 `base:record:delete`。不存在的编号不报错，应答里没有它，只列真删掉的（`deleted: true`）；没有防重参数 | 2026-12-06 | load E4、P3 | 删除报错或删完行还在时 |
| 高级权限 | 表格开了高级权限而应用不是「可管理」时，查询可能成功但返回空（文档原话，没实测） | 2026-12-06 | load E5 | 查询返回空而表里有行时 |
| 并发写 | 同一个多维表格不支持并发写，冲突返回 1254291 | 2026-12-04 | E8 | — |
| 判成败 | 看响应体的 `code`，不看 HTTP 状态码：业务失败大多是 HTTP 200。每个响应带追踪号响应头 `x-tt-logid` | 2026-12-05 | E9、P4 | — |
| 频控 | 超频返回 99991400（HTTP 429）；新增 50 次/秒，查询 20 次/秒 | 2026-12-04 | E11 | — |
| 月调用量 | 企业下所有自建应用合计有月上限，超了返回 99991403（HTTP 429）。上限是多少文档前后不一致（1 万次或限时 100 万次），管理后台显示的数还没查 | 2026-12-04 | E10 | owner 在管理后台查到数以后 |
| 行数上限 | 基础免费版一张表 2,000 行，限时可领到 2 万；超了报 1254103 | 2026-12-04 | E14 | 演示数据要装进飞书之前 |
| 三方审批定义 | `POST .../approval/v4/external_approvals`，按请求里的自定义 `approval_code` 匹配，匹配到就更新，返回飞书给的编号；传返回的编号反而新建一个。可见人按人设要通讯录权限，设成 NONE 不要。基础免费版能用 | 2026-12-06 | feishu-approval E2、P1、P3 | 建定义或更新回调地址失败时 |
| 三方审批实例 | `POST .../approval/v4/external_instances`，UPDATE 模式下 `update_time` 比上次小的同步被丢掉；TERMINATED 让待办消失；同步不发提醒；响应只是回显，要确认用 `.../external_instances/check` | 2026-12-06 | feishu-approval E3、E6、P2 | 待办状态和 Mortise 对不上时 |
| 审批机器人消息 | `POST .../approval/v1/message/send`，模板 1028；`uuid` 1 小时内只发一次、不看收件人；快捷操作要带 `next_status` 卡片才会更新；摘要按 Markdown 渲染，裸网址会变链接 | 2026-12-06 | feishu-approval E5、P3、P4 | 卡片不更新或显示乱时 |
| 快捷审批回调 | 回调体是 `{"encrypt": ...}`，AES-256-CBC、密钥是回调密钥的 SHA-256、密文前 16 字节是 IV，口令在里面，没有时间戳和签名；卡片形状只有 `action_type`、`user_id`、`message_id`（超过 2^53 的数字）、`action_context`、`token`，待办形状另有 `approval_code`、`instance_id`、`task_id`；`action_context` 200 字符内原样带回；回 200 加 `{"code":0}` 算成功 | 2026-12-06 | feishu-approval E4、P3 | 回调验不过或卡片报错时 |
| 官方 Node SDK | `@larksuiteoapi/node-sdk`（MIT）默认还在调旧的令牌接口；Mortise 不用它，直接用 Node 自带的 `fetch` | 2026-12-04 | E15 | 要用 SDK 才有的能力时 |

## 修订
- 2026-12-05 · 建立 · 飞书连接器实现时从 evidence.md 抄出现行的事实 · feishu-connector
- 2026-12-06 · 加三方审批四行 · feishu-approval 实现时从 evidence.md 抄出 · feishu-approval
- 2026-12-05 · 权限、查询记录、查询的筛选、新增的防重四行 · 独立评审指出一处写反（`isGreater`）、三处说过头，照 evidence.md 改回 · feishu-connector
- 2026-12-06 · 加建数据表、列出数据表和字段、列的格式、批量新增、批量删除、高级权限六行 · 演示数据装进飞书时实测 · factory-demo-feishu-load
