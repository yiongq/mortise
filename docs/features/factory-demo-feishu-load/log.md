# factory-demo-feishu-load · log

只往后追加，不改旧条目，也不删行。

## 实施 · 2026-12-06
写 spec 之前的调研和核查，没有写实现代码，没有调飞书。
- 档位：owner 确认 heavy。调研规模先报给 owner（3 个 Sonnet 子 agent，只读公开文档），同意后才跑。
- 调研两路，各一个 Sonnet 子 agent，读飞书官方文档（文档页网址后加 `.md` 取原文）和官方 Go SDK：建表和字段（`research/tables-and-fields.md`）；批量写、删行和权限（`research/batch-records-and-permissions.md`）。
- 对抗核查：另一个 Sonnet 子 agent 不看两份调研稿，自己取原文核 evidence.md 的 E1 到 E9。结果：数字、权限名、错误码没有一条被推翻；13 处措辞偏松或漏写，都照它的意见改了（批量新增「全成或全败」概述页写了只是没实测；1254291 的延迟建议只在批量新增页；基础版 2,000 行可再领 1.8 万；应用建的表格「人看不到」是推断不是原话；开了高级权限查询可能返回空，等）。E10 是本仓库的代码，起草的会话自己读的。
- 核查带出一条写进 spec 的限制：表格开了高级权限而应用不是「可管理」时查询成功但返回空，脚本会当成空表再装一遍。
- 这个 worktree 提交前类型检查不过，是没装依赖（找不到 `pg` 等），和文档改动无关；`CI=true pnpm install --frozen-lockfile --prefer-offline` 在沙箱外跑通（沙箱里删不掉依赖目录里的一个文件）。

## 挑刺评审 · 2026-12-06 · 审过 fc74ca87
结论：不通过    评审：新派子 agent，Opus，新上下文；读了 spec、decisions、evidence、plan，两份技能 spec 的相关节、连接器代码、演示数据、晨报实现分支的配置样例；六个角度（对照需求、收敛、安全、测试、范围、内部一致）
突变：无（审 spec）
小程序：`node docs/features/factory-demo-feishu-load/research/converge-model.mjs`。它按 fc74ca87 的 spec 给 `load` 建模，试了 1,620 种中断（三种故障 × 每个写请求 × 86 种初始状态），不带故障再跑一次全部收敛；它的后几行输出（新表自带空行第一次退出 14、验收 9 到不了 200）是下面两条发现的证据，对应的是 fc74ca87，不是修过的 spec。
发现：
- [blocker] log.md 不存在，plan 和 evidence 却说记录都在里面 · 证据：fc74ca87 里没有这份 log.md，plan「当前」写「记录在 log.md」 · 已修 88a98b0b：plan 那句是按做完后的样子提前写的；本文件在评审之后建，记了调研、核查和这一轮评审，可测性试译做完再追加
- [blocker] 「不防什么」没全写进「代价和已知限制」，也缺为什么不防、谁兜底 · 证据：spec-driven-dev.md「spec 的节」的原文对照 fc74ca87 的两节 · 已修 88a98b0b：四条都补了原因和兜底，「代价和已知限制」加了填错表格、协作者冒用出处前缀会被删、有密钥的人三条
- [blocker] 删行的能力是 agent 自定的，D2 没有「不开删除权限」的最小选项 · 证据：决策卡规矩「删数据」「碰权限」要出卡，问要不要做的卡要有最小项 · 已修 88a98b0b：补了 D4 出给 owner（含「不删、只补缺的行」一项），owner 选 A
- [major] verify 和 load 第 5 步经连接器读，和第 6 节的请求层对不上（换令牌次数、重试、退出码、`execute` 的参数） · 证据：`packages/connectors/src/feishu.ts` 的令牌缓存、10 秒时限和读不重试，对照 fc74ca87 第 5、6 节 · 已修 88a98b0b：第 5 节写明经连接器的读用连接器自己的令牌和时限、不走第 6 节的重试，任何抛错都是退出码 14 带原因词，写明调用者和 `tx` 的占位；第 6 节改成换令牌两次
- [major] 新表自带空行时第一次 load 必然退出 14，P1 预先写的处置是错的 · 证据：小程序输出 · 已修 88a98b0b：第 4 节第 3 步建完每张表读一次它的行；P1 的处置跟着改
- [major] 验收 9「请求数超过 200」的情形到不了 200 · 证据：小程序数出 86、176、182 · 已修 88a98b0b：改成从验收 4 改坏后的状态跑、每个请求先回 5 次 1254291
- [major] 验收 15 会把真实编号写进公开仓库 · 证据：验收 15「原样记进 log.md」对照规矩最后一条和 D3 · 已修 88a98b0b：原样输出存 `.sdd/local/walkthrough/factory-demo-feishu-load/`，log.md 和 evidence.md 里打码；规矩那一条写明
- [major] 「空行」的定义会删掉协作者只填在多出来的列里的行 · 证据：复现步骤（加「备注」列和一行只填备注的） · 已修 88a98b0b：空行改成飞书返回的这一行一格都没有值，读行不带 `field_names`；验收 7 加这一种
- [major] 三条规矩没有验收守着（别的表不读不写、`config` 不发写请求、请求只有七种） · 证据：逐条对照验收 · 已修 88a98b0b：验收的公共前提里放一张清单外的表并要求每条验收结束时两项都成立；验收 12 断言请求种类
- [建议] 验收 4「没被改坏的行 record_id 都没变」在随机编号下不成立 · 证据：小程序 102/200 · 已修 88a98b0b：把被复制的那一对排除在外，一页的「只动有问题的那几行」改成「没问题的行不动」
- [建议] 一页和正文几处对不上（五个子命令、没有选错难退的、约 50 次、9 张表和 `zz_probe`、dry-run 的 `created`） · 证据：原文对照 · 已修 88a98b0b
- [建议] plan 第 8 步改样例会弄红晨报的 pg 测试 · 证据：晨报实现分支的 `feishuCell` 对非日期非数字列一律给文本分段 · 已修 88a98b0b：第 8 步写上同时改夹具并跑 `pnpm test:pg`
- [建议] 验收 14 写成「仓库里有…时」会测空 · 无证据 · 已修 88a98b0b：改成必须有这个文件
- [建议] 表格编号填成别的表格时会在那里建表写行 · 无证据 · 已修 88a98b0b：写进「不防什么」和「代价和已知限制」，提示先跑 `--dry-run`；不加显式选项（多一个机制，D1 已定表格由 owner 新建）
- [建议] 飞书应答里的编号没校验，`page_token` 没编码 · 证据：`new URL` 把 `%2e%2e` 归一后的地址 · 已修 88a98b0b：第 6 节加格式校验和编码，验收 10 加一种
- [建议] 输出的 `refs` 会带出协作者写的文字 · 无证据 · 已修 88a98b0b：只列 CSV 里有的
- [建议] 列出数据表、列出字段没翻页 · 无证据 · 已修 88a98b0b
- [建议] `config --out` 不限位置 · 无证据 · 不修：只算建议；运维手册建议放 `.sdd/local/`，第 5 节加了这一句
- [建议] 验收 5 没写 `load` 的退出码 · 无证据 · 已修 88a98b0b：写明退出码 14、`other_rows`
- [建议] 验收 8 只从空表格起跑 · 无证据 · 已修 88a98b0b：加上从验收 4 的状态起
- [建议] 开放问题第 3 条把保养工单那份的改动叫「收紧」 · 无证据 · 已修 88a98b0b：改成由 owner 点名那份 spec 定
- [建议] 开了高级权限会读回空，spec 没处理 · 无证据 · 不修：只算建议；已写进「代价和已知限制」，运维手册写明不要开，脚本不检查（检查要再开一项读表格元数据的权限）
评审另提醒：评审期间工作区有没提交的改动（evidence 的核查修订、总参考的依赖清单）。那是起草的会话自己在改，不是第二个 agent；评审审的是 fc74ca87，这些改动和修复一起进了 88a98b0b。

## 挑刺评审 · 2026-12-06 · 审过 88a98b0b
结论：不通过    评审：同一个挑刺评审 agent（Opus）接着审，逐条核上一轮的发现在 88a98b0b 里修没修好，另看修复有没有带出新问题；没改任何文件
突变：无（审 spec）
上一轮 3 条 blocker、6 条 major：7 条修好了，下面 2 条没修好，另有 1 条是修复带出来的。
发现：
- [blocker] log.md 还没提交，plan 仍写「可测性试译记录在 log.md」；`converge-model.mjs` 进了仓库后这个分支不算纯文档改动，spec-check 的 review 要一条 `## 评审 · … · 审过 <提交号>` 记录 · 证据：88a98b0b 里没有 log.md；`python3 .sdd/spec-check.py` 拦 1 条 · 已修：log.md 随下一个提交进仓库，plan 的「当前」「交接」照实重写，可测性试译和复核各记一条（见下面两条记录）
- [major] 验收 9「请求数超过 200」还是到不了 200 · 证据：第 1 到 4 步加列出数据表共 162 个请求，紧接着经连接器的读不重试、直接退出 14；令牌请求回 1254291 算不算重试也没写清 · 已修：情形换成读 `plan` 的行时每一页都回 0 行并说还有下一页（只靠翻页就到 200）；前半句写明是列出 `plan` 字段的那个请求；第 6 节写明令牌请求照样重试、重试用完才是退出码 12
- [major] 修复带出的退化：只在清单外的列有值的行，`load` 判成其它行，`verify` 经连接器读却看成空行 · 证据：`packages/connectors/src/feishu.ts` → `search` 带 `field_names`，对照第 4 节第 1 步和第 5 节 · 已修：经连接器读到的「清单里的列全空」的行统一报 `blank_rows`，不再叫空行；验收 7 写明这时 `load` 退出码 14、原因词 `blank_rows`；验收 11 加一行其它行和一行这种行
- [建议] 验收 9 前半句没写明重试落在哪个请求上 · 无证据 · 已修：同上一条 major
- [建议] 第 5 节 verify 一段 1,191 个字 · 证据：spec-check 的 shape 警 · 已修：拆成一句加三条

## 可测性试译 · 2026-12-06 · 审过 88a98b0b
试译：新派子 agent，Sonnet，新上下文；只给 spec 的接口、规矩、验收三节，不给代码和计划；逐条写「这条我会怎么测」，写不出或有两种以上读法的列出来。共 18 条，处置如下（「改了」都在本条之后的那个提交里）。
- 规矩没有用例名，不知道是每条验收收尾查还是各自成例 · 改了：规矩一节末尾写明每条由哪条验收守着，不单独成例
- 验收 2、8、9 取决于新表带不带默认空行 · 改了：假飞书自带空行数可配，默认 0，验收 2、8 另用 3 行的再跑一遍；验收 9 改成从验收 2 之后的状态跑（空表格上根本不会去列 `plan` 的字段，原来的写法测不到）。删不存在的行怎么回、选项顺序保不保：不改，假飞书照探针 P1、P3 的结果校准，结果和现在写的不同就按 evidence.md 里写好的处置改 spec
- 验收 5 里 `clean` 的退出码没写 · 改了：第 5 节写明 `clean` 删完不核对、退出码 0，验收 5 写上
- 验收 6 的 `clean --dry-run` 先跑后跑没说 · 改了：先 dry-run（`deleted` 等于 CSV 行数）再真删
- 验收 7 最后一句的起点、哪张表、退出码没说 · 改了：从验收 2 之后给 `plan` 加列、给 `status` 加选项，先断言退出码 0、0 个写请求，再加只有备注的行断言 14 和 `blank_rows`
- 验收 8 的 N 和重发写不写没说 · 改了：对每个批量新增各试一次，每次重发都写进去（最坏情况，留 6 份）
- 「超时」怎么造 · 改了：假 `fetch` 抛 `TimeoutError`，15 秒时限本身不写用例
- 验收 9 的故障落在哪个请求、含不含换令牌 · 改了：故障只放在点名的请求上；令牌请求怎么重试上一轮复审已写进第 6 节
- 验收 10 的重定向怎么表现、重不重试 · 改了：假 `fetch` 见 `redirect: "error"` 抛 `TypeError`，按连不上重发 5 次后 13，落在列出数据表上
- 验收 10 的「找不到 `msg`」只查成功运行 · 改了：验收 9、10 的失败运行同样查
- 没写子命令的情形用哪个跑 · 改了：都用 `load`
- 「脚本源文件」指哪些 · 改了：`feishu-load.ts` 和它引入的 `scripts/` 下的文件
- 「只打开 9 个文件」怎么观察 · 改了：规矩改成不列目录、只按 9 个文件名读；验收 13 把多余的两个名字换成目录再跑一遍
- 规矩「已经等于 CSV」含不含没有空行 · 改了：写成「等于 CSV 而且没有空行」
- 「真实编号不进仓库」没法自动判 · 不改：真实编号只有 owner 的机器上有，仓库里的测试拿不到它来比；仍标靠评审。范围写明是仓库里任何文件，记录编号的打码写法补进验收 15
- 验收 14 的表名本文没列 · 改了：两份技能各取哪几张表写进验收，测试里写死
- 验收 14 对样例的几种读法 · 改了：`name` 等于 `column` 且是该表 CSV 的列名，样例可以只接一部分列，`options` 内容和顺序都相同
- 验收 15「显示正常」没判据 · 改了：每张表抽 3 格对，写明日期、时刻、整数、小数各自该显示成什么

## 评审 · 2026-12-06 · 审过 d9c5b851
结论：通过    评审：同一个挑刺评审 agent（Opus）第三轮，审 `git diff 88a98b0b d9c5b851` 里这份 spec 的改动；核第二轮三条修没修好、可测性试译的 18 条处置有没有改出新矛盾，自己跑了 spec-check；没改任何文件
突变：无（审 spec）
第二轮的三条都修好了；试译带来的改动逐项核过没有矛盾（验收 9 到得了 200、验收 8 的 6 份、自带 3 行空行那一遍、验收 7 的另一种、规矩和验收的对应）。
发现：
- [建议] 换令牌重试用完后的退出码，第 6 节和 log.md 第二轮的处置说法不一样 · 证据：第 6 节「照上面重发」的结尾是 13，第二轮处置写的是 12 · 已修 166879cc：第 6 节写明重发用完同样是 13。更正：上面第二轮记录里「重试用完才是退出码 12」写错了，以正文的 13 为准
- [建议] 规矩和验收的对应有两处不全（令牌不进 `config` 写的文件、`clean --dry-run` 不写） · 证据：逐条对照 · 已修 166879cc：验收 12 加「也没有令牌」，对应改成验收 10、12 和验收 1、6、11、12
- [建议] verify 的 `blank_rows` 计进输出的哪个键、和其它行同时有时报哪个没写 · 证据：第 6 节 `rows` 只有四个键 · 已修 166879cc：计进 `empty`，两种都有时报 `other_rows`
- [建议] 「不列目录」验收看不出来 · 证据：验收 13 只能看出读没读 · 已修 166879cc：规矩改成只按 9 个文件名打开
- [建议] 第二轮记录说 plan 照实重写，d9c5b851 里 plan 还没改 · 证据：d9c5b851 的 plan.md · 已修 166879cc：plan 的「当前」「交接」和本条记录在同一个提交里重写（166879cc 之后的那个）
单点核对：166879cc · `git diff d9c5b851 166879cc` 的 5 处 spec 改动，对着第 3、4、6 节、规矩和验收 6、9、11、12、13 · 通过

## 实施 · 2026-12-06（探针 P1、P2）
- owner 在飞书里的三步由主会话替他点完（owner 对主会话的原话「你来替我点」）；表格在知识库里，时区显示新加坡（东八区、没有夏令时，不用改），没开高级权限。表格编号不进仓库。
- 放行：owner 对主会话的原话「同意跑 P1 和 P2」，由主会话转达；P3 没放行，没跑。
- P1、P2 各跑一次，共 2 次换令牌、2 次列出数据表、1 次建表、1 次列出字段、3 次查询、2 次批量新增（其中一次故意带坏值，被整批拒绝）。只碰了 `zz_probe`，它现在有 3 行，留在表格里。密钥从钥匙串取、只进环境变量；探针脚本放在仓库外的临时目录，没进仓库。
- 结果都落在预先写好的「不用改」一支，详见 evidence.md「探针」。spec 跟着改了三处说明：时区写成东八区、`--app-token` 可以填知识库节点编号、开放问题第 1 条只剩 P3。

探针结果进文档后的两次单点核对（同一个评审 agent，只读；接在上面「评审 · 审过 d9c5b851」那条记录之后）：
单点核对：62f6a0fb · `git diff 2c6150f2 62f6a0fb` 里 spec.md 三处说明和 evidence.md 的 P1、P2 实际结果，对照各探针预先写的分支、E2、E3、E9 和 spec 第 2、4、6 节、规矩、验收 2、15，并搜过有没有漏出编号或密钥 · 通过
单点核对：a6ea7b24 · `git diff 62f6a0fb a6ea7b24` 里 evidence.md 三句（E3、E9、P2 那行，照上一次核对的意见改） · 通过

## 实施 · 2026-12-06（探针 P3）
- 放行：owner 对主会话的原话「同意跑 P3」，由主会话转达。
- 跑了一次：1 次换令牌、1 次列出数据表、4 次查询、3 次批量删除，只碰 `zz_probe` 里 P2 写的 3 行，跑完它是 0 行、表还在。密钥、原始输出、打码照 P1、P2。
- 结果：删不存在的编号不报错，应答里直接没有它（预先写的两支是「整批失败」和「标 `deleted: false`」，实际是第三种，处置同后一支：不用改设计）。spec 改两处：输出的 `deleted` 写明真删时数应答里 `deleted` 为真的；开放问题第 1 条标成已定。evidence.md 的 P3 和 E9 跟着改。

## 评审 · 2026-12-06 · 审过 26905f47
结论：通过    评审：同一个挑刺评审 agent（Opus）接着审，只读；核 d9c5b851 之后这份 spec 和 evidence 的全部改动，分四次看的：`git diff 2c6150f2 62f6a0fb`、`62f6a0fb a6ea7b24`、`157a6b70 9983d463`、`9983d463 26905f47`，最后给整体结论
突变：无（审 spec）
核过的内容：P1 到 P3 的实际结果对照各探针预先写的分支，都落在不用改设计的一支；spec 的说明改动（时区、节点编号、开放问题第 1 条、`deleted` 的数法和它可能比实际少）和正文不冲突；三个文件里搜过，没有漏出编号或密钥。
发现：
- [建议] evidence.md 的 E3、E9 和 P2 那行与探针结果自相矛盾，「全成或全败」推得太宽 · 证据：E3 写「没实测」、E9 写「建表和写没测过」 · 已修 a6ea7b24：三句照实测改窄
- [建议] `deleted` 数应答里为真的条数，删除应答丢了再重发时会少数 · 证据：P3 第二次删除应答是空数组 · 已修 26905f47：第 6 节注明它是飞书确认的条数、可能比实际少
- [建议] E4 还写「文档没有定论」 · 证据：E4 原文对照 P3 · 已修 26905f47：补上 P3 的实测

## 实施 · 2026-12-06（批 ready）
- owner 点名批准，原话「factory-demo-feishu-load 改 ready」，是他对主会话说的，由主会话转达给这个会话；页头照此记了 Approved。批之前他读的是 26905f47 的 spec（02aba8ff 只加了评审记录）。

## 评审 · 2026-12-06 · 审过 71a47242
结论：不通过    评审：对照 spec（Opus）、安全（Opus）、突变（Sonnet）三个视角；汇总评审 Sonnet 5.5（claude-sonnet-5-5）。不开自动合并：结论是不通过，这个分支也还没有 PR
突变：三个视角共出了 110 个（对照 spec 25、安全 9、突变 76），首跑存活 57 个（对照 spec 11、安全 8、突变 38），安全视角另有 1 个等价突变不算存活。登记 71 个块：对照 spec 25 个（M1–M25）、安全 8 个（M26、M27、M125–M130）、突变 38 个（M40–M124 里的 38 个）；其中存活 27 个（对照 spec 11、安全 8、突变 8），其余 44 个变红。处理：存活块都挂在下面的发现下，补测试后应变红；其中 M3、M6–M9、M12、M130 挂的是处置写「不修：只算建议」的建议，不补测试的话 CI 的 `--mutants` 会报它们存活，交作者补测试或另请评审写「撤销突变」；突变视角没登记的 30 个存活（5 个写在建议里，25 个同类没列块，类别见最后一条建议）和安全视角的 1 个等价突变不登记
说明：①验收 1 到 14 各有测试，验收 15 标（live）（人工）；视角在 71a47242 上跑过 `tests/repo/factory-demo-feishu-load.test.ts`，14 条全绿，全量单测里的红（对照 spec、安全数到 6 条，突变数到 10 条）是解包副本里的环境原因，不碰这次改动；没有 blocker。②不通过的原因：下面第 3 到 6 条 major 带证据，处置还是「待处置」。③处置栏：各视角写的「交汇总」「待汇总评审和作者定」不是合法处置，记成「待处置」；对照 spec 视角自己写的「交 owner」「不修：只算建议」照录；突变视角的建议没写处置，按它写的「只算建议」记成「不修：只算建议」。④安全视角和对照 spec 视角撞号（M20–M25），安全视角的这六个改成 M125–M130（M20→M125、M21→M126、M22→M127、M23→M128、M24→M129、M25→M130），发现里的编号跟着改。⑤合成的几条：第 1 条（对照 spec 的 `verify` 一条 + 突变的 `verify` 一条）、第 2 条（对照 spec 的编号校验一条 + 突变的建表应答 `table_id` 一条）、第 4 条（安全的 `msg` 一条 + 突变的 `msg` 一条）、第 6 条（突变的 dry-run 和 clean 一条 + 安全的 `clean --rows skill` 一条 + 对照 spec 的 `config` 缺表一条）、第 8 条（对照 spec 的重试一条 + 突变的重试一条）。⑥评审期间这个工作区里有别人没提交的 `tests/repo/factory-demo-feishu-load.test.ts` 改动，不是被审的 71a47242，也不在这次提交里。
发现：
- [major] `verify` 和 `load` 末尾的核对发现不了多出来的演示行和重复的演示行（对照 spec、突变两个视角报的，两边都是 major）：同一个 `source_ref` 的演示行有两条，或者有 CSV 里没有的演示行，这两种情况下它报一致、退出码 0。依据表里的「`verify` 该报不一致时报了一致」，违反第 5 节「有任何差异，退出码 14」和「等于 CSV」里的「此外没有别的演示行」；突变视角另依「`load` 报成功但表和 CSV 不一致」。验收 11 的用例里没有重复行，也没有 CSV 外的演示行。这个核对是 `load` 报成功前的最后一道保险，去掉后没有任何用例变红。 · 证据：对照 spec 视角：M1（删掉 `compare` 里的 `group.length === 1 &&`）、M2（删掉 `|| strays > 0`），全量都绿；突变视角：M82（`compare` 里 `differ.length > 0 || strays > 0` 去掉 `|| strays > 0`）、M83（`group.length === 1 &&` 改成 `>= 1`），假飞书复现：加一行 `synthetic/parts/99` 后跑 `verify`，原代码退出码 14（`rows_differ`），M82 退出码 0；`production_output` 复制一行后跑 `verify`，原代码退出码 14，M83 退出码 0；同一状态下让 `batch_delete` 应答 `{code:0,data:{records:[]}}`（真飞书对不存在的编号就是这么回），再跑 `load`，原代码退出码 14（`mismatch`），M83 退出码 0，输出 `result: "ok"`，飞书里 `production_output` 还是 209 行，CSV 是 208 行 · 交 owner（对照 spec 视角写的处置；突变视角写的「待汇总评审和作者定」不是合法处置）
- [major] 第 6 节要求校验飞书回来的编号，只有「列出数据表」回的 `table_id` 有用例（对照 spec 视角报 major，突变视角报建议）。建表应答里的 `table_id`、读行应答里的 `record_id`，删掉校验测试照样全绿。对照 spec 视角的依据：表里的「违反任一条规矩」：建表应答回 `../../im` 这种编号会被拼进地址，打破「每个请求都是第 6 节七种之一」；飞书应答里的地址又在「防谁」里。删一行检查很像无心之失。突变视角的依据：这是规矩「每个请求都是七种之一」的另一条入口；验收 10 只试了「列出数据表」应答里的 `../../im`，建表应答里的 `table_id` 之后也会拼进读行的地址。两边定级不同，照 spec「防谁和怎么定级」的定级表，对应的行是 major 行里的「验收写得测不出它要守的行为」（第 6 节要求三处都校验，验收 10 只测了一处），按 major 定。 · 证据：对照 spec 视角：M4（删掉 `load` 里建表后的 `TABLE_ID` 检查）、M11（删掉 `readRows` 里的 `RECORD_ID.test`），全量都绿；突变视角：M78（建表应答里 `table_id` 的格式校验）、M79（读行时 `record_id` 的校验），去掉校验后没有变红（M78、M79 没有登记块，按描述和 M4、M11 是同两处） · 交 owner（对照 spec 视角写的处置；突变视角没写处置）
- [major] 编号格式检查的锚点没人守：去掉 `APP_TOKEN` 或 `TABLE_ID` 正则末尾的 `$`，或把 `RECORD_ID` 放宽成 `/^rec/`，测试仍全绿。验收 10 只用 `abc/defghij`（开头不到 8 个字母，正则一开始就不匹配）和 `../../im`（不以 tbl 开头）测，测不出锚点。漏掉 `$` 是常见的无心之失。依据定级表 major 行「违反任一条验收或规矩」：验收 10 要求含 `/` 的 `--app-token` 退出码 2，飞书回来的 `table_id` 不拿来拼地址；还违反规矩 1「令牌只发往 `.../apps/<app-token>/tables` 开头的地址」。 · 证据：存活突变 M125、M126、M26。复现：在 M125 下跑 `load --app-token FakeAppToken0001/../../../../im/v1/messages`，退出码 13 而不是 2，带 `Authorization` 的请求发往 `.../apps/FakeAppToken0001/../../../../im/v1/messages/tables`，Node 的真 URL 把它解析成 `https://open.feishu.cn/open-apis/im/v1/messages/tables`。在 M126 下，列出数据表时让假飞书回 `tbl12345678/../../../../../im/v1/x`，脚本会发出地址含 `..` 的列字段请求。应补：含 `/` 但前 8 个字符合法的 app-token；以 `tbl` 加 8 位开头、后面带 `/..` 的 table_id；以 `rec` 开头、格式不对的 record_id。 · 待处置（安全视角写的「交汇总」不是合法处置）
- [major] 飞书应答的 `msg` 不出现在输出里，只在部分失败路径上查过（安全、突变两个视角报的，两边都是 major）：在 `call` 的「其它 code」分支，错误信息里加上 `msg`，测试仍全绿。验收 8 注入 1254000 时没调 `expectNoLeak`，它的所有失败运行（回 1254000）都走这条路径，但只断言退出码不是 0，不查输出；验收 9、10 查泄漏，走的却是别的路径（忙码、99991403、1254302、重定向、非法 `table_id`），只覆盖忙、月调用量用完、没权限、重定向和坏编号几条路径。安全视角的依据：接口第 1 节「两处都不出现……`msg`」和「防谁」一节边界「`msg` 不带出来」，定 major。突变视角的依据：定级表 major 行「验收写得测不出它要守的行为」，spec 接口第 1 节写「两处都不出现…飞书应答里的 `msg`」，验收 9、10 点名了这一类检查。应补：「其它 code」和「读不出 code」两条路径的 expectNoLeak。 · 证据：安全视角：存活突变 M127，复现：M127 下让 batch_create 回 `failure(1254000)`，退出码 13，标准错误含 `SENTINEL-load-msg-8f1e`；突变视角：M81（`call` 末尾 `throw failed(...)` 后面拼上 `reply.body.msg`），复现：假飞书让建表回 `failure(1254000)`，跑 `load`，原代码标准错误是 `建 site_profile：飞书返回错误码 1254000`，M81 是 `…1254000 SENTINEL-load-msg-8f1e` · 待处置（安全视角写的「交汇总」、突变视角写的「待汇总评审和作者定」都不是合法处置）
- [major] 行归类的前缀少了 `/` 时测试测不出：`startsWith("synthetic/")` 改成 `"synthetic"`，或 `"mortise/"` 改成 `"mortise"`，测试全绿。测试里的其它行只用了空 `source_ref`、`x/1` 和只填「备注」的行，没有前缀相近的。依据规矩 4「其它行的 record_id 从不出现在删除请求里」（定级表里删其它行属 blocker 那一行；按「存活突变」的规矩定成 major）。`synthetic-notes/1` 这样的行不属于「不防什么」里写明接受的情形。 · 证据：存活突变 M128、M129。复现：M128 下先装好，再往 `plan` 加一行 `source_ref: "synthetic-notes/1"`，再跑 `load`：退出码 0（原代码是 14），这一行的 record_id 进了批量删除请求。 · 待处置（安全视角写的「交汇总」不是合法处置）
- [major] 规矩「`--dry-run` 不发写请求」「clean 只删该删的」「`config` 缺表退出 11」只在一个起点状态上验过（突变、安全、对照 spec 三个视角各报了一处：突变视角报 major；安全视角那一处是 `clean --rows skill` 有空行，报 major；对照 spec 视角那一处是 `config` 缺表，报建议）。突变视角的依据：定级表 major 行「违反任一条验收或规矩；验收写得测不出它要守的行为」；真出这种错就是 blocker 行「`--dry-run` 发了写请求」。M40 最像无心之失：`id === undefined` 看起来已经管住了 dry-run，删掉它像是在化简；运行手册还建议每次先跑 `--dry-run`，而重跑时表已存在、有差异，这正是它最常被用到的状态。安全视角：`clean --rows skill` 有空行时会把空行也删掉：target 写成 `["skill", "empty"]` 测试仍绿；验收 5 的 skill 那种情况表里没有空行，所以 `deletedIds == [skill]` 拦不住；依据规矩 4「`clean --rows skill` 时是技能行」，定 major（后果轻：空行本来就会被 load 删掉）。对照 spec 视角：`config` 遇到「飞书里缺模板里的表」应退 11（第 5 节），没有用例，验收 12 只测了模板里有清单外的表。定级：这条整体按定级表 major 行定；其中 `config` 缺表一处，对照 spec 视角报建议、突变视角把 M90 算在 major 里，第 5 节要求它退出码 11 而没有验收点名它，表里没有对应的行，取两边里高的一级，也是 major。 · 证据：突变视角，存活的突变，作用在 `scripts/factory-demo-data/feishu-load.ts`：M40（`load` 第 4 步里 `if (args.dryRun || id === undefined)` 删掉 `args.dryRun ||`；验收 1 的起点是表格里一张清单内的表都没有，所以 `id === undefined` 恒真，这个条件测不出来）、M56（`clean --rows skill` 的目标行类里多加 `"empty"`；验收 5 的技能状态里没有空行）、M59（`clean` 里删掉 `id === undefined` 的 continue）、M122（`readAndCheck` 的列不一致退出只对 `load` 生效，`clean` 照删）、M90（`config` 删掉「飞书里缺模板里的表」的守卫）；复现，在临时副本上加一个探针测试（作者那边没有这个测试），用假飞书先装好再改状态：M40：装好后删 `plan` 一行、改 `downtime_events` 一行、`assets` 加一个空行，再跑 `load --dry-run`，原代码退出码 0、写请求为空，打了突变发了 `batch_delete`、`batch_create`、`batch_delete`、`batch_create` 共 4 个写请求；M56：`assets` 加空行，再跑 `clean --rows skill`，原代码空行没被删，打了突变空行的 record_id 进了删除请求；M59：去掉 `pm_plans` 表后跑 `clean`，原代码退出码 0，打了突变抛 `TypeError: Cannot read properties of undefined (reading 'filter')`、没有退出码；M122：`plan` 缺 `uom` 列后跑 `clean`，原代码退出码 11、0 个删除，打了突变退出码 0、发了 9 个删除请求；M90：去掉 `pm_plans` 表后用含它的模板跑 `config`，原代码退出码 11、不写文件，打了突变写出文件、里面缺 `tableId`，`loadSystemsConfig` 抛错；安全视角：存活突变 M27（和 M56 是同一个改动）；对照 spec 视角：M5（`config` 里缺表时 `throw new Stop(...)` 的那段改成 `continue`），存活（全量里多出的红在不相关的测试里），和 M90 是同一处守卫 · 待处置（突变视角写的「待汇总评审和作者定」、安全视角写的「交汇总」不是合法处置；对照 spec 视角对 `config` 缺表那一处写的「不修：只算建议」是按建议定的，这一条合成 major 后不再适用）
- [建议] `clean --rows synthetic` 删空行这件事没有用例（第 3 节表），验收 6 开始时表里没有空行。后果是留下空行，无害。 · 证据：M3（`["synthetic", "empty"]` 改成 `["synthetic"]`），全量绿 · 不修：只算建议
- [建议] 重试和错误分类里 spec 第 6 节列的几项没有用例（对照 spec、突变两个视角报的，两边都是建议）：重试的判定只测了 1254291 一个码；HTTP 429、其余几个「飞书忙」的码、令牌换不到时退 12，都没有用例，验收 9 本身只点名了那几个码（对照 spec 视角）。改掉别的码、HTTP 429/5xx 无 code 的重试、换令牌 5xx 重发、第 4、5 次等待 8 秒和 16 秒，测试都不变红，同类共 8 个存活，只列最像无心之失的 1 个；依据：这些只写在接口里，没有任何验收点名它们，所以只算建议（突变视角）。 · 证据：对照 spec 视角：M6（去掉 429）、M7（忙码只留 1254291），存活；突变视角：M67（`BUSY_CODES` 去掉 99991400（频控）），存活，没有登记块 · 不修：只算建议
- [建议] 请求数上限只从上面卡了「不超过 200」，改成 100 也测不出来。 · 证据：M9，存活 · 不修：只算建议
- [建议] 去重时「留 `record_id` 字典序最小的一条」（第 4 节第 4 步）没有用例。验收 4 写的是「哪条都行」，验收本身没有要求它。 · 证据：M8（去掉 `.sort()`），全量绿 · 不修：只算建议
- [建议] `page_token` 去掉 `encodeURIComponent` 后测试仍绿（假飞书只回 `p500`、`again`）。它只影响查询串，到不了路径，哪条验收都没要求它，所以定为建议。 · 证据：存活突变 M130 · 不修：只算建议
- [建议] 命令行入口那 10 行没有任何用例（同类 3 个存活，列 M99）：删掉 `process.exitCode = code;`，所有失败命令都会退出 0；验收 15（live）要求的四次都是 0，也抓不到。突变视角对真入口跑过：不带环境变量退出 10，不带 `--app-token` 退出 2，`--data` 指向不存在目录退出 2，输出正常；这条只是没有自动测试。 · 证据：M99，存活（突变视角，没有登记块） · 不修：只算建议
- [建议] `exchange` 里的 `clearTimeout(timer)` 没有用例（M107）：删掉后所有测试照绿，但真的 `node` 进程在跑完后还要多挂 15 秒。 · 证据：M107，在临时副本上用假飞书跑过，原代码 `process exit after 25 ms`，M107 是 `process exit after 15051 ms`（突变视角，没有登记块） · 不修：只算建议
- [建议] 翻页的两处守卫没有用例（同类 3 个存活，列 M72）：`pageOf` 里「`has_more` 为真却没给 `page_token`」的报错整段删掉，翻页会无声地提前停；同类 M74（列出数据表一页写成 1000）假飞书照样静默截成 100，所以测不出；读行的翻页反而是被验收 8 那 6 份重复行（1248 行）间接验到的，M73 被杀。 · 证据：M72、M74，存活（突变视角，没有登记块） · 不修：只算建议
- [建议] `other_rows` 和 `blank_rows` 谁优先没有用例，只影响原因词，定级表里算建议；对照 spec 视角的建议已经列满 5 条，这一条没再单列。 · 证据：M12（`rows.other > 0` 和 `rows.empty > 0` 两个分支调换顺序），存活；突变视角未列清单里的「同时有其它行和空行时报 `other_rows`」是同一类 · 不修：只算建议
- [建议] 另有约 19 个同类存活没列（突变视角）：输出字段：`requests` 恒为 0、`command` 恒为 `load`、`load` 的 `rows` 不填，验收 9 只断言 `requests ≤ 200`，对 0 也成立；spec 第 2 节的值翻译分支：单选值不在选项里、时刻秒不为 `00`、整数写成小数、引号格子的 CSV 解析，验收 13 只试了日期写成斜杠；重复行保留 `record_id` 字典序最小的一条（验收 4 写「留下一条」）；建表按清单顺序；时区硬编码上海；同时有其它行和空行时报 `other_rows`；差异列表最多 20 个；`deleted` 计确认数 · 无证据（没列突变块） · 不修：只算建议

### 突变 M1 · factory-demo-feishu-load 验收 11 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
      group.length === 1 &&
      table.columns.every((column) => {
```
改成：
```
      table.columns.every((column) => {
```

### 突变 M2 · factory-demo-feishu-load 验收 11 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
differ.length > 0 || strays > 0
```
改成：
```
differ.length > 0
```

### 突变 M3 · factory-demo-feishu-load 验收 6 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
["synthetic", "empty"]
```
改成：
```
["synthetic"]
```

### 突变 M4 · factory-demo-feishu-load 验收 10 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (typeof created.table_id !== "string" || !TABLE_ID.test(created.table_id))
      throw failed(`建 ${table.name}：飞书返回的数据表编号格式不对`);
    snapshot.ids.set(table.name, created.table_id);
```
改成：
```
    snapshot.ids.set(table.name, created.table_id);
```

### 突变 M5 · factory-demo-feishu-load 验收 12 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (id === undefined) {
      run.output.tables[table.name as string]!.problem = "missing_table";
      throw new Stop(EXIT.schema_mismatch, "飞书里缺模板里的表");
    }
```
改成：
```
    if (id === undefined) continue;
```

### 突变 M6 · factory-demo-feishu-load 验收 9 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
if (reply.status === 429 || (reply.status >= 500
```
改成：
```
if ((reply.status >= 500
```

### 突变 M7 · factory-demo-feishu-load 验收 9 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
[99991400, 1254290, 1254291, 1254607, 1255040]
```
改成：
```
[1254291]
```

### 突变 M8 · factory-demo-feishu-load 验收 4 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
          .sort()[0]
```
改成：
```
          [0]
```

### 突变 M9 · factory-demo-feishu-load 验收 9 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
const MAX_REQUESTS = 200;
```
改成：
```
const MAX_REQUESTS = 100;
```

### 突变 M10 · factory-demo-feishu-load 验收 8 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
const BATCH = 500;
```
改成：
```
const BATCH = 1000;
```

### 突变 M11 · factory-demo-feishu-load 验收 10 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
        typeof item.record_id !== "string" ||
        !RECORD_ID.test(item.record_id)
```
改成：
```
        typeof item.record_id !== "string"
```

### 突变 M12 · factory-demo-feishu-load 验收 11 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    rows.other > 0
      ? "other_rows"
      : rows.empty > 0
        ? "blank_rows"
```
改成：
```
    rows.empty > 0
      ? "blank_rows"
      : rows.other > 0
        ? "other_rows"
```

### 突变 M13 · factory-demo-feishu-load 验收 1 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (args.dryRun) continue;
    const created
```
改成：
```
    const created
```

### 突变 M14 · factory-demo-feishu-load 验收 2 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
        return moment;
      }
      case "moment"
```
改成：
```
        return day;
      }
      case "moment"
```

### 突变 M15 · factory-demo-feishu-load 验收 3 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
  for (let at = 0; at < ids.length; at += BATCH) {
```
改成：
```
  for (let at = 0; at <= ids.length; at += BATCH) {
```

### 突变 M16 · factory-demo-feishu-load 验收 4 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
  return table.columns.every(
    (column) => readCell
```
改成：
```
  return table.columns.some(
    (column) => readCell
```

### 突变 M17 · factory-demo-feishu-load 验收 5 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
  if (typeof ref === "string" && ref.startsWith("mortise/")) return "skill";
  if (!Object.values
```
改成：
```
  if (!Object.values
```

### 突变 M18 · factory-demo-feishu-load 验收 6 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    output.tables[table.name]!.deleted = args.dryRun
```
改成：
```
    output.tables[table.name]!.deleted = false
```

### 突变 M19 · factory-demo-feishu-load 验收 7 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
!column.options.every((option) => field.options.includes(option))
```
改成：
```
!column.options.some((option) => field.options.includes(option))
```

### 突变 M20 · factory-demo-feishu-load 验收 8 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    for (const row of group) if (row.id !== keep) remove.push(row.id);
```
改成：
```
    for (const row of group) if (keep === undefined) remove.push(row.id);
```

### 突变 M21 · factory-demo-feishu-load 验收 9 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
const WAITS_MS = [1000, 2000, 4000, 8000, 16000];
```
改成：
```
const WAITS_MS = [1000, 2000, 3000, 8000, 16000];
```

### 突变 M22 · factory-demo-feishu-load 验收 10 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
      return base(input, { ...init, redirect: "error" });
```
改成：
```
      return base(input, init);
```

### 突变 M23 · factory-demo-feishu-load 验收 12 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
  settings.appId = run.appId;
  writeFileSync(
```
改成：
```
  writeFileSync(
```

### 突变 M24 · factory-demo-feishu-load 验收 13 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (header.join(",") !== table.columns.map((column) => column.name).join(","))
      throw usage(`${table.name}.csv 的表头和清单不一致`);
    rows.slice(1)
```
改成：
```
    rows.slice(1)
```

### 突变 M25 · factory-demo-feishu-load 验收 14 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
      c("last_done_date", "上次完成", "date"),
      REF,
```
改成：
```
      c("last_done_date", "上次完成", "date"),
```

### 突变 M125 · factory-demo-feishu-load 验收 10 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```ts
const APP_TOKEN = /^[A-Za-z0-9]{8,64}$/;
```
改成：
```ts
const APP_TOKEN = /^[A-Za-z0-9]{8,64}/;
```

### 突变 M126 · factory-demo-feishu-load 验收 10 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```ts
const TABLE_ID = /^tbl[A-Za-z0-9]{8,32}$/;
```
改成：
```ts
const TABLE_ID = /^tbl[A-Za-z0-9]{8,32}/;
```

### 突变 M127 · factory-demo-feishu-load 验收 9 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```ts
throw failed(`${what}：飞书返回错误码 ${code}`);
```
改成：
```ts
throw failed(`${what}：飞书返回错误码 ${code}（${String((reply.body as Record<string, unknown>).msg)}）`);
```

### 突变 M128 · factory-demo-feishu-load 验收 5 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```ts
if (typeof ref === "string" && ref.startsWith("synthetic/")) return "synthetic";
```
改成：
```ts
if (typeof ref === "string" && ref.startsWith("synthetic")) return "synthetic";
```

### 突变 M129 · factory-demo-feishu-load 验收 5 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```ts
if (typeof ref === "string" && ref.startsWith("mortise/")) return "skill";
```
改成：
```ts
if (typeof ref === "string" && ref.startsWith("mortise")) return "skill";
```

### 突变 M130 · factory-demo-feishu-load 验收 9 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```ts
`page_size=${size}${token === undefined ? "" : `&page_token=${encodeURIComponent(token)}`}`;
```
改成：
```ts
`page_size=${size}${token === undefined ? "" : `&page_token=${token}`}`;
```

### 突变 M26 · factory-demo-feishu-load 验收 10 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```ts
const RECORD_ID = /^rec[A-Za-z0-9]{6,40}$/;
```
改成：
```ts
const RECORD_ID = /^rec/;
```

### 突变 M27 · factory-demo-feishu-load 验收 5 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```ts
const target: RowClass[] = args.rows === "skill" ? ["skill"] : ["synthetic", "empty"];
```
改成：
```ts
const target: RowClass[] = args.rows === "skill" ? ["skill", "empty"] : ["synthetic", "empty"];
```

### 突变 M40 · factory-demo-feishu-load 验收 1 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (args.dryRun || id === undefined) {
```
改成：
```
    if (id === undefined) {
```

### 突变 M41 · factory-demo-feishu-load 验收 1 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (args.dryRun) continue;
    const created = await call(
```
改成：
```
    const created = await call(
```

### 突变 M43 · factory-demo-feishu-load 验收 2 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
? { formatter: "0.0000" }
```
改成：
```
? { formatter: "0.00" }
```

### 突变 M44 · factory-demo-feishu-load 验收 2 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (value !== null && value !== undefined) fields[column.name] = value;
```
改成：
```
    if (value !== undefined) fields[column.name] = value;
```

### 突变 M46 · factory-demo-feishu-load 验收 8 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
const BATCH = 500;
```
改成：
```
const BATCH = 1000;
```

### 突变 M48 · factory-demo-feishu-load 验收 2 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
? { options: column.options!.map((name) => ({ name })) }
```
改成：
```
? { options: [...column.options!].reverse().map((name) => ({ name })) }
```

### 突变 M51 · factory-demo-feishu-load 验收 4 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
  return table.columns.every(
    (column) => readCell(column.kind, row.fields[column.name]) === csv.values[column.name],
  );
```
改成：
```
  return table.columns.some(
    (column) => readCell(column.kind, row.fields[column.name]) === csv.values[column.name],
  );
```

### 突变 M52 · factory-demo-feishu-load 验收 4 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (kind === "empty") remove.push(row.id);
```
改成：
```

```

### 突变 M55 · factory-demo-feishu-load 验收 5 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
["skill"] : ["synthetic", "empty"];
```
改成：
```
["skill"] : ["synthetic", "empty", "skill"];
```

### 突变 M56 · factory-demo-feishu-load 验收 5 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
["skill"] : ["synthetic", "empty"];
```
改成：
```
["skill", "empty"] : ["synthetic", "empty"];
```

### 突变 M58 · factory-demo-feishu-load 验收 6 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    output.tables[table.name]!.deleted = args.dryRun
      ? doomed.length
      : await deleteRows(run, table.name, id, doomed);
```
改成：
```
    output.tables[table.name]!.deleted = await deleteRows(run, table.name, id, doomed);
```

### 突变 M59 · factory-demo-feishu-load 验收 6 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    const id = snapshot.ids.get(table.name);
    if (id === undefined) continue;
    const doomed = snapshot.rows
```
改成：
```
    const id = snapshot.ids.get(table.name)!;
    const doomed = snapshot.rows
```

### 突变 M60 · factory-demo-feishu-load 验收 7 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (field.type !== FEISHU_TYPE[column.kind]) return "wrong_type";

```
改成：
```

```

### 突变 M61 · factory-demo-feishu-load 验收 7 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (column.options && !column.options.every((option) => field.options.includes(option)))
```
改成：
```
    if (column.options && !column.options.some((option) => field.options.includes(option)))
```

### 突变 M63 · factory-demo-feishu-load 验收 7 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
  if (mismatch) throw new Stop(EXIT.schema_mismatch, "表格里有表的列和清单对不上，一行没写");
```
改成：
```

```

### 突变 M64 · factory-demo-feishu-load 验收 8 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    // A new table may come with empty rows.
    snapshot.rows.set(
      table.name,
      await readRows(io, client, args.appToken, table.name, created.table_id),
    );
```
改成：
```

```

### 突变 M65 · factory-demo-feishu-load 验收 8 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (resent === WAITS_MS.length) throw
```
改成：
```
    if (resent === WAITS_MS.length + 1) throw
```

### 突变 M71 · factory-demo-feishu-load 验收 9 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
      if (client.requests >= MAX_REQUESTS) {
```
改成：
```
      if (client.requests > MAX_REQUESTS) {
```

### 突变 M75 · factory-demo-feishu-load 验收 9 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    const fields = await listFields(io, client, args.appToken, table.name, id);
    const problem = schemaProblem(table, fields);
    if (problem) {
      output.tables[table.name]!.problem = problem;
      mismatch = true;
    }
    const read = await readRows(io, client, args.appToken, table.name, id);
```
改成：
```
    const [fields, read] = await Promise.all([
      listFields(io, client, args.appToken, table.name, id),
      readRows(io, client, args.appToken, table.name, id),
    ]);
    const problem = schemaProblem(table, fields);
    if (problem) {
      output.tables[table.name]!.problem = problem;
      mismatch = true;
    }
```

### 突变 M76 · factory-demo-feishu-load 验收 10 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
      return base(input, { ...init, redirect: "error" });
```
改成：
```
      return base(input, init);
```

### 突变 M77 · factory-demo-feishu-load 验收 10 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
      if (typeof item.table_id !== "string" || !TABLE_ID.test(item.table_id))
```
改成：
```
      if (typeof item.table_id !== "string")
```

### 突变 M81 · factory-demo-feishu-load 验收 9 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    throw failed(`${what}：飞书返回错误码 ${code}`);
```
改成：
```
    throw failed(`${what}：飞书返回错误码 ${code} ${String((reply.body as { msg?: unknown }).msg)}`);
```

### 突变 M82 · factory-demo-feishu-load 验收 11 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
        : differ.length > 0 || strays > 0
          ? "rows_differ"
```
改成：
```
        : differ.length > 0
          ? "rows_differ"
```

### 突变 M83 · factory-demo-feishu-load 验收 11 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
      group.length === 1 &&
```
改成：
```
      group.length >= 1 &&
```

### 突变 M86 · factory-demo-feishu-load 验收 11 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
ref.startsWith("mortise/")) rows.skill++;
```
改成：
```
ref.startsWith("mortise/")) rows.other++;
```

### 突变 M87 · factory-demo-feishu-load 验收 11 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
      out.problem = reason ? reason[0] : "feishu_failed";
```
改成：
```
      out.problem = "feishu_failed";
```

### 突变 M90 · factory-demo-feishu-load 验收 12 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (id === undefined) {
      run.output.tables[table.name as string]!.problem = "missing_table";
      throw new Stop(EXIT.schema_mismatch, "飞书里缺模板里的表");
    }

```
改成：
```

```

### 突变 M91 · factory-demo-feishu-load 验收 12 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    table.appToken = run.args.appToken;
```
改成：
```

```

### 突变 M96 · factory-demo-feishu-load 验收 13 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (header.join(",") !== table.columns.map((column) => column.name).join(","))
      throw usage(`${table.name}.csv 的表头和清单不一致`);
```
改成：
```

```

### 突变 M97 · factory-demo-feishu-load 验收 14 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
options: ["待处理", "处理中", "已完成"] },
```
改成：
```
options: ["待处理", "处理中", "已完成", "已取消"] },
```

### 突变 M98 · factory-demo-feishu-load 验收 14 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
  {
    name: "pm_plans",
```
改成：
```
  {
    name: "pm_plans_x",
```

### 突变 M104 · factory-demo-feishu-load 验收 10 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    io.stderr(`建了 ${table.name}\n`);
```
改成：
```
    io.stderr(`建了 ${table.name} ${client.token}\n`);
```

### 突变 M109 · factory-demo-feishu-load 验收 12 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
  settings.appId = run.appId;
```
改成：
```

```

### 突变 M111 · factory-demo-feishu-load 验收 5 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (kind === "empty") remove.push(row.id);
```
改成：
```
    if (kind === "empty" || kind === "other") remove.push(row.id);
```

### 突变 M112 · factory-demo-feishu-load 验收 5 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
    if (kind === "empty") remove.push(row.id);
```
改成：
```
    if (kind === "empty" || kind === "skill") remove.push(row.id);
```

### 突变 M117 · factory-demo-feishu-load 验收 11 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
                ...(column.options ? { options: [...column.options] } : {}),
```
改成：
```

```

### 突变 M122 · factory-demo-feishu-load 验收 7 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
  if (mismatch) throw new Stop(EXIT.schema_mismatch, "表格里有表的列和清单对不上，一行没写");
```
改成：
```
  if (mismatch && args.command === "load")
    throw new Stop(EXIT.schema_mismatch, "表格里有表的列和清单对不上，一行没写");
```

### 突变 M124 · factory-demo-feishu-load 验收 13 · 门禁 test
文件：scripts/factory-demo-data/feishu-load.ts
原文：
```
/^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
        const day
```
改成：
```
/^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(text);
        const day
```

## 评审 · 2026-12-06 · 审过 ffeef9cf
结论：通过    评审：第二轮复审，新派子 agent，Opus；增量：只看 71a47242..ffeef9cf
突变：重跑上一轮登记的 71 个块（M1–M27、M40–M124 里登记的、M125–M130），71 个红，0 个仍存活；上一轮存活的 27 个（M1–M9、M11、M12、M26、M27、M40、M56、M59、M81–M83、M90、M122、M125–M130）全部变红，各自红在点名的验收用例上（如 M1、M2、M82、M83 红在验收 11，M4、M11、M26、M125、M126 红在验收 10，M127、M81 红在验收 8，M128、M129、M27、M56 红在验收 5，M5、M90 红在验收 12，M40 红在验收 1，M59 红在验收 6，M122 红在验收 7）。跑法：`git archive ffeef9cf` 解到临时目录、软链 node_modules，未改动时 `tests/repo/factory-demo-feishu-load.test.ts` 14 条全绿，逐个打突变跑这个文件，跑完还原、删临时目录。没登记块的 M67、M72、M74、M99、M107 不在重跑范围
说明：①增量核过：71a47242..ffeef9cf 除 log.md 外只改了 `tests/repo/factory-demo-feishu-load.test.ts`，`scripts/factory-demo-data/feishu-load.ts` 等生产代码没动，所以没有调用方会被改坏，也没有新增状态、机制或接口要 owner 点名。②作者没在 log.md 里写处置清单和风险清单；改动只在测试文件，按突变重跑结果判定。③测试有没有改弱：验收 5 的第一、第二段把 `not.toContain(other)` 收紧成精确的删除清单或保留清单，验收 9 把 `≤ 200` 收紧成 `= 200`，验收 4 把「哪条都行」收紧成「留 record_id 最小的」，验收 11 的 `refs` 断言按表分开，原有 `plan` 那一处不变，这几处都没放宽。只有验收 5 第三段（`clean --rows skill`）删了 `expectAllEqualCsv(fake)`：新加的 `assets` 空行会让它必然失败，删它是被逼的；换上的 `deletedIds == [skill]` 管住了删除，但没管住非删除的写请求，算轻微放宽，见最后一条建议。
发现：
- [major] `verify` 和 `load` 末尾的核对发现不了多出来的演示行和重复的演示行 · 证据：M1、M2、M82、M83 在 ffeef9cf 上都红在验收 11（新加的「production_output 复制一行」「parts 加 `synthetic/parts/99`」两种情况） · 已修 ffeef9cf（上一轮处置是交 owner）
- [major] 建表应答的 `table_id`、读行应答的 `record_id` 的编号校验没有用例 · 证据：M4、M11 在 ffeef9cf 上红在验收 10（新加的 `badIds` 三种应答） · 已修 ffeef9cf（上一轮处置是交 owner）
- [major] 编号格式检查的锚点没人守 · 证据：M125、M126、M26 在 ffeef9cf 上红在验收 10 · 已修 ffeef9cf
- [major] 飞书应答的 `msg` 不出现在输出里，只在部分失败路径上查过 · 证据：M127、M81 在 ffeef9cf 上红在验收 8（`everyWriteFails` 加了 `expectNoLeak`） · 已修 ffeef9cf
- [major] 行归类的前缀少了 `/` 时测试测不出 · 证据：M128、M129 在 ffeef9cf 上红在验收 5（加了 `synthetic-notes/1`、`mortise-x/1` 两行） · 已修 ffeef9cf
- [major] `--dry-run`、clean、`config` 缺表只在一个起点状态上验过 · 证据：M40 红在验收 1，M56、M27 红在验收 5，M59 红在验收 6，M122 红在验收 7，M90、M5 红在验收 12 · 已修 ffeef9cf
- [建议] `clean --rows synthetic` 删空行没有用例 · 证据：M3 · 不修：只算建议（突变已红，验收 5）
- [建议] 重试和错误分类里第 6 节列的几项没有用例 · 证据：M6、M7、M67 · 不修：只算建议（M6、M7 突变已红，验收 9；M67 没登记块，没重跑）
- [建议] 请求数上限只从上面卡了「不超过 200」 · 证据：M9 · 不修：只算建议（突变已红，验收 9）
- [建议] 去重时「留 `record_id` 字典序最小的一条」没有用例 · 证据：M8 · 不修：只算建议（突变已红，验收 4）
- [建议] `page_token` 去掉 `encodeURIComponent` 后测试仍绿 · 证据：M130 · 不修：只算建议（突变已红，验收 9）
- [建议] 命令行入口那 10 行没有任何用例 · 证据：M99（没登记块，没重跑） · 不修：只算建议
- [建议] `exchange` 里的 `clearTimeout(timer)` 没有用例 · 证据：M107（没登记块，没重跑） · 不修：只算建议
- [建议] 翻页的两处守卫没有用例 · 证据：M72、M74（没登记块，没重跑） · 不修：只算建议
- [建议] `other_rows` 和 `blank_rows` 谁优先没有用例 · 证据：M12 · 不修：只算建议（突变已红，验收 11）
- [建议] 另有约 19 个同类存活没列（突变视角） · 无证据（没列突变块） · 不修：只算建议
- [建议] 复审新看到：验收 5 第三段删掉 `expectAllEqualCsv(fake)` 后，`clean --rows skill` 不改演示行这件事只靠 `deletedIds == [skill]` 守，非删除的写请求没断言；可以补一句「这段时间的写请求只有那一个删除」。不是 blocker，也不是修复造成的生产代码退化 · 证据：`git diff 71a47242 ffeef9cf -- tests/repo/factory-demo-feishu-load.test.ts` 里验收 5 第三段 · 不修：只算建议

## 走查 · 2026-12-06 · 对真表格「Mortise 演示封测厂」
owner 逐条同意（经主会话转达）：a「同意跑 a」；b 到 e「同意跑 b、c、d、e」。原始命令和输出在 `.sdd/local/walkthrough/factory-demo-feishu-load/`，下面编号已打码。密钥只经环境变量传给进程。

| 条 | 命令 | 退出码 | 请求数 | 结果 |
|---|---|---|---|---|
| a | `load --app-token <app> --dry-run` | 0 | 2 | 打算建 9 张表，加 429 行，删 0 行 |
| b | `load --app-token <app>` | 0 | 39 | 建了 9 张表（`table_id` 都是 `<tbl>`），加 429 行（1、13、3、15、105、208、46、19、19），删 0 |
| c | `verify --app-token <app>` | 0 | 12 | 9 张表全是 synthetic 行，行数同上，逐格一致，`result: ok` |
| d | `load --app-token <app>` | 0 | 30 | 各表 `added`、`deleted` 都是 0 |
| e | `config --app-token <app> --template skill-packs/manufacturing/examples/systems.json --out .sdd/local/systems.factory-demo.json`，再 `systems-check` | 0、0 | 2 | 写好本机配置，没有占位符留下；`systems-check` 输出 `ok`。`pm_plans` 不在样例模板里，`table_id` 为 null |

表格里原有的「Table」（5 行空行）和 `zz_probe`（0 行）没被读、没被改。验收 15 还差 owner 打开表格抽查。

## 人工抽查 · 2026-12-06 · 验收 15 人工那一半
主会话在浏览器里替 owner 点开表格，owner 在旁边看（经主会话转达）。九张表的行数，以及每张表第一行抽的三个值（清单见上面「走查」之后发给主会话的抽查清单：日期、时刻、整数、4 位小数、单选各有覆盖）全部和 CSV 对上；`downtime_events` 第一行的时刻显示 08:12 / 08:49，没有时区偏差。

## 验收 · 2026-12-06
- 主会话问之前先向 owner 说明：数据已装进真表格，九张表抽查全对；然后出选择题「演示数据装进飞书这份 spec（factory-demo-feishu-load）：数据已装进真表格，九张表抽查全对。要把它改成『已实现』吗？」，选项「factory-demo-feishu-load 改 implemented」和「先不改」。
- owner 验收：点选「factory-demo-feishu-load 改 implemented」（2026-12-06，由主会话转达；不是逐字打的）。此前两次回「都按这个办」，没点名，不算。spec 页头的 Status 和 Approved、总参考阶段表的状态列随之改。
- 收尾时把 main（含 feishu-approval，c5f23aa）合进分支，冲突只在 runbook，两边都留；合并后 `pnpm check` 1186 个用例、`pnpm test:pg` 123 个用例全过。

单点核对：adb8fe24 · 看了 spec「开放问题」收口和修订记录、plan Open、总参考「以后再说」新增行，没有改要求 · 通过
