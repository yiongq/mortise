# Mortise 总参考

一句话：企业 Agent 治理底座，管住 AI 在企业系统里能做什么；行业技能包插在它上面。

## 目标和不做
给谁用：需要管控 AI 技能的企业，以及希望在本机评估或接入 Mortise 的开发者。
典型场景：
- 晨报：工厂主管让 AI 汇总产线数据，只读，按调用者本人的权限过滤。
- 故障诊断并起草保养工单：AI 查数据给出诊断、起草工单，经审批后才写入系统。
怎样算成功：先让开源使用者从源码在本机跑通，能看到写入等审批、批准后执行、重试不重复写、读取时隐藏敏感字段和离线校验审计。首轮使用合成数据和脚本审批。托管试用和手机外网验收暂缓，保留原部署验收要求（docs/decisions.md R2）。
不做什么：见下面「搬迁范围」和「没有沿用的旧规矩」两段。

定位：Mortise 是企业 Agent 治理底座，管住 AI 在企业系统里能做什么。底座是核心：按调用者本人权限判定、写操作先审批、同样的请求不重复执行、每一步进签名审计链。给公司用，按产品做，不是演示。

技能包：插在底座上，以 Anthropic 开源的技能包为基础，按国内法规准则和业务系统做适配，不是简单翻译成中文。owner 点名的两个来源：`anthropics/knowledge-work-plugins`（2026-12-04 核实：公开，Apache-2.0）和 Claude for Manufacturing（2026-12-04 核实：开源，Apache-2.0，在 `anthropics/claude-plugins-official` 仓库的 `plugins/claude-for-manufacturing/` 目录下，2026-11-12 加入，带独立的 LICENSE 文件；不是一个单独的仓库，所以按仓库名查不到。README 写明它是参考实现、不维护、不收贡献）。其它可改编的官方仓库：`anthropics/financial-services`、`claude-for-legal`、`claude-for-financial-advisors`（Apache-2.0）。抄进来时保留原文件头并列进 `NOTICE`（AGENTS.md 硬规矩）。

技能包的范围：不是只做其中一两个技能，是把整套 Claude for Manufacturing（17 个技能目录和它们共用的文档）分批改编、在底座上打通。分几批、每批哪些，写阶段表时定。出处：owner 2026-12-04 对话「我不止要实现晨报和故障诊断这两个功能 是分批把整套打通」。

技能包的先后：制造业先做；之后小企业、客服、运营、人力这些大部分公司都用得上的包也要做。后面几个包的先后还没定，看各自对应的国内系统个人开发者能不能拿到接口再排。出处：owner 2026-12-04 对话「小企业 ，客户 运营人力这些 感觉大部分公司都需要，是否制造业先做 后面这些也都实现」（owner 用的是问句，agent 的回答是可以，按这个方向记）。

第一个连接器：飞书（owner 2026-12-04 对话「那就先接飞书」）。2026-12-04 在飞书开放平台官方文档上核到的：个人可以自己创建企业并建自建应用，自建应用不用飞书审核；未认证企业也能调接口；多维表格「新增记录」支持自建应用，可以用应用身份或登录用户的身份调。要留意的限制：基础免费版一个企业下所有自建应用合计的调用量上限，文档写的是 2024-11-13 起 10,000 次/月，2026 年 6 月限时 100 万次，超了返回 429；现在这个月是多少文档没写，开工前要再核。托管的试用实例只用于演示和开发测试，这个额度先够用，真不够再想办法（owner 2026-12-04 对话定的）。

接入：同时提供 MCP 和 OpenAPI 两种接口，AI 客户端和 Dify 这类编排平台都能接，不绑定某一家。Codex、WorkBuddy 已实测；Dify 在本仓库还没测，原仓库的 Dify 适配没搬过来。

搬迁范围：从原仓库 biz-agent-kit 搬过来的只有底座。下面四块没搬；它们不是「永远不做」，这个方向确实需要其中哪一块时，可以再搬或重写，到时写 spec：
- 工厂交期（Odoo）那条纵切
- 报关归类
- 问数、带引用的知识问答、后台操作这三个场景
- 平台适配代码（Dify 等）；平台经上面两种接口接入

没有沿用的旧规矩：原仓库「永远不做」里的「自研智能体平台、编排器、对话界面（只做最小审批工作台）」在这里不成立。以后可能接一个能用 LangGraph 的功能；接 Dify 这类平台时可能要自己做对话界面。这两件现在都没排期，要做时各写 spec。

原仓库「永远不做」里的「用真实个人信息」在这里不成立，范围收窄：Mortise 自己的库和审计链只存不可读的用户编号（如飞书用户 ID），不存姓名、邮箱；页面要显示名字时从令牌现读；登录服务 Casdoor 的账号只存名字，不存邮箱、手机号（Casdoor 还会存头像链接、飞书编号和一个飞书应用令牌，配置关不掉，见 feishu-login 决策卡 D6）。出处：owner 2026-12-12 主会话对话，对提议「同意登录服务只存员工名字、其余只存编号，『用真实个人信息』不再是永远不做」答「照这样定，开会话」。

原仓库「永远不做」的其余六条（SaaS 化、把审批幂等审计交给平台、搬平台源码、让模型算钱和日期、部分平台只写接入说明、编造用量）owner 还没说在这里成不成立，先不写。

出处：owner 2026-12-04 对话。定位、技能包、接入三段是 owner 给的原文（核实情况是 agent 加的）；搬迁范围和旧规矩两段的原话是「后面可能会接个能用langGraph的功能还有 如果接入dify啥的 需要自定义对话界面 ，只要底座」「这四个是不做了的」，以及随后的澄清「我说迁移过来的内容 只有底座，或者你绝得以这个方向需要的内容」。 典型场景和原托管试用目标是 owner 2026-12-05 在对话里从选项中选的（「晨报」「故障诊断并起草工单」「外人能走通试用」），措辞是 agent 写的。

## 阶段表

这张表每个阶段一行，说明它的 spec 放在哪、做什么、做到了哪、关键决策记在哪里。各阶段的 spec 放在 `docs/architecture/NN-<目标>/`，NN 是两位编号，和表里一致；开工时从小到大挑编号。「状态」列抄各份 spec 页头的 Status，spec 改状态时一起改。

| 阶段 | 目录 | 一句话 | 状态 | 关键决策 |
|---|---|---|---|---|
| 0 | `00-baseline` | 记下现状和已被别处依赖的格式，不提新设计 | implemented | 无 |
| 1 | `docs/features/systems-config`、`docs/features/factory-demo-data`、`docs/features/connector-settings`、`docs/features/feishu-connector`、`docs/features/write-entry`；后加的三份见下面「当前阶段的 spec」 | 提议（owner 2026-12-04，整体还没定）：面向技能的统一写入入口，加工厂的两个技能：晨报（只读）、故障诊断并起草保养工单（经审批）。已开两份（owner 2026-12-04「开 A 和 E」）：按配置文件接系统；演示数据，行业定为半导体封测（owner 2026-12-04「半导体封测」）。这两份放在 features 下、不用两位编号，是为了避开旧用例名占着的编号 | systems-config：implemented；factory-demo-data：implemented；connector-settings：implemented；feishu-connector：implemented；write-entry：implemented；fix-replay-delivery-status：implemented；feishu-approval：implemented；factory-demo-feishu-load：implemented；maintenance-workorder：implemented；drop-biz-prefix：implemented；approval-decision-channel：implemented；write-row-check：implemented；interactive-demo：implemented；page-polish：implemented | 各自的 decisions.md |

### 当前阶段的 spec
阶段 1 现在包含的 spec。这张表只是计划：开工规则不看它，仍然只认 `Status: ready`。状态不在这里写，`--status` 从各份 spec 的页头读。后三行是 owner 2026-12-06 加进阶段 1 的（对话：「这三个包含在阶段一中」），三份 spec 都已写：morning-brief 是技能「晨报」（只读），maintenance-workorder 是技能「故障诊断并起草保养工单」（经审批），feishu-approval 是把审批通知发到飞书。阶段 1 还有没有别的，没定，定了再加行。

| spec | 依赖 |
|---|---|
| `features/systems-config` | 无 |
| `features/factory-demo-data` | 无 |
| `features/connector-settings` | systems-config |
| `features/feishu-connector` | connector-settings |
| `features/write-entry` | 无 |
| `features/morning-brief` | feishu-connector、factory-demo-data；验收 15 到 18 的真跑另要 factory-demo-feishu-load |
| `features/maintenance-workorder` | feishu-connector、write-entry；技能包的格式跟 morning-brief 定的走；验收 11 到 16 的真跑另要 factory-demo-feishu-load |
| `features/feishu-approval` | feishu-connector |
| `features/fix-replay-delivery-status` | 无 |
| `features/factory-demo-feishu-load` | feishu-connector、factory-demo-data；实现要用 morning-brief 的配置样例 |
| `features/approval-decision-channel` | feishu-approval（已合进 main，c5f23aa9） |
| `features/skill-output-alignment` | morning-brief、maintenance-workorder（两份的实现都合进 main 之后） |
| `features/write-row-check` | feishu-connector |
| `features/drop-biz-prefix` | 无；部署上线要等它合进 `main` |
| `features/deploy-tunnel` | drop-biz-prefix（已 ready、spec 已合进 `main`）实现合进 `main` 之后才实现；登录域名的放行规则和外网验收要等 feishu-login（deploy-tunnel 决策卡 D1、D5，owner 2026-12-12 定） |
| `features/feishu-login` | deploy-tunnel 的上线 compose 和 setup（所以也在 drop-biz-prefix 之后） |
| `features/mcp-consent` | feishu-login；真跑要 deploy-tunnel；drop-biz-prefix 之后 |
| `features/interactive-demo` | approval-decision-channel（已合入），本机演示环境 |
| `features/page-polish` | interactive-demo 的实现合进 `main` 之后才实现（page-polish 决策卡 D3，owner 2026-12-24 定） |

## 以后再说
这一节记说好以后回来做的事，每条一行，格式是：什么事 · 谁做 · 什么时候做或挡着什么 · 出处。挡着上线的事，第三栏写「挡上线」，`--status` 会单独列出来。

这一节不是工作队列：开工规则不从这里挑活。要做哪一条，先为它写 spec；写了 spec，就把这一行换成指向那份 spec 的链接。

- `Dockerfile` 里 COPY 的 `adapters/` 仓库里没有（`LICENSE`、`NOTICE` 2026-12-04 已补），镜像应该构建不出来（没实际构建过） · agent · 要跑演示 compose 之前 · 00-baseline log.md「盘点时发现、这份不处理的问题」；owner 2026-12-04「先记进以后再说」
- 对外的名字换成 `mortise` 一族：见 [drop-biz-prefix](../features/drop-biz-prefix/spec.md)（上线前做，旧库删了重建）
- 连接器没给前像时写操作的行检查：已写成 spec，见 [write-row-check](../features/write-row-check/spec.md)（写结果是列表也整笔拒绝；飞书新建在审批前就比行规则）
- 有前像的更新工具核过前像后不再查改后的结果，能把调用者本人的行改到行规则之外 · agent · 做第一个更新工具时，写它的 spec 时一并处理 · write-row-check spec「代价和已知限制」、log.md「挑刺评审 · 2026-12-11 · 审过 205a38e2」的既有问题
- 调用者能故意让飞书新建的前像返回 undefined（越权的 `asset_id` 配一个格式对、内容不对的日期），注定失败的单仍会送到审批人那里，写不进飞书 · owner 定，agent 做 · 审批人被这类单打扰成问题时 · write-row-check log.md「评审 · 2026-12-11 · 审过 665f4869」安全视角的建议
- 权限配置里角色名正好叫 `__proto__`（从 JSON 读进来）时，这个角色被校验库悄悄跳过，它下面的内容不校验；后果是这个角色不存在、请求按未知角色拒绝，只少给不多给。要不要改成加载时报错 · agent · 下一次改 `packages/core/src/rbac.ts` 的校验时 · fix-rbac-rows log.md「评审 · 2026-12-04 · 审过 21de5b3」的既有问题
- 角色上把 `rows` 这个键本身拼错、而错键是代码里刻意构造的不可枚举键或 Symbol 键时，权限配置能加载，这个角色的行过滤变成空；从配置文件读出来的对象不会是这种。要不要在加载时把这类键也查出来 · owner 定，agent 做 · 接第一个不是本仓库写的配置来源之前 · fix-rbac-rows log.md「评审 · 2026-12-04 · 审过 21de5b3」的既有问题
- 公开入口的守卫测试只比导出的「名字 + 声明处数」，把纯数据接口（如 `Principal`）换成 `declare class` 查不出；修法是在 `tests/repo/baseline-guards.test.ts` → `exportsOf` 里把符号种类也一起比，或换成 API Extractor 的接口报告 · agent · 下一次改 `packages/core/src/index.ts` 或 `types.ts` 的导出之前 · 00-baseline log.md「评审 · 2026-12-04 · 审过 b40ce3f」；owner 2026-12-04「升级完后 00 按新规则收口」
- `.dependency-cruiser.cjs` 里有几条规则指向本仓库没有的目录（`adapters/`、`clients/`、`packages/domain-*`、`packages/eval`），现在空转，要不要删 · agent · 下一次改依赖方向规则或加新包时 · 00-baseline log.md「盘点时发现、这份不处理的问题」；owner 2026-12-04「00 改 implemented」
- 核心公开函数用到的 `VerifyOptions`、`InFlightLimits` 没从 `packages/core/src/index.ts` 导出，调用方拿不到这两个类型的名字 · agent · 第一个要在 core 之外写这两个类型的 spec · 00-baseline log.md「盘点时发现、这份不处理的问题」；owner 2026-12-04「00 改 implemented」
- MCP 上分不出幂等冲突：已写成 spec，见 [write-entry](../features/write-entry/spec.md)「接口」第 2 节
- 同一个防重值再调，看不到后台投递的最新状态（write-entry「给你看的一页」的「不做」里说能看到，和代码不符）：已修，见 [fix-replay-delivery-status](../features/fix-replay-delivery-status/spec.md)
- `tests/core/replay-delivery-status.pg.test.ts` 的用例「规矩 4」断言重放只发一句碰 `mortise.outbox` 的 SQL、参数里带 outboxId；以后把那句查询改成逐条查或 JOIN，它会误报成红，到时候改用例（fix-replay-delivery-status 复审建议）
- 给工具加 MCP 的只读、幂等标注（`annotations` 里的 `readOnlyHint`、`idempotentHint`），让客户端不用读说明也知道哪些工具能放心重试 · agent · 第一个依赖这类标注的客户端或技能包接入之前 · write-entry decisions.md
- 从原仓库搬过来时暂时拿掉、还没补回的几项（分层守卫测试；CI 里的登录测试、浏览器测试、突变分片三个 job；Python 检查；`mortise_importer` 角色；登录部分的独立评审）各自写成哪份 spec · owner 定，agent 做 · 按用到的时候；提交钩子和 CI 的主体已由 restore-hooks-ci 补回，登录和浏览器两个 job 等登录部分补评审时一起加（restore-hooks-ci 决策卡 D1） · 00-baseline spec.md「开放问题」；owner 2026-12-04「00 改 implemented」
- CI 的 `spec-check` job 没有数据库，`--mutants` 在里面重放不了门禁是 `test:pg` 的突变：第一份登记这种突变的 heavy spec 会让这个 job 报环境错、PR 合不了（不会放过，只会拦住） · agent 做 · 写那份 spec 时，给 `spec-check` job 加服务容器或把突变拆成单独的 job · restore-hooks-ci 的评审（审过 a6e71e2）
- 搬来的测试里有 545 条用例名带原仓库的 spec 编号（01、02、03、04、12 的「验收 N」），新 spec 用到这几个编号会被检查当成点名：新 spec 避开这几个编号，或先改用例名 · owner 定，agent 做 · 写第一份新 spec 之前 · 00-baseline spec.md「开放问题」；owner 2026-12-04「00 改 implemented」
- 00「14. 命令行」写的是 `worker run | health`，但 `packages/server/src/cli/worker.ts` 的 `parseWorkerArgs` 收到 `["run"]` 会抛错，不带参数才是 run：文档和代码哪边改 · owner 定，agent 做 · 下一次改后台进程的命令行或它的文档时 · systems-config log.md「挑刺评审 · 2026-12-04 · 审过 22fa7cf」的既有问题
- `packages/server/src/cli/systems-check.ts` 入口的子进程测试只走了带 `--` 的写法（`pnpm systems-check -- <文件>`），直接传文件名的写法没有测试 · agent · 下一次改这个命令或它的参数解析时 · systems-config log.md 评审第 2、3 轮的建议
- HTTP 的 `Idempotency-Key` 请求头在 `+` 这个字符边界上没有自己的测试（MCP 那条路由 write-entry 验收 4 守着，两条路共用 `packages/server/src/http.ts` 的 `IDEMPOTENCY_KEY`）；`mortise_approval_status` 的 `approval_id` 长度按 UTF-16 码元数，和对外声明的 `maxLength` 按码点数不一致，编号都是 ASCII 所以没有后果 · agent · 下一次改 `packages/server/src/http.ts` 的防重值校验时 · write-entry log.md「评审 · 2026-12-05 · 审过 9f1f2f2」的既有问题和建议
- `mortise_approval_status` 不看连接上配的工具清单（`resource.oauth.tools`、集成的 `tools`），所有验明身份的调用者都能调，看到的只是本人发起或能审批的单；要不要让运维能按连接关掉它 · owner 定，agent 做 · 第一个只想开放读工具的 OAuth 接入之前 · write-entry log.md「评审 · 2026-12-05 · 审过 9f1f2f2」安全视角的建议；decisions.md「agent 自定」
- 飞书审批的多级、会签、转交和飞书账号自动绑定（现在一张单一个人批、名单手写在配置里） · owner 定，agent 做 · 有真实用户要多级审批或名单人多到手写不过来时 · feishu-approval spec.md「给你看的一页」的「不做」
- 飞书审批回调要不要只收飞书出口 IP：先拿 P3 里那 4 个来源 IP 和飞书公布的出口清单比对，都在清单里再写 spec · agent · 回调地址上线到固定域名之前 · feishu-approval spec.md「开放问题」第 3 条
- 飞书审批验收 19（电脑端点「查看详情」在侧边栏打开审批页并批）的真实走查：上次走查因本机没配登录（演示用的 Casdoor）跳过，配好本机登录再走一遍，顺带跑 spec「开放问题」第 1 条的 P5（卡片「查看详情」在电脑端走系统浏览器） · agent 做，owner 看 · 下一次在本机配好审批页登录时 · feishu-approval log.md「走查 · 2026-12-06」第 g 条、spec.md「开放问题」第 1 条
- 演示数据装进飞书：已写成 spec，见 [factory-demo-feishu-load](../features/factory-demo-feishu-load/spec.md)
- maintenance-workorder「接口」第 2 节写样例里 `appToken`、`tableId` 填演示表格的真实编号，和 factory-demo-feishu-load 定的「真实编号不进仓库、只在本机配置」（那份 decisions.md D3）不一致；那份已 ready，改要 owner 点名那份 spec · owner 定，agent 做 · maintenance-workorder 实施开工时由那边记一行修订 · factory-demo-feishu-load spec.md「开放问题」第 3 条。已定：maintenance-workorder 第 2 节改成保持占位符（owner 2026-12-06「maintenance-workorder 第 2 节改占位符，同意」），见那份修订记录
- maintenance-workorder `write-protocol.md` 第 7 步（防重冲突后换新防重值）没提醒旧那张可能已经写进去，要不要和第 6、8 步一样加一句「先请用户去表里看旧那张」（收紧，spec「接口」第 5 节第 7 步跟着改） · agent · 下一次改写操作约定时 · maintenance-workorder log.md「评审 · 2026-12-06 · 审过 2ec8310」的建议
- factory-demo-data「开放问题」第 2 条（保养周期的单位）和写回哪张表、要不要加状态：已定，见 maintenance-workorder decisions.md 的两条自定（继续用天；写回维修保养工单表、不加列和状态，新单写「待处理」） · 不用再做 · — · maintenance-workorder decisions.md
- `scripts/factory-demo-data/feishu-load.ts` 里几处没有用例守着：命令行入口那十行（M99）、`exchange` 的 `clearTimeout(timer)`（M107）、翻页的两处守卫（M72、M74）、`withRetries` 里没单独测的几个重试码（M67），另有约 19 个同类存活没列；验收 5 第三段可补一句「这段时间的写请求只有那一个删除」 · agent · 下一次改这个脚本时 · factory-demo-feishu-load log.md「评审 · 2026-12-06 · 审过 ffeef9cf」的建议
- 审批页上公司账号会话提交过期单、没审批权的单，只断言了页面没断言核心照旧拒；REST 去掉后「过期单 409」那段也没改成公司会话再测一遍 · agent · 下一次改 `packages/server/src/web-routes.ts` → `createWebRoutes` 的提交入口时 · approval-decision-channel log.md「评审 · 2026-12-06 · 审过 acc604d7」
- approval-decision-channel 验收 11 后半写的是「不配任何连接器工具时」，测试实际是集成配了工具、服务账号角色没有工具权限（结论相同），要不要按原文再加一种配置 · agent · 下一次改 MCP 内置工具时 · 同上
- `packages/server/demo/smoke.mjs` 的批准步骤（`docker compose exec … approve-as-operator.mjs`）没有自动测试，只能靠真跑 `demo/verify.mjs` · agent · 下一次跑演示 compose 时 · 同上
- `tests/server/casdoor.oauth.test.ts`「12 验收 14: 真 Casdoor 上 SDK 客户端登录到同参重试只执行一次」期望 `tools/list` 只有 `demo_read`、`demo_write`，write-entry（9f1f2f27）加了 `mortise_approval_status` 后一直是红的；`test:oauth` 不在 CI 里，没人发现 · agent · 下一次跑 `pnpm test:oauth` 之前 · approval-decision-channel log.md 2026-12-06 实施记录（test:oauth）
- 调用者令牌租户会起单、却既没配公司账号登录也没配飞书审批时，写操作只能等过期；启动时要不要也报错（扩大 approval-decision-channel 第 7 节的检查，属新增机制） · owner 定 · 现在照运维手册「审批从哪儿批」部署前自己核对 · approval-decision-channel plan Open
- drop-biz-prefix 评审的三条建议：运维手册「接飞书审批」的回退段机械换了名，回退到没有 0003 的代码就是改名前的代码、读不了新库，要改写；deploy-tunnel 修订记录那行最后一栏写成提交号；守卫读 `Status:` 只认页头那一行 · agent 做 · 下次碰运维手册或守卫时 · drop-biz-prefix 评审（审过 38b02208）
- 已登记、未撤销的突变里有 14 条的原文在代码里不是正好出现一次，重放不了：feishu-approval 的 M87、M104、M105、M106，morning-brief 的 M5、M30、M64，systems-config 的 M2、M6、M17、M21、M29、M41、M58。逐条改原文或撤销 · agent · 下一次改这几份所属的代码时 · interactive-demo log.md「评审 · 2026-12-24 · 审过 fa6aae97」的既有问题
- 交互演示的两处小问题：`interactiveReviewer` 不拒绝配了 `authorizationServer` 的配置（本机生成的配置不会带它）；`tests/browser/helpers.ts` 的 `login` 有两段都在展开集成令牌登录 · agent · 下一次改这两处代码时 · 同上，两条建议
- 在真手机上看一遍待审批、审批详情和授权页，深浅色都看；待审批要等有单子的时候看，2026-12-24 上线时线上没有等审批的单 · agent 备好二维码，owner 看 · 下一次在手机上审批，或给别人试用之前 · page-polish 验收 13；owner 2026-12-29「这个后面再测吧 pc能看就好了」
- 授权页上客户端自己填的名字里有隐形字符时原样显示，要不要像审批页那样写成可见文字（要改 mcp-consent 的要求） · owner 定，agent 做 · 下一次改授权页时 · page-polish log.md「挑刺评审 · 2026-12-24 · 审过 6ce58244」
- 审批页的三处小问题：少数字符画出来是空的、值末尾的空格看不出来；希伯来文后面的数字看起来换了顺序；系统配置文件的键名带换行时 `systems-check` 会多输出一行 · agent · 下一次改 `packages/server/src/visible-text.ts` 或 `systems-check` 时 · page-polish log.md「评审 · 2026-12-24 · 审过 93005d65」
- 这台 Mac 上的 Clash 换掉虚拟地址后，cloudflared 一直连旧地址，外网断了 36 小时没人知道；要不要让它自己恢复，或者打不开时告诉 owner · owner 定，agent 做 · 给别人试用之前 · page-polish log.md「实施 · 2026-12-26 · 外网断线」
