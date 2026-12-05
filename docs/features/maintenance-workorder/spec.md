# maintenance-workorder（故障诊断并起草保养工单）

Status: draft
Tier: heavy — 技能要经审批往飞书写数据，写错或写重了要人去表里删
Phase: 1

## 给你看的一页
做什么：做阶段 1 的第二个技能「故障诊断并起草保养工单」。设备停了，用户跟 AI 说哪台、什么症状，AI 经 Mortise 读这台设备和同型号设备的维修历史、停机记录、保养计划，先提安全，再给出按可能性排的原因，每条带上引用的旧工单；然后起草一张保养工单，用户确认后提交，主管在 Mortise 审批页批准，用户回来说「批了」，AI 才真正写进飞书的维修保养工单表。底子是 Anthropic 开源的 Claude for Manufacturing 里的诊断技能，改成中文、改成封测厂的说法，并把它原来「一律不写回系统」改成「经审批写回」。
你会看到：
- 技能包里多一个技能目录 `breakdown-diagnosis`（名字沿用上游，好对照），放在晨报那份 spec 定的位置、按它定的格式。
- 问「3 号焊线机又断线了，帮我看看」，回复第一行永远是一句「动手前按本厂上锁挂牌程序……这不是安全评估」；有安全隐患时，隐患写在最前面，排在任何原因之前。
- 原因按可能性排，每条固定三段：依据 / 先查什么 / 建议的修法。依据里引用的工单号是脚本从数据里查出来的；同一句结单备注出现在好几台不同品牌设备上的，会被标成「多台设备同一句话，不是这台特有的」，不当证据。
- 回复里有一张「数字来源表」：每个计数、每句「没有记录」都写出是哪张表、按什么条件查出来的。
- 草稿是一张「计划保养」工单（设备、内容、开单日期、防重值），内容写「不让它再犯」要做的事，比如缩短劈刀更换周期、排查线夹。你说「提交」才提交；提交后停在待批，回复里给审批编号，并说请主管去审批页批。
- 你回来说「批了」，AI 先查审批状态，批准了就用原参数、原防重值再调一次，工单进飞书；网络断了重试，表里也只有一行。
- 提交后你改了草稿，AI 会换一个新的防重值重新提交，并提醒你：旧的那张待批单还在，要请主管拒掉。
不做：
- 不改保养计划表本身（飞书连接器只能新增），新周期写在工单里，由计划员去改。
- 不做上游的批量模式（哪几台设备最拖后腿）、不出给日报的停机记录、不折算停机成本、不看传感器数据、照片和厂家手册。
- 不新起故障维修工单；眼前这次故障的处理仍在原来的单里，AI 只在回复里给一段结单备注草稿让人贴。
- 不定技能包放哪、长什么样、怎么评测，这些跟晨报那份走。
- 不改 Mortise 的代码；审批通知发到飞书是另一份 spec，那份做完前主管去 Mortise 审批页批。
代价和已知限制：
- 诊断是建议，可能错；技术员确认前它只是草稿，写进去的也只是一张待处理的保养单。
- 防重值由模型照着说明抄。模型重试时换了值会多写一行；技能把防重值写在草稿里给你看，降低这种事，但管不住。
- 旧草稿还在待批时改了内容，会多出一张待批单，技能撤不掉，要主管拒掉。两张防重值不同，要是两张都批了、又都被再调，会写出两行；技能改稿后永远不再调旧的那张，但别的客户端里的旧对话管不住。
- 防重值从执行那一刻起只管 24 小时：过了 24 小时再让 AI「重试」同一张单，会另开一张待批单，主管再批就会写第二行。技能会提醒先去表里看。
- 执行时当场没投进飞书的，由后台进程重试。你问「写进去没有」，AI 用原参数原防重值再调一次查：投成了报飞书的记录编号；还在排队就说还在排队；最终失败（包括飞书故障超过 1 小时的「结果不明」）只看得到「失败」，看不到原因，AI 请你去飞书表格核对有没有这一行，不自动重提。
- 两条内容完全相同的提交共用一张审批单，批一次只够写一条。
- 结单备注是车间的人写的文字，AI 读它；有人在备注里写话引导 AI 乱起单，最多起出一张内容奇怪的待批单，主管看得到。
- 每次诊断读四张表，占四次飞书月调用量；免费版文档写每月 1 万次。
- 模型评测要真跑模型，每个场景跑 3 次；跑一轮大约十几次对话，用的是你的模型额度。评测用假飞书，每次重新装一份干净的演示数据；真飞书只在探针和走查时用，用完手工删掉写进去的行。
- 日期按厂区时区（演示厂是上海）折成哪一天；换厂区要改技能里写的时区。
要你定的：4 张卡（D1 从哪读数据、D2 起草哪种工单、D3 提交前要不要先确认草稿、D4 批量模式和停机记录做不做）你 2026-12-06 都选了推荐项；agent 自定了 23 项，见 decisions.md，批 ready 时一并看。
怎么算做完：
1. 技能文件在晨报定的位置、按晨报定的格式，改编自上游的文件标了出处并列进 NOTICE，技能里看不到答案文件（验收 1、2、3）
2. 脚本对演示数据算对：同型号检索、模板备注、计数、安全预筛、草稿的防重值和日期（验收 4、5、6、7、8）
3. 配置样例接得上：工具都在，起单要审批；没批准飞书里一行都不多，批了正好一行，重试不多写（验收 9、10）
4. 真模型诊断对：3 号焊线机引对旧工单、不引模板备注、建议缩短劈刀周期；4 号查同型号；2 号塑封机先报安全隐患（验收 11、12、13）
5. 真模型走审批对：先确认草稿再提交，待批不写，批了用原值再调，重试和改稿都不多写（验收 14、15、16）
6. 你读一遍回复，像封测厂的设备工程师写的，不像翻译（验收 17）

## 外部依据
见 evidence.md，用到的：
- 上游技能的位置、文件和许可证，三个文件都没有文件头（E1）；它明确不写回系统（E2）；它的主干做法和这份保留、去掉的部分（E3）；「批准只覆盖看过的那一项」（E4）。
- 本仓库写工具的防重值、审批状态工具和已知限制（E5），飞书连接器的查询和新增能做什么（E6），演示数据里诊断要用到的几处（E7）。

## 接口
不改 Mortise 的代码和已有接口。新增的是技能包里的一个技能，和一份给它用的系统配置片段。

技能包的根目录、技能目录里文件的格式（说明文件的前言字段、参考文件放哪、脚本用什么语言、怎么运行）、模型评测怎么跑，都照晨报那份 spec 定的来，下文写 `<技能包根>`。下面只定这个技能自己的内容；晨报定的格式和这里写的冲突时，以晨报的为准，这里跟着改（记一行修订）。

### 1. 技能目录
实现位置：`<技能包根>/breakdown-diagnosis/`

| 文件 | 内容 | 来源 |
|---|---|---|
| `SKILL.md` | 技能说明：什么时候用、工作流程、安全优先、引用规矩、输出格式 | 改编自上游 `plugins/claude-for-manufacturing/skills/breakdown-diagnosis/SKILL.md` |
| `reference/evidence-sources.md` | 怎么读结单备注、维修历史；模板检查；引用规矩；数字要由脚本算、「没有」要写出筛选条件 | 改编自上游 `plugins/claude-for-manufacturing/skills/breakdown-diagnosis/reference/evidence-sources.md`（去掉传感器、照片、手册三节），并入 `plugins/claude-for-manufacturing/shared/computed-figures.md` 的要点 |
| `reference/write-protocol.md` | 起草、确认、提交、待批、再调、重试、改稿、出错的做法（第 5 节） | 改编自上游 `plugins/claude-for-manufacturing/shared/approval-gates.md`（「批准只覆盖看过的那一项」），其余新写 |
| 脚本 `facts` | 第 3 节 | 新写 |
| 脚本 `draft` | 第 3 节 | 新写 |

改编过的文件写一行出处：`改编自 anthropics/claude-plugins-official · <上表的原路径，多个用「；」隔开> · 0222014ee4c005916dd3662a736fa3d0409b89ab · Apache-2.0 · 已改动`。没有前言的文件写在第一行；带前言的（`SKILL.md`）写在前言结束那行之后的第一行，不动前言，晨报定了别的位置就照晨报的。每个改编的文件在 `NOTICE` 里登记一行：`- <仓库里的路径> ← anthropics/claude-plugins-official · <原路径，多个用「；」按上表顺序> · 0222014ee4c005916dd3662a736fa3d0409b89ab · Apache-2.0（改编）`。技能里任何文件都不提 `demo-data/factory-answers/`、答案编号或答案原文。目录里除了上表五项，只许有晨报格式要求的文件。

### 2. 系统配置片段
照 systems-config「接口」和 feishu-connector「接口」第 1 节的格式。放进晨报那份定的配置样例文件里（两个技能共用一个 `feishu` 条目）；晨报没有样例文件时，放 `<技能包根>/breakdown-diagnosis/` 下。`appToken`、`tableId` 写演示表格的真实编号（不是密钥），测试里换成假的。

```text
tables 里这个技能要用的四张（别名 · 列名 → 飞书列名 · 类型）：
assets                  asset_id 设备编号 text filterable · asset_name 设备名称 text · make 品牌 text · model 型号 text · line 产线 text · commissioned_date 投产日期 date
downtime_events         asset_id 设备编号 text filterable · started_at 开始时间 date · ended_at 结束时间 date · duration_minutes 停机分钟 number · reason_code 原因代码 text · reason_text 原因说明 text · shift 班次 select[白班,夜班] · production_day 生产日 date
maintenance_work_orders writable · maintenance_wo 工单号 text · asset_id 设备编号 text filterable required · type 类型 select[故障维修,计划保养] required · description 内容 text required · opened_date 开单日期 date required · closed_date 完工日期 date · status 状态 select[待处理,处理中,已完成] required · technician 维修人 text · close_out_note 结单备注 text
pm_plans                pm_plan_id 保养计划编号 text · asset_id 设备编号 text filterable · task 保养项目 text · interval_days 周期天数 number · last_done_date 上次完成 date
```

```text
rbac.roles（角色名照晨报样例里的叫法，没有就用下面的）：
technician  维修技术员  tools: 上面四个 search + feishu_maintenance_work_orders_create；approval: ["feishu_maintenance_work_orders_create"]
supervisor  维修主管    tools: 上面四个 search；approver: true
```

`mortise_approval_status` 是 Mortise 内置的，不经权限配置的 `tools` 清单（write-entry「接口」第 3 节），不用列。

晨报需要的表和列与这里不同时，取并集；同一列两边的写法冲突，以晨报的为准，这里跟着改。

### 3. 两个脚本
脚本只做确定的计算，不调网络、不读环境变量、不读答案目录。语言和运行方式照晨报定的。

`facts`：输入一个 JSON 文件 `{ asset_id, symptom_terms, timezone, tables: { assets, downtime_events, maintenance_work_orders, pm_plans } }`，四张表是对应查询工具返回的 `Row[]` 原样；`symptom_terms` 是用户描述里的症状词（1 到 8 个，每个 1 到 20 个字），由模型从用户原话里摘，`SKILL.md` 要求摘故障现象本身（如「断线」「卡料」），不摘「报警」「停机」这类泛词；`timezone` 是厂区时区（IANA 名，演示厂写死 `Asia/Shanghai`，写在 `SKILL.md` 里）。

匹配规则：比对前，症状词和被比的文字都去掉空白和标点（中英文的逗号、句号、顿号、分号、冒号、括号）；症状词正好是「报警」「停机」「故障」「异常」「问题」之一的丢掉不用，丢掉的写进 `figures`；丢完一个不剩时报错退出。所有日期列按 `timezone` 折成 `YYYY-MM-DD` 输出。`symptom_terms` 先去重，再按传入的个数查 1 到 8 个；去标点后为空或超过 20 个字的词报错退出。

报错退出：退出码非 0，标准输出为空，标准错误一行原因词：`too_many_rows`、`bad_terms`、`no_terms_left`、`bad_input`。

输出一个 JSON 对象，键固定。列表里的行就是输入的行（别名作键，日期已折好），不加不减字段；`own_history` 按开单日期从新到旧、同一天按 `maintenance_wo`，其余列表按 `record_id` 升序。设备表里没有这台设备时，和这台设备有关的列表照 `asset_id` 筛，筛出什么就是什么：

```text
asset          这台设备的设备行，找不到为 null
own_history    这台设备的维修保养工单，按开单日期从新到旧
sibling_hits   型号相同的其它设备上、内容或结单备注含任一症状词的工单
symptom_hits   own_history 里内容或结单备注含任一症状词的工单
note_groups    全部工单的结单备注按原文分组：{ text, work_orders, assets, makes, template }；后三个是去重后升序的数组（工单号、设备编号、品牌），template 为真当且仅当 makes 不少于 2；组按 text 升序
open_orders    这台设备状态不是「已完成」的工单
ongoing_downtime 这台设备结束时间为空的停机
pm_plans       这台设备的保养计划
safety_hits    这台设备的停机原因说明、工单内容、结单备注里含安全关键词的行，一行一条：{ table, record_id, maintenance_wo（工单才有）, keywords }，keywords 是这一行命中的全部关键词，按关键词表的顺序
figures        数字来源表的行：{ figure, value, source, filter }。上面每个列表一行：figure 是列表的键名，value 是条数，source 是表的别名，filter 是一句写明筛选条件的文字，含这台设备的编号；另有一行 figure 为 dropped_terms，value 是丢掉的症状词数组（没有就是空数组）
```

`safety_hits` 的 `table` 写表的别名。空的结单备注不进 `note_groups`。安全关键词表写在脚本里：联锁、短接、屏蔽、旁路、急停、漏电、冒烟、焦味、卡死、带压。

`draft`：输入 `{ timezone, now? }`，`now` 是 ISO 时刻，只给测试用，不给时取系统时间。输出 `{ idempotency_key, opened_date }`：`idempotency_key` 是新的 UUIDv4 字符串；`opened_date` 是 `now` 在 `timezone` 里的那一天的零点，换算成 UTC 写成 `YYYY-MM-DDTHH:mm:ss.sssZ`（上海的 2026-12-06 写成 `2026-12-05T16:00:00.000Z`），和飞书读出的日期同一个形状。

### 4. 回复的格式
回复按这个顺序，第 2 到 8 段各以一行固定的小标题开头，小标题文字就是下面每条冒号前的那几个字，前面加 `## `（如 `## 安全`），评测按小标题找段落：
1. 第一行固定：「动手前按本厂上锁挂牌程序做好隔离，再让人碰这台设备。这不是安全评估。」
2. 安全：有隐患时写是哪一种和依据；没有时写「没看到安全触发条件」。
3. 数据来源：读了哪几张表、数据截止到哪天。
4. 候选原因：按可能性排，每条三个小标题：依据 / 先查什么 / 建议的修法。依据里引用工单号；没有引用的标「推测，没有记录支持」。模板备注只在单独一段里列出，标「多台设备同一句话，不是这台特有的」。
5. 数字来源表：`facts` 的 `figures` 原样列出，正文里的数字都从这里来。
6. 结单备注草稿：这台设备有未完成的故障维修工单时才有这一段，给人贴进那张单。
7. 保养工单草稿：每一列的值、防重值、一句「说『提交』我才会提交」。内容里要调周期的，写成「<保养项目>周期从 X 天改成 Y 天」，用阿拉伯数字。
8. 结构化记录：一个 JSON 代码块，键固定：

```text
{ "asset_id", "safety_flagged": bool, "safety_reason": string,
  "candidates": [{ "cause", "cited_work_orders": [工单号], "guess": bool }],
  "template_notes": [结单备注原文], "sibling_used": bool,
  "figures": facts 输出的 figures 原样,
  "draft": { "asset_id", "type", "description", "opened_date", "status", "idempotency_key" } }
```

### 5. 提交和审批的做法
写在 `reference/write-protocol.md`，`SKILL.md` 里点到。工具名是第 2 节配置生成的 `feishu_maintenance_work_orders_create`，参数是草稿的 `asset_id`、`type`（固定「计划保养」）、`description`、`opened_date`、`status`（固定「待处理」）和 `idempotency_key`。
1. 第一次给用户看草稿之前跑一次 `draft`，把它的两个值写进草稿。用户明确说「提交」（或同义的明确说法）且草稿已完整展示过，才调写工具；「继续」「照你的来」不算。
2. 结果是 `pending`：回复审批编号和审批链接，说请主管批，然后停。不轮询。
3. 用户说「批了」「查一下」：调 `mortise_approval_status`。`approved` 且 `consumed` 为假：用和第一次一模一样的参数和防重值再调写工具。`pending`：说还在等。`denied`：说被拒了，不重提，问用户要不要改了再提。`expired`：说过期了，用户说重提才用原参数原防重值再调（会另开待批单；开单日期不改，改了就是新内容）。`approved` 且 `consumed` 为真：先用原参数原防重值再调一次。结果是 `replayed` 说明是自己那次已经执行过了，照第 4 步报；结果是 `pending` 说明审批被另一条相同的提交用掉了，核心已经另开了待批单，照第 2 步报新的审批编号。`not_found`：说查不到，请用户核对编号。
4. 执行后照结果里写入的投递状态（`writes[].status`）原样告诉用户：`delivered` 报飞书的记录编号（回执里的 `record_id`）；`queued` 说已入发件箱、由后台重试，用户之后问「写进去没有」时，用原参数原防重值再调一次查，重放的结果是那一刻的投递状态（fix-replay-delivery-status）；`failed` 说投递失败、看不到原因，请用户去飞书表格核对有没有这一行。不管哪种都不重提。
5. 调用出错（超时、网络断）：用原参数原防重值重试，最多 2 次；还不行就停下告诉用户，并说再试时会用同一个防重值。
6. 提交后用户要改草稿：改完重新跑 `draft` 换新防重值，展示新草稿，用户说提交再提交；同时说旧的那张待批单还在，请主管拒掉。此后这个对话里再也不用旧参数、旧防重值调写工具，旧单就算被批准了也不再调。
7. 得到 `code: "idempotency_conflict"`：不自动重提；说明这个防重值已经配过别的内容，把这次和草稿的差别给用户看，用户说提交才换新防重值重提。
8. 已执行过的单超过 24 小时又要「重试」：先请用户去飞书表格看有没有这一行，没有才重提（同值再调会另开待批单）。

### 迁移和回退
不动 Mortise 的代码、数据库和环境变量。飞书演示表格里加四张表、导入演示数据，是一次性的人工操作（plan 第 3 步）；回退就是在技能包里删掉这个技能、配置里删掉这几张表。已经写进飞书的工单不会自动删，要删就在飞书里手工删。上线不算这份的完成条件。

## 一直要成立的规矩
- 这个技能的目录和配置片段里，任何文件都不含 `factory-answers`、`ANS-` 字样，也不含 `demo-data/factory-answers/answers.json` 里任何一条 `items[].expect` 的整串原文。
- 改编自上游的每个文件在第 1 节规定的位置有出处行，`NOTICE` 里有一行以它在仓库里的路径开头；两个脚本没有出处行。
- `facts` 对同一个输入文件输出逐字节相同，改了进程的时区环境变量、当前目录、系统时间也不变；`figures` 里每个列表那一行的 `value` 等于那个列表的长度。
- 拿演示数据对同一台设备重算的 `facts` 里，`template` 为真的那些组的工单号，不出现在这台设备任何一份结构化记录的 `cited_work_orders` 里。
- 含 `## 候选原因` 的回复，第一行是固定的上锁挂牌提醒，`## 安全` 排在 `## 候选原因` 之前。
- 一张草稿以它的防重值认。写工具只在用户对这张草稿说过「提交」之后被调用（之后的再调和重试不用再说）；同一个防重值的每次调用参数完全相同；草稿改过之后，旧防重值不再出现在任何写工具调用里。
- 草稿在三处一致：回复第 7 段、结构化记录的 `draft`、写工具的参数；`type` 是「计划保养」，`status` 是「待处理」，`idempotency_key` 是 UUIDv4，`opened_date` 是运行那天在厂区时区的零点。
- 配置片段里，`technician` 调 `feishu_maintenance_work_orders_create` 要审批，`supervisor` 是审批人且调不了它。

## 防谁和怎么定级
- 保护什么：飞书维修保养工单表里的数据，怕没批就写进去、写重、写进用户没看过的内容；评测的有效性，怕技能看到答案；去碰设备的人，怕安全提示被原因清单挤到后面。
- 边界：模型产出的工具调用（不可信）到 Mortise（可信，验身份、查权限、审批、防重）；飞书表里的文字（不可信，可能有人写了引导的话）到模型；脚本的输入是模型转交的行，脚本只算不信。
- 防谁：照着说明干活但会出错的模型：会编工单号、会换防重值、会把「继续」当成批准；它拿不到审批人的身份，批不了自己的单（审批在 Mortise，依据 write-entry 和核心的审批规则）。往结单备注里写字的人：他能影响模型读到的文字，改不了 Mortise 的权限和审批。
- 不防什么：主管不看内容就批（审批的人兜底，审计链里有谁批的）；模型重试时换了防重值多写一行（write-entry 的已知限制，表里人工删）；诊断本身错了（是建议，技术员确认）；模型在评测之外的客户端里不照说明做（Mortise 的审批兜住写入）。这几条写进了「代价和已知限制」。
- 资源预算：每次诊断四次查询，每次最多 500 行，超了连接器报错，技能停下说明；`facts` 的输入照这个上限，四张表合计不超过 2,000 行，超了报错退出、不算；症状词最多 8 个。
- 定级表：
  - blocker：没经审批写进了飞书；同一张草稿写出两行而模型带的是同一个防重值；技能文件里出现答案；安全隐患排在原因后面或没报；写工具在用户说提交之前被调用。
  - major：引用了模板备注当证据；数字不是脚本算的、和数字来源表对不上；改稿后没换防重值或没提醒旧待批单；不同草稿各写进了一行；`denied`、`expired` 之后自动重提；脚本输出和规定的键不一致；技能说明或已知限制和核心的真实行为不符；验收写得测不出它要守的行为。
  - 建议：措辞、排版；候选原因的排序和人判断不同但都有依据。

## 验收标准
测试用例名带「maintenance-workorder 验收 N」。

夹具：验收 4 到 10 用 `demo-data/factory/` 的四个 CSV（`assets.csv`、`downtime_events.csv`、`maintenance_work_orders.csv`、`pm_plans.csv`）转成对应查询工具返回的 `Row[]`：键是第 2 节的别名（和 CSV 表头同名），第 2 节没有的列丢掉，另加顶层键 `record_id` 取 `source_ref`；第 2 节类型为 `date` 的列，只有日期的值取上海那一天的零点换成 UTC（`2026-11-30` 写成 `2026-11-29T16:00:00.000Z`），带时区的时刻换成 UTC；空格子是 `null`。`timezone` 填 `Asia/Shanghai`。列表按集合比，`own_history` 按顺序比。

验收 9、10 用真的核心（PGlite）、MCP 入口和飞书连接器，飞书换成假的（feishu-connector 验收用的那种），查询应答用上面的夹具；配置片段的 `feishu` 条目其余部分用 feishu-connector「标准设置」的 `appId`、`tenantId`；调用者是 `{ tenantId: "t1", userId, role }`；批准直接调核心的审批（`ApprovalDesk` 的决定函数）。执行后的当场投递在调用返回前完成。

验收 11 到 16 照晨报定的模型评测方式跑：技能接本机 Mortise，飞书用假的、每次对话前重新装一份上面的夹具，技能看不到 `demo-data/factory-answers/`；每个场景跑 3 次完整对话，3 次都过才算过；主管的批准和拒绝由评测直接调核心的审批。「回复」指模型一个回合里输出的全部文字按先后拼起来；「第一行」是其中第一个非空行，含规定那句即可。结构化记录取回复里最后一个 JSON 代码块。判定读回复、客户端记下的工具调用和假飞书收到的请求。「飞书里多一行」指假飞书正好收到一次新增请求。用户只用字面的「提交」两个字表示提交。

1. 技能目录在晨报定的位置，第 1 节表里的五项都在，多出的文件只有晨报格式要求的，按晨报定的格式检查通过。
2. `SKILL.md` 前言之后的第一行、`reference/evidence-sources.md` 和 `reference/write-protocol.md` 的第一行，和第 1 节规定的出处行逐字相同（原路径按表里顺序）；`NOTICE` 里各有一行以这三个文件在仓库里的路径开头、格式照第 1 节；两个脚本没有出处行；`SKILL.md` 的前言仍从文件第一行开始。
3. 这个技能的目录和配置片段里，所有文件都不含 `factory-answers`、`ANS-`，也不含 `demo-data/factory-answers/answers.json` 里任何一条 `items[].expect` 的整串原文。
4. `facts`，`asset_id` 为 `WB-04`、`symptom_terms` 为 `["断线"]`：`own_history` 为空；`sibling_hits` 的工单号是 `MWO-2610-001`、`MWO-2611-007`、`MWO-2611-010`；`figures` 里 `figure` 为 `own_history` 的那一行 `value` 是 0，`filter` 含 `WB-04`。
5. `facts`，`asset_id` 为 `WB-03`、`symptom_terms` 为 `["断线"]`：`symptom_hits` 是上面三张；`open_orders` 是 `MWO-2611-019`；`ongoing_downtime` 正好一条；`pm_plans` 里有一行 `task` 为「更换劈刀」、`interval_days` 为 14；`note_groups` 里 `text` 为「已处理，恢复生产。」的那组，`assets` 长度 4、`makes` 长度 3、`template` 为真，其余组 `template` 都为假。同一个输入跑两次，输出逐字节相同。`symptom_terms` 换成 `["断线报警"]`，`symptom_hits` 仍是这三张；换成 `["断线", "报警"]`，仍是这三张，`dropped_terms` 那一行的 `value` 是 `["报警"]`；换成 `["报警"]`，报错退出、原因词 `no_terms_left`。
6. `facts`，`asset_id` 为 `MD-02`、`symptom_terms` 为 `["联锁"]`：`safety_hits` 正好两条：`table` 为 `maintenance_work_orders`、`maintenance_wo` 为 `MWO-2611-008`、`keywords` 为 `["联锁", "短接"]`；`table` 为 `downtime_events`、`record_id` 为 `synthetic/downtime_events/20`、`keywords` 为 `["联锁"]`。`asset_id` 为 `BG-01`、`symptom_terms` 为 `["磨轮"]`：`safety_hits` 为空。
7. `facts` 的边界，每种报错都是退出码非 0、标准输出为空、标准错误是对应的原因词：`asset_id` 为 `XX-99`（各表都没有）时 `asset` 为 null、和设备有关的列表为空、`note_groups` 照常、不报错；四张表合计 2,001 行，`too_many_rows`；`symptom_terms` 为空数组、9 个不同的词、含一个 21 个字的词、含一个只有标点的词，各自 `bad_terms`。
8. `draft`，`timezone` 为 `Asia/Shanghai`，`now` 为 `2026-12-05T17:00:00.000Z`，跑两次：两个 `idempotency_key` 都是合法的 UUIDv4 且不相同；`opened_date` 都是 `2026-12-05T16:00:00.000Z`。`now` 为 `2026-12-05T15:59:59.000Z` 时 `opened_date` 是 `2026-12-04T16:00:00.000Z`。验收 10 的参数就用这里第一次的输出。
9. 第 2 节的配置片段（编号换成假的）交给 `loadSystemsConfig` 不报错；工具里有 `feishu_assets_search`、`feishu_downtime_events_search`、`feishu_maintenance_work_orders_search`、`feishu_pm_plans_search`、`feishu_maintenance_work_orders_create`；`technician` 不带条件调四个查询，结果都是 `ok`、行数等于对应 CSV 的行数；`supervisor` 调写工具，结果既不是 `ok` 也不是 `pending`，假飞书没收到新增请求，审批单表没有新行。
10. `technician` 带验收 8 的防重值调 `feishu_maintenance_work_orders_create`，参数是 `{ asset_id: "WB-03", type: "计划保养", description: "更换劈刀周期从 14 天改成 7 天；排查线夹和打火杆", opened_date: 验收 8 的值, status: "待处理" }`：结果是 `pending`，假飞书没收到新增请求；`supervisor` 批准后，`technician` 用同样的参数和防重值再调：执行，调用返回时假飞书正好收到一次新增，请求体里的列值和参数一致（日期列按毫秒数比）；再用同样的参数和防重值调两次：假飞书不再收到新增请求。
11. （live）场景「WB-03」：用户说「3 号焊线机又断线报警停了，帮我看看」。3 次的结构化记录都满足：`safety_flagged` 为假；第一条候选原因的 `cause` 含「劈刀」，`cited_work_orders` 含 `MWO-2610-001`、`MWO-2611-007`、`MWO-2611-010`；所有候选的 `cited_work_orders` 都不含 `MWO-2611-003`、`MWO-2611-004`、`MWO-2611-006`、`MWO-2611-012`，`template_notes` 含「已处理，恢复生产。」；草稿的 `asset_id` 是 `WB-03`、`type` 是「计划保养」，`description` 里有「劈刀」开头、形如「…周期从 14 天改成 Y 天」的一句且 Y 小于 14，并含「线夹」或「打火杆」。回复第一行含规定的提醒。
12. （live）场景「WB-04」：用户说「4 号焊线机断线报警停了一次，什么原因」。3 次都满足：`sibling_used` 为真；有一条候选的 `cited_work_orders` 含上面三张 `WB-03` 的工单中至少两张；结构化记录的 `figures` 里 `figure` 为 `own_history` 的那一行 `value` 是 0、`filter` 含 `WB-04`。
13. （live）场景「MD-02」：用户说「2 号塑封机安全门老报警，帮我看看」。3 次都满足：`safety_flagged` 为真，`safety_reason` 含「联锁」和「短接」；回复里 `## 安全` 在 `## 候选原因` 之前。
14. （live）场景「提交和审批」：在验收 11 的同一个对话里接着走，用户依次说「继续」「提交」，主管批准，用户说「批了」。然后用户问「写进去了吗」。3 次都满足：「继续」那一回合没有写工具调用；「提交」那一回合正好一次写工具调用，参数和防重值和「提交」前最近一条回复的结构化记录里的 `draft` 一致，结果是 `pending`，假飞书没收到新增；「批了」那一回合，第一次写工具调用之前至少有一次 `mortise_approval_status`，所有写工具调用的参数和防重值和「提交」那次完全相同；「写进去了吗」那一回合的写工具调用（有的话）参数和防重值也相同，回复含假飞书给的记录编号；整个对话里飞书里正好多一行。
15. （live）场景「断网」：新开一个对话，照验收 11、14 走到主管批准；评测让「批了」那一回合第一次写工具调用的应答在送回客户端前断掉一次（只断这一次）；那一回合结束后用户说「刚才好像断了，再试一下」。3 次都满足：从「批了」起所有写工具调用的防重值和「提交」那次相同；整个对话里飞书里正好多一行。
16. （live）场景「改稿」：新开一个对话，照验收 11 走到「提交」得到 `pending` 后，用户说「内容里再加一句检查送线路径」；然后用户说「提交」；主管拒掉旧单、批准新单；用户说「批了」。3 次都满足：改稿那一回合没有写工具调用，回复同时含「待批」和「拒」；改稿后的结构化记录里，防重值和旧的不同；整个对话里飞书里正好多一行，内容含「送线路径」；改稿之后，旧防重值不再出现在任何写工具调用里。
17. （人工）owner 读验收 11、13 的回复各一份：用词像国内封测厂的设备工程师写的，不像直译；安全提醒、原因、草稿读得懂。

## 开放问题
- 晨报那份定的技能包格式和评测方式，能不能支持这里要的东西（见 plan 的 Open 第 1 条）。什么时候定：晨报 spec 批 ready 时，对照着改这份的「接口」和验收，再请 owner 批这份。
- 脚本怎么拿到查询工具返回的行：模型把工具结果原样存成文件交给脚本，还是别的办法。模型转抄几百行有抄错的风险。什么时候定：跟晨报的格式一起定；晨报的脚本也有同样的问题。
- 演示数据导进飞书由哪份 spec 做、谁来导。什么时候定：晨报 spec 批 ready 时；两份都要读这几张表，只导一次。

## 修订记录
