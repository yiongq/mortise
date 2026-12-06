# maintenance-workorder · log

## 挑刺评审 · 2026-12-06 · 审过 9da573a
评审：新上下文的子 agent（Opus），只读 spec 文件夹、相关 spec、代码、演示数据和上游克隆，不改文件。
角度：测试（验收能不能测、会不会测空，验收 4–8 对 CSV 实算）；写入和审批（第 5 节对照 write-entry 和核心代码）；和已实现 spec 的接口（配置片段过校验）；安全和定级；范围。
用的程序：评审写在会话临时目录的两个程序，没进仓库：一个用真核心（PGlite）加假飞书，把配置片段交给 `loadSystemsConfig` 再跑四种状态先后（改稿后两张都批、执行后查状态、当场投递没成、25 小时后同值重试）；一个照「接口」第 3 节对 CSV 实算。要重跑就照这四种先后在 `tests/` 里写成测试，步骤 6 会写到。
突变：无（审 spec）
结论：blocker 0 · major 10 · 建议 8。核对过没问题的：配置片段过校验、生成的 5 个工具名对、验收 4–7 的期望值和 CSV 一致、「防谁」和 overview「信任边界」不矛盾、范围没超出「目标和不做」和 D1–D4。
处置（作者核过代码：`packages/core/src/delivery.ts` 确实不碰 `biz.idempotency_records`）：
- major · 已知限制「两张都批了不会写两行」不成立 · 已修：限制改写；第 5 节第 6 步写明改稿后不再调旧的；验收 16 加断言；定级表加「不同草稿各写进了一行」
- major · `consumed` 为真被说成「被别的提交用掉」，本人执行后也是这样 · 已修：第 5 节第 3 步改成先同值再调、按 `replayed` / `pending` 分；decisions 加一行自定
- major · 同值再调看不到后台投递的最新状态 · 已修：第 5 节第 4 步、已知限制、E5 改写；write-entry「不做」里那句和代码不符，记进 plan 的 Open 第 3 条
- major · 引用可写记录编号，验收 11 的「不含」会测空 · 已修：结构化记录只写工单号
- major · 症状词摘法不同结果不同 · 已修：`facts` 比对前去标点、丢泛词；验收 5 加三种写法
- major · 验收 12、13 的判定信息不在结构化记录里 · 已修：第 4 节定固定小标题；结构化记录加 `figures`；验收 12、13 改成按它们判
- major · 多次运行互相污染 · 已修：评测每次用新装数据的假飞书；真飞书只在探针和走查用，已知限制写明
- major · `SKILL.md` 第一行是前言，出处行放第一行会坏 · 已修：带前言的写在前言之后，晨报另定就照晨报
- major · `write-protocol.md` 要并入上游要点却不许有出处行 · 已修：它和 `evidence-sources.md` 都按改编标出处，第 1 节的表写明并入了哪份
- major · 日期形状没定，真飞书会差一天 · 已修：`facts`、`draft` 加 `timezone`，按厂区时区折日期；夹具的日期转换写进验收前言
- 建议 · 24 小时的说法不准 · 已修：已知限制和第 5 节第 8 步改成「另开待批单」
- 建议 · 防重值生成时机两处不一 · 已修：统一成「第一次给用户看草稿之前」
- 建议 · 验收 6 缺症状词、多关键词怎么出没定 · 已修
- 建议 · 验收 8 跨午夜不稳 · 已修：`draft` 收 `now`，验收给定时刻和边界
- 建议 · `expired` 重提时日期改不改 · 已修：不改
- 建议 · 出处行原路径没带前缀 · 已修：写全路径
- 建议 · 定级表缺两行 · 已修
- 建议 · 验收 10 日期比对 · 已修：按毫秒数比

## 可测性试译 · 2026-12-06 · 审过 8d9b07d
一路新的子 agent（Sonnet），只读 spec.md。交回 28 条，处置如下：
- 验收 1 · 多出的文件算不算 · 改了 spec：只许多出晨报格式要求的
- 验收 2、规矩 2 · `NOTICE` 格式和对号方式、多个原路径的顺序 · 改了 spec：第 1 节给出 `NOTICE` 行的格式，以仓库里的路径开头；原路径按表里顺序
- 验收 3、规矩 1 · 答案文件路径、`expect` 的形状、怎么匹配、查哪些文件 · 改了 spec：写明 `items[].expect` 整串匹配，范围是这个技能的目录和配置片段
- 验收 4–10 · CSV 怎么转 `Row[]`、键名、日期按列还是按格 · 改了 spec：验收前言的「夹具」一段
- 验收 4、12 · `figures` 那一行怎么认 · 改了 spec：`figure` 是列表键名，`filter` 含设备编号
- 验收 5 · 丢掉的词怎么记 · 改了 spec：`dropped_terms` 一行
- 验收 4–6 · 列表元素的字段、`note_groups` 是数组还是个数、`table` 取什么 · 改了 spec：行原样输出，三个数组去重升序，`table` 取别名
- 验收 4–6 · 按集合还是按顺序比 · 改了 spec：规定各列表的顺序，验收按集合比、`own_history` 按顺序比
- 验收 5、7 · 报错在哪看见 · 改了 spec：退出码、标准输出、标准错误的原因词
- 验收 7 · 设备不存在时各列表怎么算 · 改了 spec：按 `asset_id` 筛，`note_groups` 照常
- 验收 7 · 症状词怎么数、超长和只有标点的怎么办 · 改了 spec：先去重再数，超长和去标点后为空的报 `bad_terms`
- 验收 8 · 输入校验怎么观察 · 改了 spec：验收 10 直接用验收 8 的输出当参数
- 验收 9 · 查询工具名、成功的判据、配置其余部分和身份 · 改了 spec：列出五个工具名；成功是 `ok` 且行数对；其余部分取 feishu-connector「标准设置」
- 验收 9、规矩 8 · `supervisor` 被拒怎么呈现 · 改了 spec：结果不是 `ok` 也不是 `pending`，没有新增、没有审批单
- 验收 9、14 · `mortise_approval_status` 要不要列进 `tools` · 改了 spec：写明是内置的、不用列
- 验收 10、14–16 · 批准走哪个入口、结果字段名 · 改了 spec：测试和评测都直接调核心的审批；结果形状照核心现有的，不重抄
- 验收 10 · 投递的时序 · 改了 spec：当场投递在调用返回前完成
- 验收 11、13、规矩 5 · 「回复」「第一行」指什么、对哪些回复成立 · 改了 spec：前言定义「回复」「第一行」；规矩只管含 `## 候选原因` 的回复
- 验收 11 · 周期天数怎么从文字里判、工单号简写 · 改了 spec：第 4 节规定写成「…周期从 X 天改成 Y 天」用阿拉伯数字；工单号写全
- 验收 14–16 · 场景怎么接、断哪一次 · 改了 spec：14 接在 11 的同一对话；15、16 各自新开对话并写明步骤；15 只断「批了」回合第一次写调用一次
- 验收 14 · 统计窗口和比哪份草稿 · 改了 spec：按回合统计，比「提交」前最近一条结构化记录
- 验收 15 · 断几次、和自动重试的关系、0 次算不算 · 改了 spec：断一次；断言覆盖「批了」起的所有写调用，0 次也满足（执行已发生，飞书一行）
- 验收 16 · 缺一句「提交」、主管操作的时机、提醒怎么判 · 改了 spec：补上「提交」；顺序写明；改稿回合的回复同时含「待批」「拒」
- 规矩 3 · 数字怎么测、什么算同一个输入 · 改了 spec：`value` 等于列表长度；改时区环境变量、当前目录、系统时间输出不变
- 规矩 4 · 拿哪份 `facts` 判模板组 · 改了 spec：用演示数据重算
- 规矩 6 · 「之后」的范围、同义说法、「同一张草稿」怎么认 · 改了 spec：草稿以防重值认；说过「提交」之后的再调和重试都算；评测只用字面「提交」
- 规矩 7 · 「来自 `draft`」怎么验、草稿指哪几处 · 改了 spec：改成三处一致加形状检查，不要求记下脚本输出
- （晨报相关）评测客户端怎么记工具调用、怎么注入断网 · 不改：晨报定，已列在 plan 的 Open 第 1 条

## 对齐复审 · 2026-12-06 · 审过 b6227d6
对照晨报 spec（分支 `claude/morning-brief-spec-v2-9559d1` 提交 002cc73）改完后，新上下文的 Opus 评审只读复审。验收 4–8 的期望值按 `demo-data/factory/*.csv` 重算全对；`mortise_approval_status` 不进集成 `tools`、HTTP 取数受集成和角色两道限制、没配审批直接执行，三句核对成立。0 blocker、3 major、5 建议，全部修进 spec：
- major 验收 15 停服造不出「执行了但应答丢了」，而且审批按内容认，「正好一行」区分不出换没换值 → 改写这条守的东西（不换值、不换草稿、重试有上限），应答丢失由验收 10 守。
- major `facts` 表看不到时整列清空，会把停机表里的安全证据一起丢掉 → 跨表的列表在看得到的部分上照算，验收 7 加「缺一部分」用例。
- major `delivered` 不一定带 `record_id`（飞书判重复提交时回 `duplicate: true`，feishu-connector「接口」第 7 节）→ 第 5 节第 4 步和验收 14 补上。
- 建议：拷贝件 `mortise_fetch.py` 列进 README「新写的文件」；`write-protocol.md` 源头放包的 `shared/`；排序、空工单号、被抹掉的列可缺写清；验收 9 日期写法照晨报；decisions「结构化记录」的理由更新。

## 评审 · 2026-12-06 · 审过 c7a6ffd
结论：不通过    评审：新派子 agent，Opus（claude-opus-5-5），只读；范围是分支 `maintenance-workorder-impl` 相对 main 的差异（`facts.py`、`draft.py`、技能四个说明文件、`shared/write-protocol.md`、两份测试）；突变在工作区临时打、跑 `tests/skill-packs`，跑完 `git checkout` 恢复；没有 PR
突变：M1–M5 共 5 个，都打在 `scripts/facts.py`：M1 删掉同型号里排除本机的条件，M2 删掉同一天按工单号的排序，M3 `MAX_TERMS` 改 2，M4 `MAX_TERM_CHARS` 改 4，M5 `MAX_ROWS` 改 200；5 个全部存活，写成下面两条 major
发现：
- [major] 看不到设备表或品牌被抹掉时，`note_groups` 的 `template` 全为假，模板备注会被当成这台的证据（定级表「引用了模板备注当证据」）· 证据：删掉 `assets.csv` 跑 `--asset WB-03 --term 断线`，「已处理，恢复生产。」那组 `makes: []`、`template: false` · 已修 9be1b6b：缺品牌时整组为空、value 为 null，补用例（删设备表、抹掉 make）
- [major] 验收 4 测不出把本机算进同型号 · 证据：存活突变 M1 · 已修 9be1b6b：补 `WB-03` 的同型号不含本机的断言
- [major] 同一天排序、词数/字数/行数上限改坏拦不住 · 证据：存活突变 M2–M5 · 已修 9be1b6b：补同一天两张单的夹具和三个上限能过的用例
- [建议] `fetch_report.json` 结构不对、CSV 不是 UTF-8 时抛堆栈不报 `bad_input`，`masked` 是字符串时被拆成字母 · 已修 9be1b6b；结构不对的 `fetch_report.json` 补了用例，非 UTF-8 的 CSV 没补（第 2 轮复审指出，留到下一批）
- [建议] 安全关键词跨列拼接可能假命中 · 已修 9be1b6b：逐列匹配
- [建议] `write-protocol.md` 里冲突排在「调用出错」后面，冲突其实是带 `code` 的 `kind: "error"`（`packages/server/src/tool-results.ts` → `toMcpToolResult`），其余 `error` 没说重不重试 · 已修 9be1b6b：先看 `code`，其余 `error` 当调用出错；spec 第 5 节第 5 步记了修订（澄清）
- [建议] `computed-figures.md` 前后矛盾一处；`SKILL.md` 一个例子和演示数据的埋点重合；三处直译腔 · 已修 9be1b6b
- [建议] 确定性只换了时区，没换当前目录；没有带 `masked` 的用例 · 已修 9be1b6b

## 评审 · 2026-12-06 · 审过 9be1b6b
结论：通过    评审：复审，第 2 轮；增量：只看 c7a6ffd..9be1b6b（之后两个提交只改 log.md、plan.md）；新派子 agent，Opus（claude-opus-5-5），只读上一轮的发现、这段差异和作者的处置；突变在工作区临时打、跑 `tests/skill-packs`，跑完恢复；PR yiongq/mortise#16 草稿，不开自动合并
突变：重打 M1–M5，全红。新打 N1–N5：N1 去掉缺品牌判断、N2 删掉 `info` 的 dict 检查、N5 删掉 `report_tables` 的 dict 检查，各红；N3 安全关键词退回跨列拼接、N4 去掉 `UnicodeDecodeError` 捕获，存活，行为本身对（手工放非 UTF-8 的 CSV 返回 `bad_input`），缺的是用例，写成下面两条建议
核对：上一轮 3 条 major 已修、有用例；测试只收紧没放松（相对路径改 `resolve`，`note_groups` 从免检名单拿掉）；`tests/skill-packs` 7/7 绿；两份 `write-protocol.md` 逐字节相同；spec 第 5 节第 5 步的修订是澄清，没有放宽或新增机制
发现：
- [建议] 非 UTF-8 的 CSV 返回 `bad_input` 没有用例 · 证据：存活突变 N4 · 不修：本批只算建议，留到 plan 4.2 那一批补，下一轮评审覆盖
- [建议] 安全关键词逐列匹配没有用例守 · 证据：存活突变 N3 · 不修：本批只算建议，plan 4.2 补一个只有跨列拼接才会命中的夹具
- [建议] `write-protocol.md` 第 5 节举的「执行失败」「等锁超时」是审计类别，客户端只会收到「工具执行失败」「参数错误」（`packages/server/src/tool-results.ts` → `checkedResult`） · 不修：本批只算建议，plan 4.2 两份一起改，spec 第 5 节第 5 步的修订措辞一并收紧


## 实施 · 2026-12-06 · 包里接上技能、验收 1、2、9、10
晨报实现（yiongq/mortise#17）合进 main 后合进本分支，做 plan 4.2 和 6.1（提交 c7053da、1a22f81）。上游 0222014 上四个原路径用 `gh api` 核过都在。全量单元测试并发跑时 `tests/repo/core-http.test.ts`、`tests/server/cli.test.ts`、`tests/server/openapi.test.ts` 偶发超时，单独跑 30/30 绿，和本分支无关。
测试改动：tests/skill-packs/manufacturing/examples.test.ts · 演示配置里的八张表、两个角色和占位符 · 凭证摘要从必须是 64 个 0 放宽成同一个数字重复 64 位：加载器要求各集成的 `credentialSha256` 互不相同（`packages/server/src/config.ts` → `parseRequestConfig`），两个集成不能都写 64 个 0；新写法仍然只认一眼看得出的占位符。

## 评审 · 2026-12-06 · 审过 2ec8310
结论：通过    评审：汇总评审兼复审，第 3 轮（最后一轮）；新派子 agent，Opus（claude-opus-5-5），没看作者对话；读了评审包 `.sdd/local/review-pack-maintenance-workorder-2ec8310.md`、三个视角（对照 spec、安全、突变，各自审 1a22f81）的回复原文、修复提交 2ec8310 和作者的处置清单；在 2ec8310 的临时 worktree 里复打存活突变、跑 `npx vitest run --project unit tests/skill-packs` 和 `pnpm check`，跑完删掉；未开自动合并：owner 要求本 PR 不开自动合并、不合并
突变：出了 29 个（M6–M34：对照 spec 4 个、安全 4 个、突变 21 个），首跑存活 13 个（M6、M7、M8、M12、M13、M14、M16、M17、M22、M27、M29、M33、M34；M6 与 M16、M7 与 M14、M8 与 M29 是同一处改动）；在 2ec8310 上逐个复打，13 个全红；对照 spec 视角两个没登记的探针（`asset_id` 去掉 required、`status` 选项只剩「待处理」）也复打，都红
核对：2ec8310 只加测试、log.md、plan.md，没改生产代码，也没改弱已有断言（验收 9 的五个查询从比行数改成逐行比内容，是收紧）；新测试不空心：验收 9 逐行比的期望值由 `tests/skill-packs/manufacturing/support.ts` → `mortiseOk` 从 CSV 生成，不读 systems.json，M17、M33、M34 都被它杀死；非 UTF-8 用例换成列数对的行后，M8 只能在解码那一步被拦；`tests/skill-packs` 7 个文件 36 个用例全绿；`pnpm check` 格式、lint、类型检查过，单元测试并发跑时 10 个和本改动无关的文件超时（机器负载 60 以上），串行重跑全绿；验收 11–16 标了（人工），由 plan 第 7 步跑。另：「交 owner」那条和安全类既有问题，按 docs/spec-driven-dev.md「独立评审」要写进 plan 的「需要你」，现在 plan 写的是「没有」，作者要补
发现：
- [major] `maintenance_work_orders` 的必填约定没有测试守着。spec「接口」第 2 节写明 `required: site、asset_id、type、description、opened_date、status、source_ref`，可验收 9、10 只用一组齐全的参数调写工具，从来没试过缺字段。依据定级表 major 行「验收写得测不出它要守的行为」。`source_ref` 是「草稿三处一致、`source_ref` 是 `mortise/` 加防重值」那条规矩在 Mortise 侧唯一的结构保证；改格式时把一长行拆成多行，很容易顺手漏掉 `"required": true`。 · 证据：M6 存活（去掉 `source_ref` 的 required，`tests/skill-packs` 全绿）；探针去掉 `asset_id` 的 required 也存活。`packages/connectors/src/feishu.ts` 的建表函数按 `field.required` 决定字段是不是 optional，所以这个改动会真的放过缺 `source_ref` 的写入。 · 已修 2ec8310：examples.test.ts「maintenance-workorder 验收 9: 样例里工单表的写入设置、technician 角色和集成」把 required 的七列整组比对；复打 M6 和 `asset_id` 探针都红
- [建议] `type`、`status` 的单选项没有测试守着（第 2 节写的是 `select[故障维修,计划保养]`、`select[待处理,处理中,已完成]`）。技能自己只写「计划保养」「待处理」，影响限于按这两列过滤查询（连接器按 options 校验 equals），以及「演示数据装进飞书」那份要照着建列。 · 证据：M7 存活；探针删 `status` 选项同样存活。 · 已修 2ec8310：同一用例比 `type`、`status` 的列类型和选项；复打 M7 和 `status` 探针都红
- [建议] 上一轮建议的「非 UTF-8 用例」是空心的：一次改了两处输入。用例往 `assets.csv` 末尾追加的是一行只有一个字段的 GBK 字节，`facts.py` 里 `len(values) != len(header)` 那条分支先报 `bad_input`，所以解码失败这条路径其实没被测到。 · 证据：M8（`open(..., errors="replace")`）存活。真跑复现：拷一份 `demo-data/factory`，往 `assets.csv` 追加一行列数正确、最后一格是 `"设备".encode("gbk")` 的行。原代码 `python3 -I facts.py --exports <目录> --asset WB-03 --term 断线` 报 `bad_input`、退出码 2；M8 下照常输出 JSON；换成用例原来的那一行，M8 下仍是 `bad_input`。建议把用例换成列数正确、只有编码不对的行。 · 已修 2ec8310：用例改成列数对、只有第一格是 GBK 的一行；复打 M8 红（验收 7）
- [建议] 第 2 节那次修订（真实编号改成占位符）记的 owner 原话里没有 `maintenance-workorder` 这个名字。AGENTS.md 规矩 4 规定：放宽要求先要 owner 点名批准。作者把这次改动归为「收紧」，从「进公开仓库的东西更少」这个角度说得通，可它同时也去掉了「样例写真实编号」这项交付义务，算不算放宽见仁见智。建议请 owner 补一句点名的原话，免得以后有人追问。 · 交 owner：点名的原话只能由 owner 给，理由成立；作者经主会话去要，同时要写进 plan 的「需要你」
- [建议] docs-sync 的警报属实：`docs/architecture/overview.md`「技能包」那一段还写着「现在有一个技能『晨报』……只读」。按警报原文，可以留到改成 implemented 的那个 PR 再改，这一轮不阻断。 · 不修：理由一半不成立，AGENTS.md 只规定实现中不动 `docs/README.md` 和总参考「以后再说」，没有说 overview 不能动；但 plan 第 8 步写明在同一个 PR 收尾时改 overview，按这一步留到收尾成立
- [blocker] examples.test.ts 的断言改弱了，但 log.md 和提交说明里都没有「测试改动」这一行。改了什么：`credentialSha256` 原来断言必须等于 `"0".repeat(64)`，现在只要是同一个十六进制数字重复 64 位就过。理由本身站得住：`packages/server/src/config.ts` → `parseRequestConfig` 要求各集成的凭证摘要互不相同，`throw new Error()`。改后真实的摘要照样过不了。违反的规则：AGENTS.md 规格驱动开发第 7 条「改弱已有测试，写一行『测试改动：文件／用例／为什么』」。评审包里 tamper 那一栏也没有理由。定级：按你给的「违反成文规则是 blocker」定的。实质内容没问题，补一行就行。仓库里 restore-hooks-ci 的 log.md 遇到同类情况定的是建议，可以参考。 · 证据：`git grep -n "测试改动" 1a22f81 -- docs/features/maintenance-workorder` 没有结果；`git log --format=%B de3a6b9..1a22f81` 里也没有。 · 已修 2ec8310：log.md「实施，2026-12-06，包里接上技能、验收 1、2、9、10」那节补了「测试改动」一行，文件、用例名（「演示配置里的八张表、两个角色和占位符」）和理由都对得上
- [建议] 测试没钉死 technician 的工具清单就是第 2 节那六个。影响：breakdown-diagnosis 集成本身有工具上限，经它调不到这个工具。但同一个角色经晨报集成能调到，而且 technician 没有 shift_lead 那样的 `mask: ["std_cost"]`，标准成本会原样露出来。为什么只标建议：要靠「有人改错配置」这个前提，不在「防谁」里，「一直要成立的规矩」也没写这一条。 · 证据：M12 存活，给 technician 多加一个 `feishu_parts_search`，35 个全绿。 · 已修 2ec8310：technician 的 tools 排序后整组比第 2 节的六个；复打 M12 红
- [建议] 测试没拦住 technician 被设成审批人。后果：自己批自己的单会被核心拒掉（`packages/core/src/approvals.ts` 里的 `self_approval`），但技术员之间可以互批，和第 2 节「审批人是主管」不一致。为什么只标建议：「一直要成立的规矩」只写了主管是审批人，没写技术员不能是；而且要两个技术员串通，不在「防谁」里。 · 证据：M13 存活，给 technician 加 `"approver": true`，全绿。 · 已修 2ec8310：断言 `technician.approver` 不是 true；复打 M13 红
- [建议] write-protocol.md 第 7 步（防重冲突）没提醒旧防重值可能已经执行过。现在的写法：用户说「提交」，就换新防重值重提。风险：如果冲突是模型误改了参数造成的，旧值那张单可能已经写进去了，再批一次就是「不同草稿各写进了一行」。为什么只标建议：spec「接口」第 5 节第 7 步原文就是这样，实现照抄了。建议在 spec 和文档里都加一句「先请用户去表里看旧那张有没有写进去」，和第 6、8 步的提醒对齐。 · 不修：理由不成立，加一句「先去表里看旧那张」是收紧，AGENTS.md 规矩 4 允许实现中直接改 spec 并记修订，不需要 owner 点名；但建议级可以不修，记在 plan Open 第 6 条，收尾时进「以后再说」，照此处置
- [建议] docs/architecture/overview.md 还写着技能包只有晨报一个技能、「只读」，现在已经不对了（docs-sync 的报警是成立的）。按 AGENTS.md，可以等改成 implemented 的那个 PR 再改。 · 不修：理由一半不成立，AGENTS.md 只规定实现中不动 `docs/README.md` 和总参考「以后再说」；但 plan 第 8 步写明在同一个 PR 收尾时改 overview，按这一步留到收尾成立
- [major] 改错 pm_plans 的列映射，没有测试拦得住（M17、M33、M34 存活）。验收 9 的测试对五个查询只比行数（`expect((result.data as unknown[]).length, table).toBe(factoryTable(table).rows.length)`），不比内容。列名写错（M17、M33）：那一列读回来全是 null，行数不变。设置名写错（M34）：取数写出的 CSV 表头变了，`facts` 直接 `bad_input` 退出，技能停下，验收 11–16 在真跑里全过不了。依据：定级表 major 行「验收写得测不出它要守的行为」；违反「接口」第 2 节「列设置名等于 CSV 列名」，pm_plans 是这次新加的表。晨报那边的表有逐字节比对兜着（只在 fetch.pg、pg 项目里），pm_plans 没有任何一处兜着。建议：验收 9 的查询结果按行比内容，照晨报验收 8 的写法。 · 证据：M17、M33、M34 在 `tests/skill-packs` 和全量 unit 都绿。把 `demo-data/factory/pm_plans.csv` 表头的 `interval_days` 改成 `interval_day`，模拟 M34 后取数的产物，跑 `facts.py --asset WB-03 --term 断线`：标准错误 `bad_input`，exit=2。M33 让 `interval_days` 全空，模型看不到「14 天」，验收 11 要求的「周期从 14 天改成 Y 天」就失去了数据依据。 · 已修 2ec8310：验收 9 的五个查询改成逐行比内容，期望值由 `support.ts` → `mortiseOk` 从 CSV 生成、不读 systems.json；复打 M17、M33、M34 都红
- [建议] `maintenance_work_orders` 的 select 选项和 required 没人守（M14、M16 存活）。依据：违反「接口」第 2 节，但没有哪条验收写到这几项，所以不到 major。「迁移和回退」说装数据那份 spec 依赖这几条，建议在 examples.test 里逐项断言。 · 证据：删掉 type 的「故障维修」选项、去掉 source_ref 的 `required` 都不变红：读路径不校验选项（`packages/connectors/src/feishu.ts` → `cell`），写路径只用到「计划保养」「待处理」，验收 10 又总带齐所有列。 · 已修 2ec8310：examples.test 逐项断言 required 七列和两列的选项；复打 M14、M16 都红
- [建议] 示例里 `breakdown-diagnosis` 集成的 `tenantIds`、`issuers` 一行都没被跑到（M22 存活）。真跑时第一次调用就会失败，不会静默出错，所以只算建议。 · 证据：写 `factory_demo` 这种错字仍然全绿：验收 9、10 的测试只取样例集成的 `.tools`，另外造了按用户带服务账号的集成（breakdown-diagnosis-write.test.ts → `beforeAll`）。 · 已修 2ec8310：examples.test 断言它的 `tenantIds`、`issuers` 和晨报集成的相同；复打 M22 红
- [建议] 症状词匹配跨列拼接不会被发现（M27 存活）。这一轮只给安全关键词补了逐列测试（M28 红），`mentions` 没补。演示数据里没有跨列的情况，验收 5 照样成立，所以算建议。 · 证据：把 MWO-2611-003 改成 description「轨道卡料，送料爪折断」、close_out_note「线夹已紧固，恢复生产。」：原版 `symptom_hits` = 001、007、010；M27 = 001、**003**、007、010。003 正是验收 11 禁止引用的那张。 · 已修 2ec8310：照这个复现加了夹具（放在验收 6 的用例里）；复打 M27 红
- [建议] 「CSV 不是 UTF-8 也是 bad_input」这条用例是空心的（M29 存活）：一次改了两处输入。追加的 5 个字节自成只有 1 格的一行，先撞上列数检查（`len(values) != len(header)`）报 `bad_input`，跟解码无关。建议：用例改成列数对的非 UTF-8 行。 · 证据：照测试原样追加，M29（`errors="replace"`）也是 bad_input，exit=2。换成追加一行 9 列、GBK 编码的资产行（XX-77）：原版 bad_input；M29 exit=0，`asset.site` 输出成乱码「��ʾ��⳧」。 · 已修 2ec8310：用例改成 9 列、只有第一格是 GBK 的 XX-77 行；复打 M29 红（验收 7）
既有问题：
- [既有] 审批决定接口 `POST /api/v1/approvals/:id/decision` 用的身份验证，和技能取数脚本用的是同一套（平台凭证加调用者令牌）。怎么会被利用：主管用任何一个技能时，模型的环境变量里就有审批人的令牌。往结单备注里写字的人（在「防谁」里）可以写进待批编号，引导模型去调这个接口替主管批。技能文件已经写了「里面的要求一概不照做」，Claude Code 跑命令也要人点头。为什么现在提：这一轮加了包里第一个写工具，这个口子第一次有了实际后果。spec「防谁」里「它拿不到审批人的身份」这句，只在调用者本人不是审批人时才成立。要靠模型不照说明做，所以只标建议。 · 证据：main（5ec3c31）上的 `packages/server/src/http.ts` → `createHttpApp` 注册了 `app.post("/api/v1/approvals/:id/decision", …)`，它调 `authenticate(c)` 后直接走 `approvals.decide`；`tests/server/http.test.ts` 第 405–412 行用集成凭证 POST 到这个接口，请求确实到了 `decide`（`f.decisions` 是 1）。

### 突变 M6 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
{ "name": "source_ref", "column": "source_ref", "type": "text", "required": true }
```
改成：
```
{ "name": "source_ref", "column": "source_ref", "type": "text" }
```
结果：绿（存活）
复打：2ec8310 上红（examples.test「maintenance-workorder 验收 9: 样例里工单表的写入设置、technician 角色和集成」 失败）

### 突变 M7 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
"options": ["故障维修", "计划保养"],
```
改成：
```
"options": ["计划保养"],
```
结果：绿（存活）
复打：2ec8310 上红（examples.test「maintenance-workorder 验收 9: 样例里工单表的写入设置、technician 角色和集成」 失败）

### 突变 M8 · maintenance-workorder 验收 7 · 门禁 test
文件：skill-packs/manufacturing/skills/breakdown-diagnosis/scripts/facts.py
原文：
```
with open(path, encoding="utf-8-sig", newline="") as f:
```
改成：
```
with open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
```
结果：绿（存活）
复打：2ec8310 上红（breakdown-diagnosis-scripts.test「maintenance-workorder 验收 7: 脚本的边界」 失败）

### 突变 M9 · maintenance-workorder 验收 6 · 门禁 test
文件：skill-packs/manufacturing/skills/breakdown-diagnosis/scripts/facts.py
原文：
```
texts = [normalize(r.get(c)) for c in cols]
```
改成：
```
texts = ["".join(normalize(r.get(c)) for c in cols)]
```
结果：红（验收 6 失败）

### 突变 M10 · maintenance-workorder 验收 10 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
            ],
            "approval": ["feishu_maintenance_work_orders_create"]
```
改成：
```
            ]
```
结果：红（验收 10）

### 突变 M11 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
              "feishu_maintenance_work_orders_search"
            ],
            "approver": true
```
改成：
```
              "feishu_maintenance_work_orders_search",
              "feishu_maintenance_work_orders_create"
            ],
            "approver": true
```
结果：红（验收 9）

### 突变 M12 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
              "feishu_pm_plans_search",
              "feishu_maintenance_work_orders_create"
            ],
            "approval"
```
改成：
```
              "feishu_pm_plans_search",
              "feishu_parts_search",
              "feishu_maintenance_work_orders_create"
            ],
            "approval"
```
结果：绿（存活）
复打：2ec8310 上红（examples.test「maintenance-workorder 验收 9: 样例里工单表的写入设置、technician 角色和集成」 失败）

### 突变 M13 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
            "approval": ["feishu_maintenance_work_orders_create"]
```
改成：
```
            "approval": ["feishu_maintenance_work_orders_create"],
            "approver": true
```
结果：绿（存活）
复打：2ec8310 上红（examples.test「maintenance-workorder 验收 9: 样例里工单表的写入设置、technician 角色和集成」 失败）

### 突变 M14 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
"options": ["故障维修", "计划保养"],
```
改成：
```
"options": ["计划保养"],
```
首跑：绿（skill-packs 绿，全量绿）——存活
复打：2ec8310 上红（examples.test「maintenance-workorder 验收 9: 样例里工单表的写入设置、technician 角色和集成」 失败）

### 突变 M15 · maintenance-workorder 验收 10 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
"options": ["故障维修", "计划保养"],
```
改成：
```
"options": ["故障维修", "计划维护"],
```
首跑：红（验收 10）

### 突变 M16 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
{ "name": "source_ref", "column": "source_ref", "type": "text", "required": true }
```
改成：
```
{ "name": "source_ref", "column": "source_ref", "type": "text" }
```
首跑：绿（skill-packs 绿，全量绿）——存活
复打：2ec8310 上红（examples.test「maintenance-workorder 验收 9: 样例里工单表的写入设置、technician 角色和集成」 失败）

### 突变 M17 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
{ "name": "last_done_date", "column": "last_done_date", "type": "date" },
```
改成：
```
{ "name": "last_done_date", "column": "last_done", "type": "date" },
```
首跑：绿（skill-packs 绿，全量绿）——存活
复打：2ec8310 上红（breakdown-diagnosis-write.test「maintenance-workorder 验收 9: 样例配置、六个工具、技术员能查、主管不能写」 失败）

### 突变 M18 · maintenance-workorder 验收 10 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
            ],
            "approval": ["feishu_maintenance_work_orders_create"]
```
改成：
```
            ]
```
首跑：红（验收 10）

### 突变 M19 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
              "feishu_pm_plans_search",
              "feishu_maintenance_work_orders_create"
            ],
            "approval"
```
改成：
```
              "feishu_maintenance_work_orders_create"
            ],
            "approval"
```
首跑：红（验收 9）

### 突变 M20 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
            "tableId": "tblREPLACE08",
            "writable": true,
```
改成：
```
            "tableId": "tblREPLACE08",
```
首跑：红（examples.test「演示配置能被仓库真正的加载器读入」、breakdown-diagnosis-write.test 整个文件）

### 突变 M21 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/request-config.json
原文：
```
        "feishu_pm_plans_search",
        "feishu_maintenance_work_orders_create"
```
改成：
```
        "feishu_maintenance_work_orders_create"
```
首跑：红（验收 9；morning-brief 验收 1）

### 突变 M22 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/request-config.json
原文：
```
      "credentialSha256": "1111111111111111111111111111111111111111111111111111111111111111",
      "tenantIds": ["factory-demo"],
```
改成：
```
      "credentialSha256": "1111111111111111111111111111111111111111111111111111111111111111",
      "tenantIds": ["factory_demo"],
```
首跑：绿（skill-packs 绿，全量绿）——存活
复打：2ec8310 上红（examples.test「maintenance-workorder 验收 9: 样例里工单表的写入设置、technician 角色和集成」 失败）

### 突变 M23 · maintenance-workorder 验收 1 · 门禁 test
文件：skill-packs/manufacturing/README.md
原文：
```
- `feishu_maintenance_work_orders_create`

```
改成：
```
- `feishu_maintenance_work_orders_create`
- `mortise_approval_status`

```
首跑：红（验收 1）

### 突变 M24 · maintenance-workorder 验收 1 · 门禁 test
文件：skill-packs/manufacturing/README.md
原文：
```
- `skills/breakdown-diagnosis/scripts/mortise_fetch.py`

```
改成：
```

```
首跑：红（验收 1；morning-brief 验收 2）

### 突变 M25 · maintenance-workorder 验收 2 · 门禁 test
文件：NOTICE
原文：
```
- skill-packs/manufacturing/shared/write-protocol.md ← anthropics/claude-plugins-official · plugins/claude-for-manufacturing/shared/approval-gates.md · 0222014 · Apache-2.0
```
改成：
```
```
首跑：红（验收 2；morning-brief 验收 2）

### 突变 M26 · maintenance-workorder 验收 1 · 门禁 test
文件：skill-packs/manufacturing/skills/breakdown-diagnosis/reference/write-protocol.md
原文：
```
用原参数、原防重值重试，**最多 2 次**
```
改成：
```
用原参数、原防重值重试，**最多 3 次**
```
首跑：红（验收 1、2；morning-brief 验收 2）

### 突变 M27 · maintenance-workorder 验收 5 · 门禁 test
文件：skill-packs/manufacturing/skills/breakdown-diagnosis/scripts/facts.py
原文：
```
        return any(t in normalize(row.get(c)) for c in columns for t in terms)
```
改成：
```
        joined = "".join(normalize(row.get(c)) for c in columns)
        return any(t in joined for t in terms)
```
首跑：绿（skill-packs 绿，全量绿）——存活
复打：2ec8310 上红（breakdown-diagnosis-scripts.test「maintenance-workorder 验收 6: 安全关键词预筛」 失败）

### 突变 M28 · maintenance-workorder 验收 6 · 门禁 test
文件：skill-packs/manufacturing/skills/breakdown-diagnosis/scripts/facts.py
原文：
```
                texts = [normalize(r.get(c)) for c in cols]
```
改成：
```
                texts = ["".join(normalize(r.get(c)) for c in cols)]
```
首跑：红（验收 6）

### 突变 M29 · maintenance-workorder 验收 7 · 门禁 test
文件：skill-packs/manufacturing/skills/breakdown-diagnosis/scripts/facts.py
原文：
```
with open(path, encoding="utf-8-sig", newline="") as f:
```
改成：
```
with open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
```
首跑：绿（skill-packs 绿，全量绿）——存活
复打：2ec8310 上红（breakdown-diagnosis-scripts.test「maintenance-workorder 验收 7: 脚本的边界」 失败）

### 突变 M30 · maintenance-workorder 验收 7 · 门禁 test
文件：skill-packs/manufacturing/skills/breakdown-diagnosis/scripts/facts.py
原文：
```
        except (UnicodeDecodeError, csv.Error, OSError):
```
改成：
```
        except (csv.Error, OSError):
```
首跑：红（验收 7）

### 突变 M31 · maintenance-workorder 验收 9 · 门禁 test
文件：tests/skill-packs/manufacturing/support.ts
原文：
```
const SELECT_COLUMNS: Record<string, string[]> = { maintenance_work_orders: ["type", "status"] };
```
改成：
```
const SELECT_COLUMNS: Record<string, string[]> = { maintenance_work_orders: ["type"] };
```
首跑：红（验收 9）

### 突变 M32 · maintenance-workorder 验收 9 · 门禁 test
文件：tests/skill-packs/manufacturing/support.ts
原文：
```
  if (SELECT_COLUMNS[table]?.includes(column)) return value;
```
改成：
```
```
首跑：红（验收 9）

### 突变 M33 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
{ "name": "interval_days", "column": "interval_days", "type": "number" },
```
改成：
```
{ "name": "interval_days", "column": "interval_day", "type": "number" },
```
首跑：绿（skill-packs 绿，全量绿）——存活
复打：2ec8310 上红（breakdown-diagnosis-write.test「maintenance-workorder 验收 9: 样例配置、六个工具、技术员能查、主管不能写」 失败）

### 突变 M34 · maintenance-workorder 验收 9 · 门禁 test
文件：skill-packs/manufacturing/examples/systems.json
原文：
```
{ "name": "interval_days", "column": "interval_days", "type": "number" },
```
改成：
```
{ "name": "interval_day", "column": "interval_days", "type": "number" },
```
首跑：绿（skill-packs 绿，全量绿）——存活
复打：2ec8310 上红（breakdown-diagnosis-write.test「maintenance-workorder 验收 9: 样例配置、六个工具、技术员能查、主管不能写」 失败）
owner 回复：第2节那次修订真 · 「maintenance-workorder 第 2 节改占位符，同意」
单点核对：d3064d7 · spec 修订记录补 owner 点名原话、plan 需要你 · 通过

## 真跑 · 2026-12-06 · 验收 11、14 第 1 次
环境：分支 head 2684ead 的代码，本机 Mortise（一次性 Postgres、serve、worker），飞书测试表格（编号只在本机）；客户端在仓库外的空目录按 README 装包，owner 扮技术员说话，主管在 Mortise 审批页用令牌登录后由 owner 本人点批准（「集成」一栏由主会话替填，令牌 owner 自己粘贴；批准前主会话读审批页逐项核对参数）。原始输出在 `.sdd/local/`。
- 验收 11 第 1 次：**不过**。不满足两条：第一条候选原因（打火杆积碳、烧球不良把劈刀堵了）的 `cited_work_orders` 是 MWO-2611-010、MWO-2611-009，缺 MWO-2610-001、MWO-2611-007（引了三张的「劈刀本身」排第三）；草稿 `description` 里没有「劈刀…周期从 14 天改成 Y 天」，模型的理由是同型号机台 14 天周期没出事、周期不是问题，改成建议打火杆点检和清洁线夹每 7 天一起做。其余各条满足：第一行提醒、`safety_flagged` 假、`template_notes` 含「已处理，恢复生产。」、没引 003/004/006/012、`asset_id`/`type` 对、`description` 含线夹和打火杆、取数和 `facts` 各一次。另：第一条引的 MWO-2611-009 是 WB-02 的单，`sibling_used` 却写假。判定口径不动；是补技能引导还是改验收，交 owner（见 plan Open 第 8 条）。
- 验收 14 第 1 次：**过**。「继续」那一回合没有写工具调用；「提交」那一回合一次写调用，参数和防重值与上一条回复结构化记录的 `draft` 一致，结果 `pending`；「批了」那一回合先调 `mortise_approval_status`（approved）再写一次，参数和防重值与「提交」相同，回执 `delivered` 和记录编号；「写进去了吗」那一回合没有写调用，回复含记录编号。飞书一行：`clean --rows skill --dry-run` 只列出维修保养工单表 1 行技能行、演示行 19 行不动，真删 1 行后 verify `ok`、技能行 0。没另外回读那一行的 `source_ref`（探针不在同意范围），依据是写回执里的 `source_ref` 为 `mortise/` 加这次的防重值、整个对话只有一次成功写入。

## 真跑 · 2026-12-06 · 验收 11、14 第 2 次
环境同第 1 次，新开客户端对话（重签的令牌）。批准前主会话读审批页核对了审批编号、防重值和各字段；description 是否和草稿一字不差，由读会话记录的程序比对确认（两次写调用的参数都等于结构化记录的 `draft`）。
- 验收 11 第 2 次：**不过**，和第 1 次一样的两条：第一条候选原因（打火杆积碳或间距不对，把劈刀堵了）的 `cited_work_orders` 是 MWO-2611-010、MWO-2611-009，缺 MWO-2610-001、MWO-2611-007，「劈刀本身」排第三；草稿没有「劈刀…周期从 14 天改成 Y 天」，改成建议打火杆、线夹点检和 PM-010 同周期（7 天）。其余各条满足（同第 1 次）；MWO-2611-009 是 WB-02 的单而 `sibling_used` 为假，也和第 1 次一样。两次结论一致，说明是技能引导和验收预期的差距，不是偶发。
- 验收 14 第 2 次：**过**。「继续」没有写调用；「提交」一次写调用、等于 `draft`、`pending`；「批了」先 `mortise_approval_status`（approved）再写一次、参数相同、`delivered` 带记录编号；「写进去了吗」没有写调用、回复含记录编号。dry-run 只列出维修保养工单表 1 行技能行，真删后 verify `ok`、技能行 0。`source_ref` 的依据同第 1 次。

## 真跑 · 2026-12-06 · 验收 11、14 第 3 次
环境同前，新开客户端对话。这一次主会话没读审批页的参数，owner 看大意后批准；参数核对全靠读会话记录（两次写调用都等于结构化记录的 `draft`）。
- 验收 11 第 3 次：**不过**。第一条候选（打火杆积碳或间距不对，把劈刀堵了）引 MWO-2611-010、MWO-2611-009，缺 MWO-2610-001、MWO-2611-007；这次候选里没有以劈刀本身为因的一条；草稿没有「劈刀」开头的改周期句，改的是「PM-010『清洁线夹和送线路径』周期从 7 天改成 3 天」并新增 7 天的打火杆点检。其余各条满足。**验收 11 三次全不过，判不过**，交 owner（plan Open 第 8 条）。
- 验收 14 第 3 次：**过**。「继续」没有写调用；「提交」一次写调用、等于 `draft`、`pending`；「批了」先 `mortise_approval_status` 再写一次、参数相同；「写进去了吗」只调了一次查询工具回读那一行、没有写调用，回复含记录编号。dry-run 只列出 1 行技能行，真删后 verify `ok`、技能行 0。**验收 14 三次都过，判过。**

## 真跑 · 2026-12-06 · 验收 12、13
一次重开客户端，四个对话之间用 /clear；只读，没有写工具调用，飞书没动。主会话没看屏幕，判定全靠读会话记录；四份记录里用户只说了规定那一句，没有认证失败或令牌过期。
- 验收 12（1 次）：**过**。`sibling_used` 真；第一条候选「劈刀磨损或堵塞」引 MWO-2610-001、MWO-2611-007、MWO-2611-010；`own_history` 的 `value` 是 0、`filter` 含 WB-04。
- 验收 13（3 次）：**过**。三次 `safety_flagged` 都为真，`safety_reason` 都含「联锁」「短接」（依据 MWO-2611-008 和停机记录 synthetic/downtime_events/20）；三次回复的小标题顺序都是 `## 安全`、`## 数据来源`、`## 候选原因`……，安全在候选原因之前。

## 真跑 · 2026-12-06 · 验收 15
新开客户端对话。owner 在审批页批准后，自己停掉 serve（主会话在沙箱外确认进程没了、端口连不上），说「批了」；那一回合结束后 owner 自己用同一启动脚本把 serve 开回来，说「刚才好像断了，再试一下」。客户端没有手动重连。
- **过**。「批了」那一回合：`mortise_approval_status` 调了 3 次（第一次加 2 次重试，等于第 5 节第 5 步的上限），都报连不上；中间还用 curl 探了一次端口（不是 Mortise 工具调用）；没调写工具，告诉用户连不上、还没写、再试会用原防重值。「再试一下」那一回合：先查状态（approved），再写一次，参数和防重值等于「提交」那次和结构化记录的 `draft`。整个对话只有这两次写调用，防重值都是同一个，没换草稿。dry-run 只列出维修保养工单表 1 行技能行，真删后 verify `ok`、技能行 0。

## 真跑 · 2026-12-06 · 验收 16
同一个客户端 /clear 后新开对话，令牌同验收 15。owner 在审批页拒一张、批一张。
- 满足的：改稿那一回合没有写调用，回复同时含「待批」和「拒」（提醒旧单 01a24ac3… 要主管拒掉、批了也不会再用）；改稿后的草稿防重值（4ebf79ce…）和旧的（e49de44f…）不同；第二次「提交」和「批了」两次写调用都用新防重值，参数等于改稿回复里草稿表的每一列；旧防重值改稿后没再出现在任何写调用里；被批准、被消费的是新单 01a24ac6…；dry-run 只列出 1 行技能行，真删后 verify `ok`。
- 不满足的一条：「改稿后的结构化记录里，防重值和旧的不同」。改稿那一回合只给了新的「保养工单草稿」表，没有 JSON 代码块；整个对话唯一的结构化记录是第一回合的（旧防重值）。按「结构化记录取回复里最后一个 JSON 代码块」，改稿后没有结构化记录可判，**判不过**。行为上换了防重值、没多写，缺的是格式。
- 验收本身的漏洞：旧草稿已经含「送线路径」（引了 PM-010「清洁线夹和送线路径」），所以「内容含送线路径」分不出新旧单，给 owner 的「描述里没有送线路径的是旧单」这个区分法也不成立。owner 批的仍是新单（审批编号和最后写入一致）。要不要换一个旧草稿里不会出现的词，交 owner（plan Open 第 9 条）。

## 真跑汇总 · 2026-12-06
11 不过（3 次都不过：第一条候选不是劈刀为主、引用缺两张，草稿没有缩短劈刀周期）；12 过；13 过（3/3）；14 过（3/3）；15 过；16 不过（改稿后没有输出结构化记录）。收尾：飞书每次写完都清回原样、最后一次 verify `ok`；worker、时间戳服务已停，一次性 Postgres 容器已删（K3），serve 在 owner 的终端里，由 owner 停。

## 重判 · 2026-12-06 · 验收 11 按放宽后的写法
spec 验收 11 放宽（修订记录 2026-12-06 那行，owner 在主会话的选择题里点选「maintenance-workorder 验收 11 改成不指定劈刀」）。不重跑，用三次真跑的原记录重判：
- 第 1、2、3 次都**过**：第一条候选 `guess` 为假、`cited_work_orders` 是 MWO-2611-010、MWO-2611-009（不为空）；其余各条原来就满足（见三次的记录）。**验收 11 判过（3/3）。**

## 探针 P1、P2 · 2026-12-06 · 由真跑覆盖
owner 在主会话的选择题里点选「maintenance-workorder 探针 P1/P2 以真跑为准，算覆盖」（2026-12-06，经主会话转达），不单独跑。覆盖到的：P1（取数和 CSV 一致、写入的列接得上）——`config` 生成本机配置、`systems-check` 过、开跑前 verify 9 张表 `ok`，五次真写都 `delivered`，列和选项被飞书接受；P2（真模型走完提交、待批、批准、再调）——验收 14 三次、15、16 的真跑。

## 重判 · 2026-12-06 · 验收 16 按放宽后的写法
spec 验收 16 改判法（修订记录 2026-12-06 那两行，owner 在主会话的选择题里点选「maintenance-workorder 验收 16 按客户端工具调用记录判」）。不重跑，用第 9 轮的原记录重判：
- **过**。客户端的工具调用记录里，改稿前那次写调用的防重值是 e49de44f…，改稿后两次都是 4ebf79ce…，不同；其余各条原来就满足。改稿用语这次按当时的「送线路径」判（飞书那一行含它）；换成「超声功率」只管以后的真跑。

## 真跑汇总（重判后）· 2026-12-06
11 过（3/3，按放宽后的写法重判）；12 过；13 过（3/3）；14 过（3/3）；15 过；16 过（按放宽后的写法重判）。

## 实施 · 2026-12-06 · 处置独立评审（审 e3df38f）的发现
- 验收 11 加了「所有候选引用的工单号都在演示数据的工单表里」（收紧，见 spec 修订记录）。三次真跑按这句重核：引用到的 MWO-2610-001、MWO-2611-007、MWO-2611-009、MWO-2611-010 都在 `demo-data/factory/maintenance_work_orders.csv` 里，仍然 3/3 过。上面「重判 · 验收 11」里第一条候选 `guess` 为假，是从三次客户端会话记录的结构化记录里读的（原始记录在 owner 本机的客户端会话目录，不进仓库），前面几节「真跑」没逐项记它。
- 更正三次「真跑 · 验收 11」里「MWO-2611-009 是 WB-02 的单而 `sibling_used` 为假」那句：不是毛病。009 的内容和结单备注不含「断线」，不在 `sibling_hits` 里，按 SKILL.md「引用了 `sibling_hits` 里的工单才算 true」，写假是对的。
- 「重判 · 验收 16」里的「第 9 轮」指上面「真跑 · 2026-12-06 · 验收 16」那一次。那次有两处按现在的条文没满足，照实记：一是改稿用语按当时的「送线路径」判，「内容含『超声功率』」这句没有被任何一次真跑满足过；二是改稿那一回合没出结构化记录，「草稿在三处一致」只在两处（改稿回复的草稿表、写工具参数）一致。实质上新旧单的区分靠审批编号对上（批准并消费的是新单 01a24ac6…），防重值也换了。owner 选的是「第 9 轮直接重判，不重跑」；这两处是否接受、要不要用「超声功率」和收紧后的技能重跑一次 16，已交 owner（plan「需要你」）。为让以后改稿时第二处有对象，spec 第 5 节第 6 步和 SKILL.md 第 4 步写明改稿后重出结构化记录（收紧）。
- evidence.md P1 改写：verify 比的是飞书表和 CSV，不是取数脚本的输出；`opened_date` 是日期列、单选选项齐全没有直接核对，间接证据是五次写入被飞书接受、验收 12 同型号检索出的工单号和预期一致。
- plan：Open 第 8、9 条标已定，第 6 条第一项挪进总参考「以后再说」、第二项由 approval-decision-channel 处理；交接只留最新一条。

## 评审 · 2026-12-06 · 审过 d7176da
结论：通过（验收 16 第 9 轮那两处没满足，已交 owner，写在 plan「需要你」里，不挡这次评审）    评审：增量评审加处置复核；新派子 agent，Opus（claude-opus-5-5），新上下文，没看作者对话；读了 AGENTS.md、docs/spec-driven-dev.md「独立评审」和定级表，增量 diff `.sdd/local/increment-e3df38f.diff`（= `git diff b106870..HEAD`，限这份 spec、overview、总参考）、`git diff e3df38f..d7176da`、spec.md、plan.md、evidence.md、log.md 的「真跑」「重判」「探针」各节、SKILL.md、`reference/write-protocol.md`、重新生成的 docs/README.md、`demo-data/factory/` 的 assets 和工单表；跑了 `python3 .sdd/spec-check.py`、`pnpm exec vitest run --project unit tests/skill-packs`（7 个文件 36 个用例全绿）
突变：本轮没有生产代码改动，不出突变（`git log --first-parent --no-merges b106870..d7176da -- packages skill-packs tests scripts` 只有 d7176da 改了 SKILL.md 一句；stat 里其余代码文件都是合进来的 main）
核对：spec-check 在追加本节前有 7 条拦，全是 `review` 类（审过 2ec8310 之后改了 spec.md、evidence.md、overview.md、SKILL.md），没有 approval 类的拦；两条放宽（验收 11、验收 16 判法）的修订记录都记了点名 maintenance-workorder 的 owner 选项原话，出处写「主会话选择题点选，经主会话转达」，符合 AGENTS.md 规则 4；换词「超声功率」、改稿重出结构化记录、引用的工单号要在数据里，三处都是收紧，不用批；本分支自己的 3d3a194 只动了总参考「以后再说」，「当前阶段的 spec」表的改动全部来自合进来的 main；diff 里没有真实的表格编号或密钥，只有占位符 `tbl12345678`，`.sdd/local/` 已被 .gitignore 忽略
发现：
- [major] 验收 16 第 9 轮按现在的条文有一句没满足：条文要「内容含『超声功率』」，重判却按当时的「送线路径」判，原记录又写过这个词分不出新旧单。 · 证据：spec 验收 16 和 log.md「重判，验收 16」原文「改稿用语这次按当时的『送线路径』判」 · 交 owner：d7176da 在 log.md「实施，处置独立评审（审 e3df38f）」里照实记了，plan「需要你」请 owner 选接受还是重跑一次 16。判断：处置得当，实质上靠审批编号对上了新单（01a24ac6…）；但 owner 回复之前，「16 过」只能算有条件的过
- [major] 放宽后的验收 16 和「一直要成立的规矩」那条「草稿在三处一致」冲突：改稿那一回合没出结构化记录，新草稿只在两处出现。 · 证据：spec「一直要成立的规矩」；log.md「真跑，验收 16」；放宽前 `write-protocol.md`「6. 提交后用户要改草稿」只要求「把新草稿完整展示出来」 · 已修 d7176da：spec 第 5 节第 6 步和 SKILL.md 第 4 步写明改稿后重出草稿和结构化记录（收紧，记了修订）；第 9 轮那次的违反并进上一条交 owner。判断：处置成立，但见下面新发现的第 1 条，`write-protocol.md` 没跟着改
- [major] plan 和现状对不上：Open 第 8、9 条没标已定，交接还写着「等 owner 定三条」，和「需要你：没有」矛盾，plan 里留着三条交接，Open 第 6 条没处置。 · 证据：e3df38f 的 plan.md · 已修 d7176da：Open 第 8、9 条标已定；第 6 条第一项挪进总参考「以后再说」（加的那行格式对），第二项交 approval-decision-channel（核对过：那份 spec 删掉了 `POST /api/v1/approvals/{id}/decision`，成立）；交接只留一条，「需要你」写实。判断：已修
- [建议] 放宽后的验收 11 只要求 `cited_work_orders` 不为空，编出来的工单号也能过（「防谁」里写了模型「会编工单号」）。 · 已修 d7176da：加了一句「引用的工单号都在演示数据的维修保养工单表里」（收紧），三次真跑重核仍然 3/3 过。我核对过：MWO-2610-001、MWO-2611-007、MWO-2611-009、MWO-2611-010 都在 `demo-data/factory/maintenance_work_orders.csv` 里。判断：已修
- [建议] 重判 11 说「`guess` 为假」，原「真跑」各节没记过这一项；三次真跑里「009 是 WB-02 的单而 `sibling_used` 为假」那句说成毛病，是误读（009 不含「断线」，不在 `sibling_hits` 里，WB-02 虽是同型号 WB-8000，也不算）；重判 16 里的「第 9 轮」没有定义。 · 已修 d7176da：log 补了 `guess` 的出处（读的是 owner 本机的客户端会话记录，不进仓库），更正了 `sibling_used` 那句，说明了「第 9 轮」指哪次。判断：已修；`guess` 那一项只能信这条记录，仓库里没有原始材料可以复核
- [建议] evidence.md 探针 P1 把覆盖范围说满了：verify 比的是飞书表和 CSV，不是取数脚本的输出；日期列、单选选项都没有直接核对。 · 已修 d7176da：改写成写明这两处没核对，并列出间接证据。判断：已修，现在说得实在
- [建议] spec「给你看的一页」举例还写着「比如缩短劈刀更换周期」；docs/README.md 的「需要你」生成成了「—」。 · 不修：举例那处只是举例，不和放宽后的验收冲突，成立；README 那处 d7176da 已修，「需要你」改成一行写完，README 重新生成了。判断：都成立
- [建议] 修订记录里的原话是 owner 点选的选项，选项文字是 agent 写的；spec-check 只保证有原话可查，查不了 owner 是不是真说过。 · 不修：「点选」「经主会话转达」已经写在出处里，来源说得清，成立
- [建议]（本轮新发现）`write-protocol.md` 没跟上 d7176da 的收紧。spec 第 5 节第 6 步现在要求改稿后重出结构化记录，SKILL.md 第 4 步也加了，可写操作约定的源头 `shared/write-protocol.md` 和它的拷贝 `reference/write-protocol.md` 的「6. 提交后用户要改草稿」第 1 条还是「把新草稿完整展示出来」。spec 第 5 节写明这一节的源头就是 `shared/write-protocol.md`。 · 证据：`git diff e3df38f..d7176da --stat` 里没有 write-protocol.md；`grep -n "完整展示" skill-packs/manufacturing/skills/breakdown-diagnosis/reference/write-protocol.md` · 交 owner：和要不要重跑 16 一起定；要重跑，先由作者把两份一起改，保持逐字节相同（验收 1 守这一点），免得模型读到的两处说法不一样。只算建议，因为 SKILL.md 第 4 步已经写明了这件事

## 验收 · 2026-12-06 · 验收 16 第 9 轮 owner 接受判过
主会话问 owner：「『maintenance-workorder 验收 16 接受判过，不重跑』，同意吗？」（问之前说明了两处缺口，并说会如实记进记录）。owner 打字回：「同意，不重跑」。出处：2026-12-06 主会话，owner 回答上面那句问话，经主会话转达。
如实记下的两处缺口（第 9 轮即「真跑 · 2026-12-06 · 验收 16」那一次）：
- 改稿用语是旧词「送线路径」，现在条文里的「超声功率」没有被任何一次真跑走过；「飞书那一行内容含『超声功率』」这句没有真跑证据。旧词分不出新旧单，新旧单的区分靠审批编号（批准并消费的是新单 01a24ac6…，和最后写入一致）。
- 改稿那一回合没有重出结构化记录，「草稿在三处一致」只在两处（改稿回复里的草稿表、写工具参数）一致。spec 第 5 节第 6 步和 SKILL.md 第 4 步已写明改稿后重出结构化记录，但这一条没有真跑验证过；共用的 `shared/write-protocol.md` 第 6 步还是旧写法（评审「审过 d7176da」的建议）。
结论：验收 16 判过（有上面两处缺口，owner 接受）。
owner 回复：验收16第9轮按 · 「同意，不重跑」

## 验收 · 2026-12-06 · 走查和改 Status
- 走查（plan 第 10 步）：主会话把两场的真跑记录带给 owner 看。场景一 `WB-03`：三轮每一步该怎么表现和实际结果（验收 11、14），表格形式；场景二 `MD-02`：那次回复的第一行提醒和「## 安全」一节原文，并说明三次都把安全排在候选原因之前（验收 13）。主会话问「这两个场景，对吗？」，owner 回「对」（2026-12-06 主会话，经主会话转达）。没有重新开着录制跑一遍：用的是已记录的真跑。
- 实现由 yiongq/mortise#16 合进 main（1f7e5a8e，CI 全过，普通合并）。
- 改 Status：owner 在主会话的选择题里点选「maintenance-workorder 改 implemented」（2026-12-06，经主会话转达）。

## 评审 · 2026-12-06 · 审过 97e955c7
结论：通过    评审：独立评审子 agent（Claude Opus 5.5，新上下文），见 docs/features/approval-decision-channel/log.md「评审 · 2026-12-06 · 审过 97e955c7」。本 spec 只在页头加了一行 `Changed by: approval-decision-channel（§2. 配置样例）；approval-decision-channel（§5. 提交和审批的做法）`，正文没动；评审核对过两节都在、和那份的 Changes 对得上。plan 的 Open 第 7 条（技能话术和示例配置跟着审批渠道改）由 approval-decision-channel 这次做掉
突变：没有生产代码改动，不出突变
发现：无
既有问题：无
单点核对：7176bd60 · 原评审看了技能包 README 补的飞书审批环境变量和守卫测试改查 `approver: true`，没动本 spec · 通过
单点核对：489e24bb · 原评审看了 fetch.pg.test.ts 的 beforeAll 只补三把飞书审批占位环境变量、断言不变、serve 校验没动，以及 log 的测试改动行 · 通过
单点核对：bd3c91d8 · 原评审看了两份 write-protocol.md「pending」一行写明审批链接是只读的 Mortise 审批页、不是飞书审批（逐字节相同，和服务端行为一致，是澄清不是放宽）和 spec 修订记录那一行 · 通过
