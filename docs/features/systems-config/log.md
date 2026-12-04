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
