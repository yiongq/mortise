# systems-config · log

## 挑刺评审 · 2026-12-04 · 审过 22fa7cf
评审：新上下文的子 agent（Opus），没参与起草。角度：对照代码、安全和权限、测试、范围、决策卡写得公不公道。按四张卡都选推荐项来审。
结论：要先改；2 条 blocker、11 条 major，都已处置，1 条交 owner（D5）。
突变：无（审 spec）
- [blocker] 「`tools` 写成 `"*"` 时不查」有两种读法，按宽的读法 `{ tools: "*", approval: ["demo_wirte"] }` 能加载，写操作不用审批 · 证据：`packages/core/src/guard.ts` 的 `authorizeTool` 对 `*` 放行所有工具，`packages/core/src/rbac.ts` 的 `roleRequiresApproval` 按名字全等匹配 · 已修：写明只跳过 `tools` 本身、`approval` 照查；验收 8 加这种写法
- [blocker] 角色名写成 `__proto__` 时整个角色被校验库跳过，里面写错什么都能加载，规矩第 3 条做不到 · 证据：实跑，`roles` 里放 `__proto__` 和 `r`，加载成功且结果只有 `r` · 已修：检查顺序加「保留键」一步，任何一层出现 `__proto__` 都拒绝；加验收 9；记成 agent 自定
- [major] 规矩「`message` 里没有文件中任何字符串值或数字值」按子串判断写不成测试，还和验收 7、8 自相矛盾（文件里有值 `1`、`"n"`） · 已修：规矩改成放标记串来查；验收 7、8 里的值换成不会撞上的
- [major] `JSON.parse` 的报错文字会带出文件片段，原验收发现不了 · 证据：实跑，报错含 `..."onnector":SENTINEL-j"...` · 已修：写明解析和读文件的报错文字不带进来；验收 11 加不合法 JSON 夹标记串
- [major] 检查命令没说去掉开头的 `--`，照字面合法文件也退出 1；「不读环境变量」和「相对 INIT_CWD」矛盾 · 证据：pnpm 10.30.2 实跑收到 `["--","some/file.json"]` · 已修：写明先去掉一个 `--`、只读 `INIT_CWD`；验收 16 加这两种
- [major] 形状问题里缺键、类型不对没要求带原因；并集位置上校验库的路径到不了出错处 · 证据：实跑，`tools` 写成字符串时路径停在 `tools`，审批条件的值类型不对时停在 `approval` 的条目下标 · 已修：加原因词 `unknown_key`、`invalid_shape`，位置要求按校验库给得出的写；验收 6 加类型不对的情形
- [major] 后台进程一侧没写在哪读文件、怎么校验；它现有的写法把空字符串当没设、相对当前目录解析；`systemsFactory` 拿不到文件内容 · 证据：`packages/server/src/runtime-config.ts` 的 `parseServeRuntimeConfig` 见到 `WORKER_DATABASE_URL` 就抛错；`packages/server/src/cli/worker.ts` 的 `runWorker` · 已修：加 `readSystemsConfigFile` 给两边共用，写明 `runWorker` 的签名变化；验收 15 加空字符串
- [major] 验收 14、15 只断言「没调用」，环境漏配一项也恒过；`runWorker` 的 `["run"]` 本身就抛错；后台进程的连接池不能注入，「也不连数据库」测不到 · 证据：实跑 `parseWorkerArgs(["run"])` 抛错，空数组才是 run · 已修：两条都加正向对照，参数写明空数组，「怎么算做完」里后台进程只说不启动
- [major] 超限的两条验收只看 `message`，先解析再判大小、先查形状再数条数的写法也能过 · 已修：超大输入断言 `JSON.parse` 没被调用；33 条每条带多余键 `rabc`，断言 `message` 里没有它
- [major] 两处后果没写进代价：`mask` 字段名拼错会多给；后台进程按 `mask` 抹投递回执，两边文件不一样时回执里会留字段 · 证据：`packages/core/src/guard.ts` 的 `maskFields`、`packages/core/src/delivery.ts` 的 `systemMask` · 已修：代价补两处，D1 题干和 evidence 的 P2 补一句
- [major] 改了系统配置后检查命令说没问题，服务仍可能因为服务配置文件里还写着已删掉的工具而起不来 · 证据：`packages/server/src/config.ts` 的 `loadRequestConfig` 核对工具名是否已注册 · 已修：写进代价和检查命令的说明；让检查命令连服务配置一起查是新机制，这次不做
- [major] `options`、`invalid_options` 是为以后的飞书准备的，这次用不上，指不回 owner 的话或决策卡 · 已修：删掉，记成 agent 自定，留给第一个要选项的连接器的 spec
- [major] D1-B 的代价写重了（加可选键走增补就行）；D3 把产品选择和「和 00 怎么连」混在一张卡里，没给出合规的那一项 · 证据：流程文档「改动两条路」里增补是「只加不减」；fix-rbac-rows 同样情况单独出了卡 · 已修 D1-B 的代价；交 owner：拆出 D5
- 建议（接受）：读文件只读到上限、拒绝非普通文件；字符串输入的字节数按 UTF-8 算；两条都是不认识的连接器时两种原因都报；后台进程自己的演示开关也会冲突，增补里补一句；「不带值」后面注明键名会出现；plan 的交接和实际提交对不上，已改
- 建议（不修）：只按种类名判重、不按系统名和工具名判 · 只在测试里自造种类清单时出现，服务启动时现有检查会拦；深层嵌套让校验栈溢出 · 要刻意构造，写进「不防什么」；把演示开关做成在文件前面插一条 · 少一个原因词但改动更大，不值；测试直接调 `runWorker` 会挂信号处理器 · spec 写明怎么调起不规定
- 既有问题（不属于这份 spec）：00「14. 命令行」写的是 `worker run | health`，但 `parseWorkerArgs(["run"])` 会抛错，空参数才是 run · 记进总参考「以后再说」

## 可测性试译 · 2026-12-04 · 审过 ddd4439
试译：新上下文的子 agent（Sonnet），只读 spec.md。
- 验收 3、10 · 测试里造的种类返回什么样的连接器没写 · 改了 spec：验收开头写明照 `Connector` 的形状，每个工具一项、各字段取什么值
- 验收 8 · `approval` 里的名字不在同角色的 `tools` 里时过不过得了形状检查没写 · 改了 spec：「检查的先后和报错」第 5 步写明形状检查不看这层关系
- 验收 11 · 审批条件里 `gt: "x"` 为什么抛错没写 · 改了 spec：同一步写明比较值不是数字算 `invalid_shape`
- 规矩 2 · 「任何一个值的位置」和括号里六种的关系没说 · 改了 spec：写明要测的就是验收 11 列的六处
- 规矩 3 · 「顶层」指哪层、测几个系统没说 · 改了 spec：写明是最小文件那一条的 `rbac` 里的五层，条目和文件顶层由验收 6 守
- 规矩 4 · 「不会被当成代码加载」在哪看得见没写 · 改了 spec：改成三种路径样的名字和清单外的 `demo` 都按 `unknown_connector` 抛错
- 规矩 5 · 没有基线，是类型还是运行时值没说 · 改了 spec：列出现有七个成员和三个字段，写明是类型、不写运行时测试、靠评审核对差异
- 规矩 6 · 没有基线、用什么检查没说 · 改了 spec：写明由现有的守卫测试和依赖方向检查守着，不另写用例
- 规矩 1 · 「之前」的返回值没给，空字符串算不算「不给」没说 · 改了 spec：写明由验收 1 守、现有用例一条不改全过；空字符串和零字节算给了，按 `invalid_json`
- 验收 14 · `startServe` 的参数、环境怎么准备、假连接池要返回什么没写 · 改了 spec：写明签名、照 `tests/server/serve.test.ts` 现有做法准备、对照只看 `createPool` 被调用
- 验收 15 · `runWorker` 的参数位置、后台配置怎么给、失败时拒绝还是返回没写 · 改了 spec：写明四个参数、`systemsFactory` 用默认、后台配置和演示开关在哪、失败不拒绝所以只看 `startRuntime`

## 评审 · 2026-12-04 · 审过 11015ef
结论：不通过    评审：heavy，三个视角各派一个新子 agent，只读评审包：对照 spec（Opus）、安全（Opus）、突变（Opus）；汇总评审是新派的子 agent（Opus），只读评审包和三个视角的回复原文。带证据的发现都有存活突变或代码为证，没有只靠复现步骤的，没派反驳者。三个视角都核对了 tamper（没有标出削弱）、门禁文件和 AGENTS.md 硬规矩（没改）、`safe-log.ts` 和 `packages/core`、`packages/connectors`（差异里没改）；`--red-on-base` 三个视角都没拿到结果（沙箱里建不了基线，或基线因已知的 `cli.test.ts` 不全绿而中止），新测试名里没有「复现」。不通过的原因：8 条带证据的 major 都还没有处置，各视角写的是「待处置」「待作者」，三种合法开头都不适用，处置栏暂写「待处置」，作者给出处置清单后由复审补上；本轮没有 PR，未开自动合并
突变：三个视角共出 91 个（对照 spec 45、安全 22、突变 24），首跑存活 30 个（15、5、10），其中对照 spec 的 2 个是等价突变，不算存活。登记 70 块，文件、原文、改成三样完全相同的 11 组合并（少 12 块），改号成 M1–M58，每块末尾的「来源」行写原视角和原编号，下面发现里的编号都已换成新编号。登记的块里存活 17 个：M7、M12、M13、M15、M16、M19、M23、M35、M40、M43、M45、M48、M49、M50、M52、M53、M54，都还没处理；其中 M35、M52、M53 对应的是建议级发现。对照 spec 视角另有 6 个建议级存活没登记（它说登记了会被 CI 的 `--mutants` 拦住，不该由建议来拦）
发现：
- [major] 「报错不带值」只按验收 11 的六处测了：`duplicate_connector` 的报错带上重复的连接器名、`approval` 里（字符串条目和 `{ tool, when }` 条目）的未知工具名带进报错，测试仍全绿（对照 spec、安全、突变三个视角都报了，突变视角只报了重复连接器一处）。三边都定 major：对照 spec 依据违反「一直要成立的规矩」第 2 条（「文件里任何一个值的位置」）的底线，并指出真发生时落在定级表 blocker「报错…带出了文件里的值」；安全依据定级表 major「验收写得测不出它要守的行为」，现在的代码没有泄露，所以不按 blocker 行定；突变依据规矩的底线，并指出规矩本身把要测的位置限在这六处，缺口也在 spec 上 · 证据：存活突变 M15（approval）、M16（重复连接器）。对照 spec：`approval: ["SENTINEL-4e7c-appr"]` 打上 M15 后 message 是 `…approval.0: unknown_tool SENTINEL-4e7c-appr`；两条都写 `connector: "SENTINEL-8b1f-dupl"`，打上 M16 后 message 含 `duplicate_connector SENTINEL-8b1f-dupl`；基线上两处都不带值；这两处改法和已被测住的 M14（`tools` 里的工具名）是同一种写法，加诊断信息时会顺手写出来。安全：两条 connector 都写 `SENTINEL-dup-0001`，M16 下报错变成 `systems.1: duplicate_connector SENTINEL-dup-0001`；`approval: ["SENTINEL-appr-0002"]` 和 `{ tool: "SENTINEL-appr-0003", when }` 两种写法在 M15 下都原样出现在报错里；两个突变跑完 systems-config 测试和全量 unit 后仍然绿；`runSystemsCheck` 会把这段报错原样打到错误输出；`problem()` 本来就有 `detail` 参数，`unknown_key` 已经在用，顺手多传一个值就成了。突变：M16 下全绿，这样改是为了让报错更友好，很可能顺手写出来 · 待处置（对照 spec 注：验收 11 补这两处算收紧，ready 期可改）
- [major] 同一处有多个错时只报第一个，测试测不出来：同一个对象上有几个不认识的键（顶层和条目的 `unknownKeys`、权限里 zod 的 `issue.keys`），或一条 `rbac` 里 zod 报了多个问题；验收 10 只把多余键分在不同条目上，只测了「每条一个错、错在两条里」（对照 spec、突变两个视角报了，都定 major，都依据定级表 major「同一步里多处写错只报出一部分」） · 证据：存活突变 M12、M13（对照 spec）、M48、M49（突变）。对照 spec：条目 `{connector:"demo", rbac:…, rabc:1, extraKey:1}` 在基线上报 `systems.0: unknown_key rabc; systems.0: unknown_key extraKey`，打上 M12 后只剩 `rabc`；行规则 `{field, equals, operator, extraKey}` 在基线上两个键都报，打上 M13 后只剩 `operator`；本文件全绿，全量没有多出来的红。突变：M48 把 `shape` 里 `unknownKeys` 的循环改成 `find`、只报第一个键，M49 只取 `error.issues` 的第一项，测试仍然绿；两种都是普通重写时会顺手写出来的 · 待处置
- [major] 报错的固定前缀 `systems configuration rejected: `（`packages/server/src/systems.ts` 的 `fail`）本来就有 `systems` 这个词，「`message` 里有 `systems`」的断言恒真，量不出位置对不对：突变视角列的是验收 4、5、6、8、10、16，外加验收 9 第二种情形的位置检查整个落空，对照 spec 视角列的是验收 4、5、6、9（第二种输入）、10、16；把位置里的顶层 `systems` 去掉，报错变成 `systems configuration rejected: 0.connector: unknown_connector`，接口第 4 节「从顶层起一路的键名和下标」已不成立，测试仍全绿（突变、对照 spec 两个视角报了）。定级不同：突变定 major（定级表 major「验收写得测不出它要守的行为」），对照 spec 定建议（定级表建议「报错文字的措辞和格式」：顶层只有一个键，下标还在，位置读得出）。按定级表 major 行「验收写得测不出它要守的行为」定 major：这条说的是验收里那项断言恒真、量不出它要守的位置，正是这一行 · 证据：存活突变 M43（`meaning` 的路径）、M45（`shape` 的路径）；对照 spec 视角打了同样两处（`const path: Path = [index]`），全绿，没登记；突变视角指出这和修订记录里已经修过的 `r` 是 `roles` 子串那一处是同一类问题；对照 spec 视角指出改前缀就能让断言恢复作用 · 待处置（对照 spec 视角按建议写的是「不修：只算建议」，定成 major 后不适用）
- [major] 命令行入口 `systems-check` 没有测试：去掉 `systems-check.ts` 末尾 `process.exitCode = await runSystemsCheck(...)` 的赋值，文件有错时命令照样打印原因，却退出 0，测试全绿（对照 spec、突变两个视角报了，都定 major，都依据定级表 major「检查命令的退出码不对」） · 证据：存活突变 M23。对照 spec：`node --import tsx packages/server/src/cli/systems-check.ts <connector 为 nosuch 的文件>`，基线退出 1，打上 M23 后退出 0，两次都打印 `systems configuration rejected: systems.0.connector: unknown_connector`；验收 16 只测 `runSystemsCheck` 的返回值，全仓库提到 `systems-check` 或 `runSystemsCheck` 的只有 `systems-config.test.ts`。突变：对一份坏文件执行 `node --import tsx src/cli/systems-check.ts -- <bad.json>`，打了突变错误照常打印、`exit=0`，原代码 `exit=1`；`package.json` 里的 `systems-check` 脚本和入口那段都没被调用过，同仓库的 `keygen`、`generate-credential` 在 `tests/server/cli.test.ts` 里有 `spawnSync` 子进程测试 · 待处置
- [major] 验收 17 要求 `message` 等于 `unreadable` / `too_large`，测试却用 `toThrow("unreadable")`、`toThrow("too_large")` 判子串，比验收弱；把文件系统的报错文字拼进去，测试仍全绿（安全、突变两个视角报了，都定 major，都依据「正常改法让验收不成立至少是 major」的底线） · 证据：存活突变 M40。安全：改后 `readSystemsConfigFile({SYSTEMS_CONFIG_FILE:"/nonexistent/secret-dir/systems.json"})` 抛出 `unreadable: ENOENT: no such file or directory, open '/nonexistent/secret-dir/systems.json'`；在突变下 systems-config、serve、runtime、audit-cli 四个测试文件共 38 条全部通过，全量跑时只有 audit-cli 红，它在基线上本来就会超时，而且不引用 runtime-config。突变：`message` 变成 `"unreadable: ENOENT: no such file or directory, open '<路径>'"`，验收 14、16、17 仍然全绿。两边都指出：今天 serve 和 worker 只记 `startup_failed`，检查命令只输出固定词，眼下没有输出泄漏，但验收 17 的原文在这个突变下已经不成立 · 待处置
- [major] 接口第 4 节第 2 步「不是合法的 UTF-8 → `invalid_json`」没有测试：去掉 `TextDecoder` 的 `fatal: true` 后测试全绿，按错编码存的文件不再被拒，非 ASCII 的字段名变成乱码照常加载，`mask` 里的字段名对不上，那个字段原样返回，等于多给（对照 spec、安全、突变三个视角都报了）。定级不同：对照 spec、安全定 major（定级表 major「验收写得测不出它要守的行为」：验收 13 只测了 `not json`、`[]` 和空串，第 2 步把不合法 UTF-8 归在同一个原因下；对照 spec 写明多一个前提：把文件存成 GBK 算「防谁」里的手误，安全认为文件存错编码正是「防谁」里写的手误）；突变定建议（后果落在「意思写错」那一类）。按定级表 major 行「验收写得测不出它要守的行为」定 major；第 2 步明写要拒绝，不是「不防什么」里接受的意思写错 · 证据：存活突变 M19（对照 spec、安全）、M54（突变，同一处同一种改法，片段宽度不同）；不带 `fatal` 正是 `new TextDecoder()` 和 `Buffer#toString()` 的默认行为，换成 `Buffer#toString` 效果一样。对照 spec：内容为 `{"systems":[{"connector":"demo","rbac":{"roles":{"r":{"tools":["demo_read"],"mask":["手机号"]}}}}]}` 的 GBK 文件，基线 `systems-check` 输出 `systems configuration rejected: invalid_json`、退出 1；打上 M19 后输出 `ok`、退出 0，加载出的 `mask` 是 `["�ֻ���"]`。安全：把 `mask: ["größe"]` 按 ISO-8859-1 存成字节，未改的代码上加载报 `invalid_json`，M19 下加载成功，mask 变成 `gr��e`；`maskFields([{id:1,"größe":42}], ["gr��e"])` 返回 `[{"id":1,"größe":42}]`，本该抹掉的字段原样返回。突变：字符串值里的坏字节会被换成 U+FFFD，文件照样加载成功 · 待处置
- [major] 条目缺 `connector`，或 `connector` 不是字符串，应该报 `invalid_shape`，这条没有测试；删掉 `shape` 里那句检查后，这种文件加载成功、少一个系统，`systems-check` 也说 ok（对照 spec 视角；依据定级表 major「验收写得测不出它要守的行为」：验收 6 守「缺键、类型不对」，只测了缺 `rbac` 和 `tools` 类型不对） · 证据：存活突变 M7。`{"systems":[{"rbac":{"roles":{"r":{"tools":["demo_read"]}}}}]}` 和 `connector: 5`，基线都抛 `systems.0.connector: invalid_shape`；打上 M7 后都返回 0 个系统、不报错 · 待处置
- [major] D：`packages/server/src/systems.ts` 多导出了 `MAX_SYSTEMS_CONFIG_BYTES`，接口第 3 节列的 systems.ts 导出里没有它，全仓库只有 systems.ts 自己用，哪条验收都没要求它（对照 spec、突变两个视角报了）。定级不同：对照 spec 按模板 D 定 major；突变定建议（它是 server 包内部的一个常量，不是状态、机制或配置项），并写明汇总评审可以改判。表里没有对应的行，取两边里高的一级，定 major · 证据：那处代码（`export const MAX_SYSTEMS_CONFIG_BYTES = 1024 * 1024;`），加 grep 结果（只有 `systems.ts` 自己在用）；对照 spec：删 `export` 一个词就行，`config.ts` 的 `readRegularFile` 改成导出是为了照接口第 1 节复用现成的读文件函数，不算多做 · 待处置（按模板 D，处置只能是删掉或交 owner）
- [建议] 字符串输入按 UTF-16 长度（`raw.length`）而不是 UTF-8 字节数算上限，测试抓不到，因为测试只用了 ASCII 的 `x`（对照 spec、安全、突变三个视角都报了，都定建议，都依据定级表建议「只有手拼对象…才出现的情形」：serve 和 worker 传的是 `readRegularFile` 读出来的 Uint8Array，最多 1 MiB，`readSystemsConfigFile` 已先按字节拦住） · 证据：存活突变 M35（安全）、M53（突变），同一处同一种改法，片段宽度不同；对照 spec 视角打了同样的改法，没登记。对照 spec：120 万字节（40 万字符）的字符串被解析并加载。安全：一段 1,200,021 字节、600,021 个字符的字符串，在突变下没报 `too_large`，`JSON.parse` 被调用了 1 次；未改的代码上是 0 次，并报 `too_large` · 不修：只算建议（突变视角写的是「待作者」）
- [建议] 服务这一侧的 `demo_conflict` 没有测试：接口第 4 节说服务和后台进程「两边都这样」，验收 15 只测了后台进程；把服务改成「设了文件就不开演示」后全绿。这种改法带着意图，不像手误，所以只算建议；但真这么写了，后果属于定级表的 blocker 一类（突变视角） · 证据：存活突变 M52 · 待处置
- [建议] `unknown_tool` 改成按所有种类的工具名查也全绿：alpha 的角色写 `b_read` 能加载。依据定级表建议「只有…自造种类清单才出现的情形」：内置清单只有 demo 一种（对照 spec 视角） · 证据：存活突变（对照 spec 视角出的，没登记） · 不修：只算建议
- [建议] `connector` 为空串时，检查去掉 `connector === ""` 后报成 `unknown_connector` 而不是 `invalid_shape`，测试全绿；文件仍被拒、位置也在。依据定级表建议「报错文字的措辞和格式」（对照 spec 视角） · 证据：存活突变（对照 spec 视角出的，没登记） · 不修：只算建议
- [建议] 连接器名改成大小写不敏感匹配也全绿：`"DEMO"` 会加载成 demo。要专门加 `toLowerCase` 才写得出来，是有意的改动，不像无心之失（对照 spec 视角） · 证据：存活突变（对照 spec 视角出的，没登记） · 不修：只算建议

### 突变 M1 · systems-config 验收 1 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
          mask: ["secret"],
          approval: ["demo_write"],
```
改成：
```ts
          mask: ["secret"],
```
演示开关那份写死的权限去掉 `requester` 的审批。
首跑：红（验收 1）
来源：对照 spec M1；突变 M1

### 突变 M2 · systems-config 验收 2 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
  return [...(options.demoEnabled ? [demoBinding()] : []), ...fromFile];
```
改成：
```ts
  return options.demoEnabled ? [demoBinding()] : [];
```
`createRuntimeSystems` 丢掉文件里的系统。
首跑：红（验收 2、15）
来源：对照 spec M2

### 突变 M3 · systems-config 验收 3 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    systems.push({ connector, rbac: entry.rbac });
```
改成：
```ts
    systems.unshift({ connector, rbac: entry.rbac });
```
返回顺序和文件相反。
首跑：红（验收 3）
来源：对照 spec M3；安全 M3

### 突变 M4 · systems-config 验收 4 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    if (!type) return void problems.push(problem([...path, "connector"], "unknown_connector"));
```
改成：
```ts
    if (!type) return;
```
不认识的连接器悄悄跳过。
首跑：红（验收 4、10、11、16，规矩「连接器只能来自种类清单」）
来源：对照 spec M4

### 突变 M5 · systems-config 验收 5 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    if (seen.has(entry.connector)) problems.push(problem(path, "duplicate_connector"));
    seen.add(entry.connector);
```
改成：
```ts
    seen.add(entry.connector);
```
不查重复的连接器。
首跑：红（验收 5、10）
来源：对照 spec M5

### 突变 M6 · systems-config 验收 6 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
      unknownKeys(entry, ["connector", "rbac"], path);
      const connector = entry.connector;
```
改成：
```ts
      const connector = entry.connector;
```
条目上的多余键不查。
首跑：红（验收 6、10、11、14、15）
来源：对照 spec M6

### 突变 M7 · systems-config 验收 6 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
      const connector = entry.connector;
      if (typeof connector !== "string" || connector === "")
        problems.push(problem([...path, "connector"], "invalid_shape"));
```
改成：
```ts
      const connector = entry.connector;
```
删掉 `connector` 的形状检查：条目缺 `connector` 或写成数字时，下面 `typeof connector === "string"` 那句不收它，也不报错，文件加载成功、少一个系统。
首跑：存活（本文件 25 条全过；全量里没有多出来的红）
来源：对照 spec M7

### 突变 M8 · systems-config 验收 7 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
            ...issue.path.map((part) => (typeof part === "symbol" ? "?" : part)),
```
改成：
```ts
            ...issue.path.filter((part) => typeof part === "string"),
```
权限里的位置丢掉数组下标。
首跑：红（验收 7）
来源：对照 spec M8

### 突变 M9 · systems-config 验收 8 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
      (role.approval ?? []).forEach((approval, at) => {
```
改成：
```ts
      (Array.isArray(role.tools) ? (role.approval ?? []) : []).forEach((approval, at) => {
```
`tools` 是 `"*"` 时不查 `approval`。
首跑：红（验收 8）
来源：对照 spec M9；安全 M8；突变 M8

### 突变 M10 · systems-config 验收 9 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
  if (Array.isArray(value)) {
    value.forEach((item, index) => reservedKeys(item, [...path, index], found));
  } else if (plainObject(value)) {
```
改成：
```ts
  if (plainObject(value)) {
```
找 `__proto__` 时不进数组。
首跑：红（验收 9）
来源：对照 spec M10

### 突变 M11 · systems-config 验收 10 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    if (!type) return void problems.push(problem([...path, "connector"], "unknown_connector"));
```
改成：
```ts
    if (!type) fail([...problems, problem([...path, "connector"], "unknown_connector")]);
```
含义检查遇到第一个不认识的连接器就停。
首跑：红（验收 10）
来源：对照 spec M11

### 突变 M12 · systems-config 验收 10 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    for (const key of Object.keys(value))
      if (!known.includes(key)) problems.push(problem(path, "unknown_key", key));
```
改成：
```ts
    const extra = Object.keys(value).find((key) => !known.includes(key));
    if (extra !== undefined) problems.push(problem(path, "unknown_key", extra));
```
顶层和条目上同一个对象有几个多余键时只报第一个。
首跑：存活（本文件 25 条全过；全量里没有多出来的红）
来源：对照 spec M12

### 突变 M13 · systems-config 验收 10 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
            for (const key of issue.keys) problems.push(problem(at, "unknown_key", key));
```
改成：
```ts
            problems.push(problem(at, "unknown_key", issue.keys[0]));
```
权限配置里同一个对象有几个多余键时只报第一个。
首跑：存活（本文件 25 条全过；全量里没有多出来的红）
来源：对照 spec M13

### 突变 M14 · systems-config 验收 11 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
          if (!tools.has(tool)) problems.push(problem([...rolePath, "tools", at], "unknown_tool"));
```
改成：
```ts
          if (!tools.has(tool)) problems.push(problem([...rolePath, "tools", at], "unknown_tool", tool));
```
`tools` 里的未知工具名带进报错。
首跑：红（验收 11「工具名」）
来源：对照 spec M14

### 突变 M15 · systems-config 验收 11 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
          problems.push(problem([...rolePath, "approval", at], "unknown_tool"));
```
改成：
```ts
          problems.push(problem([...rolePath, "approval", at], "unknown_tool", typeof approval === "string" ? approval : approval.tool));
```
`approval` 里的未知工具名带进报错。
首跑：存活（本文件 25 条全过；全量里没有多出来的红）
来源：对照 spec M15；安全 M13

### 突变 M16 · systems-config 验收 11 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    if (seen.has(entry.connector)) problems.push(problem(path, "duplicate_connector"));
```
改成：
```ts
    if (seen.has(entry.connector)) problems.push(problem(path, "duplicate_connector", entry.connector));
```
重复的连接器名带进报错。
首跑：存活（本文件 25 条全过；全量里没有多出来的红）
来源：对照 spec M16；安全 M12

### 突变 M17 · systems-config 验收 12 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    options.systemsConfig === undefined ? [] : loadSystemsConfig(options.systemsConfig);
  if (options.demoEnabled && fromFile.some((binding) => binding.connector.system === "demo"))
    fail(["demo_conflict"]);
```
改成：
```ts
    options.systemsConfig === undefined ? [] : loadSystemsConfig(options.systemsConfig);
```
不查演示开关和文件同时开 `demo`。
首跑：红（验收 12、15）
来源：对照 spec M17

### 突变 M18 · systems-config 验收 13 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
  if (bytes > MAX_SYSTEMS_CONFIG_BYTES) fail(["too_large"]);
```
改成：
```ts
  if (bytes >= MAX_SYSTEMS_CONFIG_BYTES) fail(["too_large"]);
```
上限差一。
首跑：红（验收 13）
来源：对照 spec M18；安全 M15

### 突变 M19 · systems-config 验收 13 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
        : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
```
改成：
```ts
        : new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw);
```
不合法的 UTF-8 不再拒绝，换成替换字符照常加载（`new TextDecoder()`、`Buffer#toString()` 的默认行为就是这样）。
首跑：存活（本文件 25 条全过；全量里没有多出来的红）
来源：对照 spec M19；安全 M16

### 突变 M20 · systems-config 验收 14 · 门禁 test
文件：packages/server/src/cli/serve.ts
原文：
```ts
  const systemsConfig = readSystemsConfigFile(env);
```
改成：
```ts
  let systemsConfig: Uint8Array | undefined;
  try {
    systemsConfig = readSystemsConfigFile(env);
  } catch {}
```
服务读不了文件时当成没设。
首跑：红（验收 14）
来源：对照 spec M20；突变 M18

### 突变 M21 · systems-config 验收 15 · 门禁 test
文件：packages/server/src/cli/worker.ts
原文：
```ts
  }) => Promise<SystemBinding[]> = async (options) => createRuntimeSystems(options),
```
改成：
```ts
  }) => Promise<SystemBinding[]> = async (options) =>
    createRuntimeSystems({ demoEnabled: options.demoEnabled }),
```
后台进程的默认工厂丢掉文件内容。
首跑：红（验收 15）
来源：对照 spec M21；突变 M19

### 突变 M22 · systems-config 验收 16 · 门禁 test
文件：packages/server/src/cli/systems-check.ts
原文：
```ts
  const values = args[0] === "--" ? args.slice(1) : args;
```
改成：
```ts
  const values = args;
```
不去掉开头的 `--`。
首跑：红（验收 16）
来源：对照 spec M22

### 突变 M23 · systems-config 验收 16 · 门禁 test
文件：packages/server/src/cli/systems-check.ts
原文：
```ts
  process.exitCode = await runSystemsCheck(process.argv.slice(2), {
```
改成：
```ts
  await runSystemsCheck(process.argv.slice(2), {
```
命令行入口不把结果设成退出码：文件有错时打印了原因，进程却退出 0。
首跑：存活（本文件 25 条全过；全量里没有多出来的红）
来源：对照 spec M23；突变 M20

### 突变 M24 · systems-config 验收 17 · 门禁 test
文件：packages/server/src/runtime-config.ts
原文：
```ts
    tooLarge = error instanceof Error && error.message === "File too large.";
```
改成：
```ts
    tooLarge = false;
```
超限也报 `unreadable`。
首跑：红（验收 17）
来源：对照 spec M24

### 突变 M25 · systems-config 验收 1 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
          approval: ["demo_write"],
```
改成：
```ts
          // approval: ["demo_write"],
```
首跑：红（systems-config.test.ts）
来源：安全 M1

### 突变 M26 · systems-config 验收 2 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    systems.push({ connector, rbac: entry.rbac });
```
改成：
```ts
    systems.push({ connector, rbac: demoBinding().rbac });
```
首跑：红（systems-config.test.ts）
来源：安全 M2

### 突变 M27 · systems-config 验收 4 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    const type = types.find((candidate) => candidate.name === entry.connector);
```
改成：
```ts
    const type = types.find((candidate) => candidate.name === entry.connector) ?? types[0];
```
首跑：红（systems-config.test.ts）
来源：安全 M4

### 突变 M28 · systems-config 验收 5 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    seen.add(entry.connector);
```
改成：
```ts
    // seen.add(entry.connector);
```
首跑：红（systems-config.test.ts）
来源：安全 M5

### 突变 M29 · systems-config 验收 6 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
      unknownKeys(entry, ["connector", "rbac"], path);
```
改成：
```ts
      // unknownKeys(entry, ["connector", "rbac"], path);
```
首跑：红（systems-config.test.ts）
来源：安全 M6

### 突变 M30 · systems-config 验收 7 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
          if (issue.code === "unrecognized_keys")
            for (const key of issue.keys) problems.push(problem(at, "unknown_key", key));
```
改成：
```ts
          if (issue.code === "unrecognized_keys") continue;
```
首跑：红（systems-config.test.ts）
来源：安全 M7

### 突变 M31 · systems-config 验收 9 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
  if (reserved.length > 0) fail(reserved);
```
改成：
```ts
  // if (reserved.length > 0) fail(reserved);
```
首跑：红（systems-config.test.ts）
来源：安全 M9

### 突变 M32 · systems-config 验收 10 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    if (!type) return void problems.push(problem([...path, "connector"], "unknown_connector"));
```
改成：
```ts
    if (!type) fail([problem([...path, "connector"], "unknown_connector")]);
```
首跑：红（systems-config.test.ts）
来源：安全 M10

### 突变 M33 · systems-config 验收 11 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
  } catch {
    // JSON.parse quotes a piece of its input in the error text, so that text is dropped.
    fail(["invalid_json"]);
```
改成：
```ts
  } catch (error) {
    fail(["invalid_json", (error as Error).message]);
```
首跑：红（systems-config.test.ts）
来源：安全 M11

### 突变 M34 · systems-config 验收 12 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
  if (options.demoEnabled && fromFile.some((binding) => binding.connector.system === "demo"))
    fail(["demo_conflict"]);
```
改成：
```ts
  // if (options.demoEnabled && fromFile.some((binding) => binding.connector.system === "demo"))
  //   fail(["demo_conflict"]);
```
首跑：红（systems-config.test.ts）
来源：安全 M14

### 突变 M35 · systems-config 验收 13 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
  const bytes = typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw.byteLength;
```
改成：
```ts
  const bytes = typeof raw === "string" ? raw.length : raw.byteLength;
```
首跑：存活
来源：安全 M17

### 突变 M36 · systems-config 验收 14 · 门禁 test
文件：packages/server/src/cli/serve.ts
原文：
```ts
  const systemsConfig = readSystemsConfigFile(env);
```
改成：
```ts
  let systemsConfig: Uint8Array | undefined;
  try {
    systemsConfig = readSystemsConfigFile(env);
  } catch {
    systemsConfig = undefined;
  }
```
首跑：红（systems-config.test.ts）
来源：安全 M18

### 突变 M37 · systems-config 验收 15 · 门禁 test
文件：packages/server/src/cli/worker.ts
原文：
```ts
      demoEnabled: config.demoEnabled,
```
改成：
```ts
      demoEnabled: false,
```
首跑：红（systems-config.test.ts）
来源：安全 M19

### 突变 M38 · systems-config 验收 16 · 门禁 test
文件：packages/server/src/cli/systems-check.ts
原文：
```ts
  if (values.length !== 1 || !file) {
```
改成：
```ts
  if (!file) {
```
首跑：红（systems-config.test.ts）
来源：安全 M20

### 突变 M39 · systems-config 验收 17 · 门禁 test
文件：packages/server/src/runtime-config.ts
原文：
```ts
    tooLarge = error instanceof Error && error.message === "File too large.";
```
改成：
```ts
    tooLarge = error instanceof Error;
```
首跑：红（systems-config.test.ts）
来源：安全 M21

### 突变 M40 · systems-config 验收 17 · 门禁 test
文件：packages/server/src/runtime-config.ts
原文：
```ts
    tooLarge = error instanceof Error && error.message === "File too large.";
```
改成：
```ts
    tooLarge = error instanceof Error && error.message === "File too large.";
    if (!tooLarge) throw new Error(`unreadable: ${(error as Error).message}`);
```
首跑：存活
来源：安全 M22；突变 M22

### 突变 M41 · systems-config 验收 2 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
if (typeof connector === "string") entries.push({ connector, rbac });
```
改成：
```ts
if (typeof connector === "string") entries.push({ connector, rbac: entry.rbac as RbacConfig });
```
首跑：红（验收 2）
来源：突变 M2

### 突变 M42 · systems-config 验收 3 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
systems.push({ connector, rbac: entry.rbac });
```
改成：
```ts
systems.unshift({ connector, rbac: entry.rbac });
```
首跑：红（验收 3）
来源：突变 M3

### 突变 M43 · systems-config 验收 4 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
  entries.forEach((entry, index) => {
    const path: Path = ["systems", index];
```
改成：
```ts
  entries.forEach((entry, index) => {
    const path: Path = [index];
```
首跑：存活
来源：突变 M4

### 突变 M44 · systems-config 验收 5 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    seen.add(entry.connector);
    const type = types.find((candidate) => candidate.name === entry.connector);
    if (!type) return void problems.push(problem([...path, "connector"], "unknown_connector"));
```
改成：
```ts
    const type = types.find((candidate) => candidate.name === entry.connector);
    if (!type) return void problems.push(problem([...path, "connector"], "unknown_connector"));
    seen.add(entry.connector);
```
首跑：红（验收 10）
来源：突变 M5

### 突变 M45 · systems-config 验收 6 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
      const path: Path = ["systems", index];
      if (!plainObject(entry)) return void problems.push(problem(path, "invalid_shape"));
```
改成：
```ts
      const path: Path = [index];
      if (!plainObject(entry)) return void problems.push(problem(path, "invalid_shape"));
```
首跑：存活
来源：突变 M6

### 突变 M46 · systems-config 验收 7 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
            "rbac",
            ...issue.path.map((part) => (typeof part === "symbol" ? "?" : part)),
```
改成：
```ts
            "rbac",
```
首跑：红（验收 6、7）
来源：突变 M7

### 突变 M47 · systems-config 验收 9 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    value.forEach((item, index) => reservedKeys(item, [...path, index], found));
```
改成：
```ts
    return;
```
首跑：红（验收 9）
来源：突变 M9

### 突变 M48 · systems-config 验收 10 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
    for (const key of Object.keys(value))
      if (!known.includes(key)) problems.push(problem(path, "unknown_key", key));
```
改成：
```ts
    const key = Object.keys(value).find((name) => !known.includes(name));
    if (key !== undefined) problems.push(problem(path, "unknown_key", key));
```
首跑：存活
来源：突变 M10

### 突变 M49 · systems-config 验收 10 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
for (const issue of error.issues) {
```
改成：
```ts
for (const issue of error.issues.slice(0, 1)) {
```
首跑：存活
来源：突变 M11

### 突变 M50 · systems-config 验收 11 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
problems.push(problem(path, "duplicate_connector"));
```
改成：
```ts
problems.push(problem(path, "duplicate_connector", entry.connector));
```
首跑：存活
来源：突变 M12

### 突变 M51 · systems-config 验收 12 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
  if (options.demoEnabled && fromFile.some((binding) => binding.connector.system === "demo"))
    fail(["demo_conflict"]);
```
改成：
```ts
```
首跑：红（验收 12、15）
来源：突变 M13

### 突变 M52 · systems-config 验收 12 · 门禁 test
文件：packages/server/src/cli/serve.ts
原文：
```ts
    demoEnabled: runtime.demoEnabled,
```
改成：
```ts
    demoEnabled: runtime.demoEnabled && systemsConfig === undefined,
```
首跑：存活
来源：突变 M14

### 突变 M53 · systems-config 验收 13 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw.byteLength
```
改成：
```ts
typeof raw === "string" ? raw.length : raw.byteLength
```
首跑：存活
来源：突变 M15

### 突变 M54 · systems-config 验收 13 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
```
改成：
```ts
new TextDecoder("utf-8", { ignoreBOM: true })
```
首跑：存活
来源：突变 M16

### 突变 M55 · systems-config 验收 13 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
if (bytes > MAX_SYSTEMS_CONFIG_BYTES) fail(["too_large"]);
```
改成：
```ts
if (bytes >= MAX_SYSTEMS_CONFIG_BYTES) fail(["too_large"]);
```
首跑：红（验收 13）
来源：突变 M17

### 突变 M56 · systems-config 验收 16 · 门禁 test
文件：packages/server/src/cli/systems-check.ts
原文：
```ts
const values = args[0] === "--" ? args.slice(1) : args;
```
改成：
```ts
const values = args;
```
首跑：红（验收 16）
来源：突变 M21

### 突变 M57 · systems-config 验收 17 · 门禁 test
文件：packages/server/src/config.ts
原文：
```ts
    if (!fstatSync(fd).isFile()) throw new Error("Not a regular file.");
```
改成：
```ts
```
首跑：红（验收 17）
来源：突变 M23

### 突变 M58 · systems-config 验收 1 · 门禁 test
文件：packages/server/src/systems.ts
原文：
```ts
options.systemsConfig === undefined ? [] : loadSystemsConfig(options.systemsConfig);
```
改成：
```ts
!options.systemsConfig ? [] : loadSystemsConfig(options.systemsConfig);
```
首跑：红（规矩「给了空内容算给了」）
来源：突变 M24

## 评审 · 2026-12-04 · 审过 ce66bb0
结论：通过    评审：第 2 轮复审，增量：只看 11015ef..ce66bb0。新派的子 agent（Opus），没看过作者的对话；读了评审包、上一轮记录和它的突变块、作者的处置清单，以及 11015ef..ce66bb0 里 packages、tests 和 spec.md 的差异（中间的 58ee05d、290d9ac 只改 factory-demo-data，f59cddf 只有上一轮记录）。生产代码只改了 `packages/server/src/systems.ts` 两处：`fail` 的前缀、`MAX_SYSTEMS_CONFIG_BYTES` 去掉 `export`；处置清单对这两处写了改了什么、新风险、边界怎么验，其余各条只加断言，新风险由清单开头一句统一交代。spec 的改动（验收 6、10、11、13、14、16，规矩 2、4，修订记录一行）逐条对过接口第 4、5 节，都是给已写明的行为补情形，没放宽、没新增机制，ready 期可直接改。测试差异只加用例，验收 17 两处 `toThrow` 子串改成 `toBe`，是加严，没有削弱。`pnpm run typecheck` 通过；未开自动合并：还没有 PR
突变：在 ce66bb0 的临时 worktree 里跑 `tests/server/systems-config.test.ts`（没打突变时 28 条全绿），没变红的再跑全量 unit。共跑 29 个：上一轮登记为首跑存活的 17 块（M7、M12、M13、M15、M16、M19、M23、M35、M40、M43、M45、M48、M49、M50、M52、M53、M54）按块原样重打，复跑全红，旧块不改；处置清单列了其中 16 个编号（写的是 15 个），漏了 M50，它和 M16 同一处同一改法，复跑也红。上一轮没登记的 3 个建议级存活照描述重建，全红。对增量新出 9 个，8 红，1 个存活（入口参数多切一位，见最后一条发现），全量 unit 也没多出红，定建议，不登记块：CI 的 `--mutants` 遇到存活就拦，不该由建议来拦。58 块的原文在 ce66bb0 上都正好出现一次，没有过期的。全量 unit 在这个 worktree 里没打突变时就有 4 条红（`cli.test.ts` 已知的 `~/.npmrc` 那条；`core-exports`、`http-tools`、`http-tools-core` 三条因为 node_modules 软链到主工作区，把 systems.ts 和测试换回 11015ef 也一样红），突变判定以这 4 条为基线
发现：
- [major] 「报错不带值」只按验收 11 的六处测了：重复的连接器名、`approval` 里（字符串条目和 `{ tool, when }` 条目）的未知工具名带进报错，测试仍全绿 · 证据：上一轮存活突变 M15、M16（M50 和 M16 是同一处） · 已修 ce66bb0，已复审：验收 11 补了三个标记串用例，M15 复跑红在「审批里的工具名」「带条件的审批里的工具名」，M16、M50 红在「重复的连接器名」；另打「未知连接器带上名字」也红；规矩 2、验收 11 由六处改九处，只收紧
- [major] 同一处有多个错时只报第一个（同一对象的几个多余键、一条 `rbac` 里 zod 的几个问题），测试测不出 · 证据：上一轮存活突变 M12、M13、M48、M49 · 已修 ce66bb0，已复审：验收 10 加了条目多两个键、行规则多两个键、另一个角色 `tools` 类型不对的那份文件，四块复跑都红在验收 10
- [major] 报错前缀 `systems configuration rejected: ` 自带 `systems`，「`message` 里有 `systems`」的断言恒真 · 证据：上一轮存活突变 M43、M45 · 已修 ce66bb0，已复审：`fail` 的前缀改成 `configuration rejected: `，M43 复跑红在验收 4、5、8、16，M45 红在验收 6、7；新前缀里没有测试查的任何位置词、原因词或数字；全仓库除 log.md 外没有地方匹配旧前缀，检查命令原样打印 `message`，接口第 4 节不规定格式，不算退化
- [major] 命令行入口 `systems-check` 没有测试，去掉 `process.exitCode` 的赋值后有错也退出 0 · 证据：上一轮存活突变 M23 · 已修 ce66bb0，已复审：验收 16 加了用 node 起入口的子进程用例，M23 复跑红；另打「入口把输出写到错误输出」「失败时退出码写成 2」也红；入口代码这次没改
- [major] 验收 17 要求 `message` 等于 `unreadable` / `too_large`，测试只判子串 · 证据：上一轮存活突变 M40 · 已修 ce66bb0，已复审：两处改成 `toBe`，M40 复跑红在验收 17
- [major] 接口第 4 节第 2 步「不是合法的 UTF-8 → `invalid_json`」没有测试 · 证据：上一轮存活突变 M19、M54 · 已修 ce66bb0，已复审：验收 13 加了按 Latin-1 编码的字节输入，M19、M54 复跑红在验收 13；另打「解码换成 `Buffer#toString`」也红
- [major] 条目缺 `connector` 或 `connector` 不是字符串时该报 `invalid_shape`，没有测试 · 证据：上一轮存活突变 M7 · 已修 ce66bb0，已复审：验收 6 加了缺键、数字、空串三种，M7 复跑红在验收 6；另打「位置里少了 `connector`」「只查缺键」也红
- [major] D：`systems.ts` 多导出了 `MAX_SYSTEMS_CONFIG_BYTES`，哪条验收都没要求 · 证据：那处代码和 grep 结果 · 已修 ce66bb0，已复审：去掉 `export`，grep 只剩 systems.ts 自己用，`pnpm run typecheck` 通过
- [建议] 字符串输入按 UTF-16 长度算上限，测试抓不到 · 证据：上一轮存活突变 M35、M53 · 已修 ce66bb0，已复审：验收 13 加 60 万个 `é` 的字符串，M35、M53 复跑红在验收 13；另打「按 latin1 算字节数」也红
- [建议] 服务一侧的 `demo_conflict` 没有测试 · 证据：上一轮存活突变 M52 · 已修 ce66bb0，已复审：验收 14 加了 `SERVER_DEMO_ENABLED=true` 加最小文件的情形，M52 复跑红在验收 14；另打「服务的演示开关写死 false」也红
- [建议] `unknown_tool` 改成按所有种类的工具名查也全绿 · 证据：上一轮没登记的存活突变 · 已修 ce66bb0，已复审：照描述重建（工具名取所有种类 `create().tools()` 的并集），红在验收 10「工具名只按这一条自己的连接器查」
- [建议] `connector` 为空串时报成 `unknown_connector` 也全绿 · 证据：上一轮没登记的存活突变 · 已修 ce66bb0，已复审：重建（去掉 `connector === ""`），红在验收 6
- [建议] 连接器名大小写不敏感也全绿 · 证据：上一轮没登记的存活突变 · 已修 ce66bb0，已复审：重建（两边都 `toLowerCase`），红在规矩「连接器只能来自种类清单」
- [建议] 验收 16 新加的入口用例只用带 `--` 的参数起进程：把 `packages/server/src/cli/systems-check.ts` 入口里的 `runSystemsCheck(process.argv.slice(2), {` 改成 `slice(3)`，00「14. 命令行」写的用法 `pnpm systems-check <文件>`（不带 `--`）对合法文件只打印 usage、退出 1，测试仍全绿。复审新看到的：入口代码这次没改，11015ef 上入口没有任何测试，不是这次修复造成的退化；后果是拒收合法文件，不带值、不放宽权限，不到 blocker；验收 16 只要求带 `--` 的写法 · 证据：存活突变，本文件 28 条全过，全量 unit 的红和没打突变时一样；打上后在 packages/server 里跑 `pnpm systems-check <最小文件>` 输出 `usage: systems-check <file>`、退出 1，没打时输出 `ok`、退出 0；`pnpm systems-check -- <最小文件>` 两边都输出 `ok` · 不修：只算建议，进「以后再说」（入口用例补一种不带 `--` 的参数就能杀掉）

## 评审 · 2026-12-04 · 审过 2ace40d
结论：通过    评审：第 3 轮复审，也是最后一轮；增量：只看 ce66bb0..2ace40d，范围是确认 ce66bb0 之后叠上的 factory-demo-data 提交和合进来的 main 提交不影响前两轮的结论。新派的子 agent（Opus），没看过作者的对话；读了 review.md、docs/spec-driven-dev.md 细则 8、评审包 `.sdd/local/review-pack-factory-demo-data+systems-config-2ace40d.md`（基线 e28ed6a；tamper、门禁文件、被删改的规矩三项都是「没有」）、spec 和本文件第 1、2 轮记录，逐个看了 ce66bb0..2ace40d 的 19 个提交（第一父链 12 个），两个合并提交 383d9c4、2ace40d 另看了 `git show --cc`，只有 docs/README.md、AGENTS.md、总参考三处两边各取一段，没改到这份的内容。`packages/`、`tests/server/`、`tests/core/`、`.env.example`、`docs/architecture/overview.md`、`vitest.config.ts`、`.github/`、`lefthook.yml`、`.sdd/`、`.claude/` 都没有提交动过（`git diff ce66bb0..HEAD --stat` 对这些路径为空）。这份自己的文件：spec.md 只改页头两行（Status 改 implemented，加一行 Approved，原话「systems-config 改 implemented」）；plan.md（728595e、fe0183b）只改「当前 / 需要你」、交接和第 9–11 步的勾；总参考只改阶段表的状态列，另有「以后再说」里一行措辞（b7726a9，从 main 来，和这份无关）；docs/README.md 是重新生成的入口页；都在「审过之后只许再改」的清单里，没有夹带。其余改动：`package.json` 只给 `format`、`format:check` 加了 `scripts/factory-demo-data`、加了 `demo-data:factory` 脚本，`systems-check` 脚本在 `packages/server/package.json`，没动；AGENTS.md 只改「开发」一节（加演示数据一条，改写必需检查和 CI 额度两句），「硬规矩」没动；`tests/repo/factory-demo-data.test.ts` 只写 mkdtemp 临时目录、子进程拿的是环境变量的拷贝，`scripts/factory-demo-data/generate.ts` 只引 node 内置模块，都不碰 `packages/`；两份 README、SECURITY.md、三张 SVG 都没提 `SYSTEMS_CONFIG_FILE` 或 `systems-check`。在 2ace40d 上：`tests/server/systems-config.test.ts` 28 条全过，和 `tests/repo/factory-demo-data.test.ts` 一起跑 43 条全过，全量 unit 882 条只有 `cli.test.ts` 已知的 `~/.npmrc` 那条红；`pnpm format:check`、`pnpm lint`、`pnpm typecheck` 都退出 0。`pnpm test:pg` 本地没跑，靠 CI 的 `pg`；走查第一个场景没走，owner 已知。这一轮没有新发现；未开自动合并：按要求不推送，还没有 PR
突变：在主工作区里逐个打（沙箱里建不了 worktree，每个打完立刻 `git checkout --` 还原），打之前 systems-config 测试 28 条全绿。从登记的块里重打 6 个：M7、M16、M19、M23、M40、M52，都是第 1 轮首跑存活、第 2 轮复跑变红的，覆盖 `systems.ts`、`cli/systems-check.ts`、`runtime-config.ts`、`cli/serve.ts`；原文在 2ace40d 上都正好出现一次，按块原样打。6 个全红，存活 0：M7 红在验收 6，M16 红在验收 11「重复的连接器名」，M19 红在验收 13，M23 红在验收 16，M40 红在验收 17，M52 红在验收 14。复审不出新突变。跑完工作区干净
发现：
- [major] 「报错不带值」只按验收 11 的六处测了：重复的连接器名、`approval` 里的未知工具名带进报错，测试仍全绿 · 证据：第 1 轮存活突变 M15、M16、M50 · 已修 ce66bb0，第 2 轮已复审；第 3 轮在 2ace40d 上重打 M16 仍红
- [major] 同一处有多个错时只报第一个，测试测不出 · 证据：第 1 轮存活突变 M12、M13、M48、M49 · 已修 ce66bb0，第 2 轮已复审；相关代码和测试 ce66bb0 之后没改
- [major] 报错前缀自带 `systems`，「`message` 里有 `systems`」的断言恒真 · 证据：第 1 轮存活突变 M43、M45 · 已修 ce66bb0，第 2 轮已复审；相关代码和测试 ce66bb0 之后没改
- [major] 命令行入口 `systems-check` 没有测试，去掉 `process.exitCode` 的赋值后有错也退出 0 · 证据：第 1 轮存活突变 M23 · 已修 ce66bb0，第 2 轮已复审；第 3 轮重打 M23 仍红
- [major] 验收 17 要求 `message` 等于 `unreadable` / `too_large`，测试只判子串 · 证据：第 1 轮存活突变 M40 · 已修 ce66bb0，第 2 轮已复审；第 3 轮重打 M40 仍红
- [major] 「不是合法的 UTF-8 → `invalid_json`」没有测试 · 证据：第 1 轮存活突变 M19、M54 · 已修 ce66bb0，第 2 轮已复审；第 3 轮重打 M19 仍红
- [major] 条目缺 `connector` 或 `connector` 不是字符串时该报 `invalid_shape`，没有测试 · 证据：第 1 轮存活突变 M7 · 已修 ce66bb0，第 2 轮已复审；第 3 轮重打 M7 仍红
- [major] D：`systems.ts` 多导出了 `MAX_SYSTEMS_CONFIG_BYTES`，哪条验收都没要求 · 证据：那处代码和 grep 结果 · 已修 ce66bb0，第 2 轮已复审；2ace40d 上 grep 仍只有 systems.ts 自己用，没有 `export`
- [建议] 字符串输入按 UTF-16 长度算上限，测试抓不到 · 证据：第 1 轮存活突变 M35、M53 · 已修 ce66bb0，第 2 轮已复审
- [建议] 服务一侧的 `demo_conflict` 没有测试 · 证据：第 1 轮存活突变 M52 · 已修 ce66bb0，第 2 轮已复审；第 3 轮重打 M52 仍红
- [建议] `unknown_tool` 改成按所有种类的工具名查也全绿 · 证据：第 1 轮没登记的存活突变 · 已修 ce66bb0，第 2 轮已复审
- [建议] `connector` 为空串时报成 `unknown_connector` 也全绿 · 证据：第 1 轮没登记的存活突变 · 已修 ce66bb0，第 2 轮已复审
- [建议] 连接器名大小写不敏感也全绿 · 证据：第 1 轮没登记的存活突变 · 已修 ce66bb0，第 2 轮已复审
- [建议] 验收 16 的入口用例只用带 `--` 的参数起进程：入口改成 `slice(3)` 后，不带 `--` 的 `pnpm systems-check <文件>` 对合法文件只打印 usage、退出 1，测试仍全绿 · 证据：第 2 轮复审新出的存活突变（没登记） · 不修：只算建议，进「以后再说」（第 2 轮的处置，照录沿用；入口代码和测试 ce66bb0 之后没改；到 2ace40d 总参考「以后再说」里还没有这一行，只写在 plan 的交接里，由作者补上）
