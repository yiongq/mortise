# feishu-approval · evidence

这里放这份 spec 依赖的飞书开放平台事实，和动手前先跑的探针。探针是动手前先做的小实验，每个都事先写好「结果是 X 就改什么」。

每条事实都附一手来源；说「不支持」的话要实际查过，查不实的标「未核实」，不当事实写进卡和 spec。下面的飞书页面是 2026-12-06 起草时直接读的（文档页地址后加 `.md` 拿到的纯文本版），链接写页面地址。

## 旧调研稿怎么用

`research/approval-practices.md`（2026-12-04）分两部分：

- 第一部分「业界做法」：当出卡的背景（在聊天里批很常见，但都要先对上账号、不能自批、由服务端判定审批人；高风险的再加一道验证）。spec 不直接依赖其中某一条，不重核。
- 第二部分「飞书」：第 8 节（飞书审批的开放能力）这份直接依赖，已逐页重读原文，结论记成下面的 E1 到 E7，和调研稿一致，另补了调研稿没有的（回调响应格式没写、回调不带时间戳和签名、发起人可以不是真实用户、单据摘要的条数和长度、审批中心自己只按天聚合提醒）。第 9 节（月调用量）重读后记成 E9。第 5 节（机器人发普通消息）、第 6 节（自己做卡片回调）这份不再用到。第 7 节（用户编号）重读后记成 E8。

## 事实

### E1 · 三方审批：流程留在 Mortise，飞书只管展示、状态和通知
结论：飞书审批的「三方审批」让外部系统把审批任务推到飞书审批应用；「飞书审批中心不负责审批流程的流转，只负责审批的展示、状态操作、消息通知」。自助集成的流程是：建三方审批定义 → 同步实例和任务 → 发审批机器人消息 → 状态变了再同步实例 → 用「校验三方审批实例」确认已同步。在审批中心里打开的仍是外部系统的单据页。
一手来源：[三方审批接入指南](https://open.feishu.cn/document/ukTMukTMukTM/uAzNyYjLwcjM24CM3IjN)（「方式二」「流程概述」「常见问题」）、[创建三方审批定义](https://open.feishu.cn/document/server-docs/approval-v4/external_approval/create)（「注意事项」）
核查：2026-12-06 对抗核查（Sonnet 子 agent 读一手来源）：成立。
什么时候重核：开工写代码之前。

### E2 · 建三方审批定义
结论：`POST https://open.feishu.cn/open-apis/approval/v4/external_approvals`，权限 `approval:approval` 或 `approval:external_approval` 任一，1000 次/分钟、50 次/秒。`approval_code` 是自定义的，匹配到已有的就更新，匹配不到就新建并「返回新建的审批定义真实的 approval_code（并非通过该参数传入的值）」。`external.action_callback_url` 是审批人点同意或拒绝后审批中心调用的地址，`action_callback_token` 随回调带回、用来验证来源，`action_callback_key` 配了就加密回调参数。名称、说明这类文字都要写成 `@i18n@` 开头的键，再在 `i18n_resources` 里给值。基础免费版、未认证企业能不能用三方审批，文档没写，未核实，由 P1 看。
一手来源：同 E1 第二个链接的「请求」「请求体」两节
核查：2026-12-06 对抗核查：部分成立。补：只有传入的自定义编号才算匹配，传返回的真实编号会新建（P3 实测，文档响应体的注意栏也说更新时返回的编号可能不同、请继续用传入的）；同步实例和回调里的 `approval_code` 是真实编号，所以自定义编号写死在代码里、真实编号进配置。`viewers` 不传等于谁都不可见；`support_pc`、`support_mobile` 不能都为 false。
什么时候重核：P1 跑完时。

### E3 · 同步实例和任务
结论：`POST https://open.feishu.cn/open-apis/approval/v4/external_instances`，权限 `approval:approval` 或 `approval:external_instance` 任一，1000 次/分钟、50 次/秒。要点：
- `instance_id` 自定义，在企业和应用内唯一；实例 `status` 取 PENDING、APPROVED、REJECTED、CANCELED、DELETED、HIDDEN、TERMINATED。
- `links.pc_link` 必填（`mobile_link` 可选），是跳回外部系统看详情的地址；`display_method` 取 BROWSER（系统浏览器）、SIDEBAR（飞书侧边抽屉）、NORMAL（飞书内嵌页）、TRUSTEESHIP。
- 发起人可以不是真实用户：不传 `user_id`、`open_id`，用 `user_name` 传一个名字。
- `form` 在审批列表里展示，「最多展示前 3 个，长度不超过 2048 字符」。
- `task_list` 最多 300 条，每条要审批人的 `user_id` 或 `open_id`、自定义 `task_id`、`links`、`status`（PENDING、APPROVED、REJECTED、TRANSFERRED、DONE）、`create_time`、`end_time`。
- `update_mode` 默认 REPLACE（以这次推送为准，删掉不在这次里的任务）；UPDATE 时只增改，且只有 `update_time` 变大才更新，用来防旧数据盖新数据。
- 任务级 `action_configs` 配快捷审批（APPROVE、REJECT），「快捷审批目前仅支持在飞书移动端操作」；`is_need_reason` 为 true 时操作后还要跳转填意见。
- 错误码表没逐条核，要等 P2 看真实应答。
一手来源：[同步三方审批实例](https://open.feishu.cn/document/server-docs/approval-v4/external_instance/create)（「请求体」）
核查：2026-12-06 对抗核查：部分成立。① 发起人一节文档自相矛盾（`user_id`、`open_id` 处写至少传一个，`user_name` 处写可以只传名字）；P2 实测只传 `user_name`（`@i18n@` 键）能显示。② 「快捷审批仅支持移动端」指待办列表上的按钮；机器人卡片电脑端也能按（P3）。③ `pc_link` 表格标必填、说明写至少填一个，两端都传。④ 错误码表只有 1390001、1395001、1390014，1395001 建议短时间内别重复同步同一实例。
什么时候重核：P2 跑完时。

### E4 · 快捷审批回调：靠固定口令和可选加密验证来源，没有时间戳和签名
结论：配了 `action_callback_url` 后，审批人同意或拒绝时飞书 POST 到这个地址，参数有 `action_type`（APPROVE 或 REJECT）、操作人的 `user_id`、`approval_code`、`instance_id`、`task_id`（列表操作时必填）、`message_id`（卡片操作时必填）、`action_context`、`reason`、`token`（等于定义里配的 `action_callback_token`）。配了 `action_callback_key` 时以上参数加密后放在 `encrypt` 里，示例解密代码是 AES-256-CBC、密钥取 key 的 SHA-256。参数表里没有时间戳、随机数或签名，所以同一个请求被截下来可以原样重放，未见文档说防重放。回调超时 10 秒，超时卡片报错、不更新。成功时响应体要写成什么样文档没写，只写了「HTTP code > 400 时」可以带 `message`、`without_prefix` 返回错误信息，未核实，由 P3 看。
一手来源：[三方快捷审批回调](https://open.feishu.cn/document/ukTMukTMukTM/ukjNyYjL5YjM24SO2IjN/quick-approval-callback)（「使用说明」「回调参数」「回调示例」）
核查：2026-12-06 对抗核查：部分成立。成功响应已由 P3 定（200 空体或 `{"code":0}`；500 时状态不变）；文档把 `approval_code` 标必须，但卡片形状的回调没有它和 `instance_id`、`task_id`（P3）；`message_id` 文档写 int64，超过 2^53；「关联外部选项说明」写明 AES-CBC、PKCS5 填充、密文前 16 字节是 IV，和 P3 一致；文档说卡片操作失败时审批中心可能异步继续处理，回调要幂等。
什么时候重核：P3 跑完时。

### E5 · 审批机器人消息
结论：`POST https://open.feishu.cn/open-apis/approval/v1/message/send`，权限 `approval:approval:readonly`，1000 次/分钟、50 次/秒。收件人传 `user_id` 或 `open_id`；`uuid` 最长 64，「UUID 相同的请求，1 小时内只会发送一次」。模板 1028「收到审批待办（无审批发起人）」支持快捷审批参数（`action_callback` 里的地址、口令、密钥，`action_configs`）。`summaries` 最多 5 条，支持 Markdown；`actions` 第一个按钮固定是「查看详情」（`action_name` 为 DETAIL，带各端链接）。成功返回 `message_id`。页首写：推送成功却没收到，可能是开了审批机器人的聚合推送。卡片上的快捷审批在电脑端能不能按，文档没写，未核实，由 P3 看。
一手来源：[发送审批 Bot 消息](https://open.feishu.cn/document/ukTMukTMukTM/ugDNyYjL4QjM24CO0IjN)（「通用模板请求体」「模板列表」）
核查：2026-12-06 对抗核查：部分成立。电脑端卡片能按已由 P3 实测；`uuid` 去重不看收件人（只有自定义模板 1021 写了「UUID 和 user_id 相同」），所以 `uuid` 要含审批人；`action_configs` 不带 `next_status` 时飞书不更新卡片；`actions` 的四端链接都必填；发送接口返回的 `message_id` 是字符串，回调里是数字。spec 已照这几条改。
什么时候重核：P3 跑完时。

### E6 · 校验三方审批实例
结论：`POST https://open.feishu.cn/open-apis/approval/v4/external_instances/check`，权限 `approval:approval`、`approval:approval:readonly`、`approval:external_instance` 任一，1000 次/分钟、50 次/秒；指南把它放在流程最后，用来确认最新状态已同步到审批中心。
一手来源：[校验三方审批实例](https://open.feishu.cn/document/server-docs/approval-v4/external_instance/check)；E1 指南「流程概述」第 4 步
核查：2026-12-06 对抗核查：成立。补：校验接口要带每个实例和任务的 `update_time`，返回不一致或不存在的 `diff_instances`，空列表表示一致；P2 用它确认了旧数据没盖新数据。
什么时候重核：开工写代码之前。

### E7 · 审批中心自己的提醒是按天聚合的
结论：指南写「集成后的待办审批任务会通过 bot 消息聚合后推送每日待办」；要有新单就马上提醒，按「流程概述」第 3 步另调 E5 发审批机器人消息。
一手来源：E1 指南「接入价值」「流程概述」
核查：2026-12-06 对抗核查：成立，但来源是指南的介绍性文字，没实测到每日汇总；P2 只确认了同步后不马上提醒。
什么时候重核：P2 跑完时（看同步实例后审批人有没有马上收到提醒）。

### E8 · user_id 是企业内的身份，open_id 每个应用不同
结论：`user_id`（也叫 employee_id）在同一个企业内对所有应用都一样；`open_id` 是用户在某个应用里的身份，同一个人在不同应用里不同。快捷审批回调只给操作人的 `user_id`（E4），所以名单按 `user_id` 写。`user_id` 可以在管理后台的成员详情里看到，或用通讯录接口按邮箱、手机号换（通讯录接口要另申请权限）。
一手来源：[用户身份概述](https://open.feishu.cn/document/home/user-identity-introduction/introduction)；[批量获取用户 ID](https://open.feishu.cn/document/server-docs/contact-v3/user/batch_get_id)
核查：2026-12-06 对抗核查：部分成立。「管理后台成员详情里能看到 `user_id`」两份来源页都没写；但 agent 2026-12-06 在 owner 的管理后台成员详情里亲眼看到了「User ID」一栏，所以这句按实测成立。按邮箱或手机号换 `user_id` 要 `contact:user.employee_id:readonly`（和 P1 遇到的同一个权限）。
什么时候重核：D2 选了 B 或 C 时。

### E9 · 审批接口占月调用量
结论：基础免费版下一个企业所有自建应用合计有月调用量上限，每月 1 号刷新；页面现在写「2026 年 6 月份限时 100 万次」，2024-11-13 那段写 10,000 次/月，12 月的数没写，未核实。超了返回 `99991403`。不计量清单里没有审批，所以同步实例、发机器人消息都计量。按这份 spec，一张单大约是 1 次同步 + 每个审批人 1 条消息 + 1 次结果同步。
一手来源：[自建应用 API 调用量上限调整说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit)
核查：2026-12-06 对抗核查：成立。补：超限返回 HTTP 429；失败的 4xx、5xx 不计数；每张单的估算没算校验接口的调用。和 feishu-connector 的 evidence.md 里 E10 是同一页，结论一致。
实测：2026-12-06 agent 在 owner 的管理后台「My Quota」看到：版本 Feishu Basic Free，API usage 76 次 / 1,000,000 次（这个月，含 P1 到 P4 的调用）。→ 12 月的上限是 100 万次，这份 spec 的用量远够。
什么时候重核：每月 1 号刷新后上限可能变，飞书公告改了再看。

## 探针

探针都用 owner 的自建应用「Mortise」真调飞书，要用钥匙串里的 App Secret（取法见 AGENTS.md「开发」一节，只传进程的环境变量，不打印、不落盘）。每个探针跑之前单独问 owner。不花钱，但占月调用量，五个探针合计不超过 60 次调用。测试用的审批定义只对 owner 一人可见。

### P1 · 免费版能不能建三方审批定义（能不能做的关口）
做什么：owner 在开发者后台给应用开通 `approval:external_approval`、`approval:external_instance`、`approval:approval:readonly`，看要不要审核、发版后多久生效；然后调 E2 建一个测试定义（回调地址先填一个不存在的 https 地址），记下 HTTP 状态码、`code`、返回的 `approval_code` 和传进去的是不是同一个。
结果是 X 就改什么：免费版或未认证企业建不了 → 停下，回到 owner 重新选在哪批（这份 spec 整体要改）。权限要审核且 owner 自己点不了 → 「代价和已知限制」写明等待步骤，运维手册加这一步。返回的编号和传入的不同 → 维持「setup 命令打印编号、owner 写进配置」。
实际结果：2026-12-06 跑过，结论是能做。
- 三项权限都是免审权限，agent 代 owner 在开发者后台点开通后立即显示「已开通」，版本页显示「当前修改均已发布」，没发新版本也能调通。
- 取 `tenant_access_token` 返回 200、`code` 0。
- 建定义第一次带了 `user_id_type=user_id` 查询参数，返回 400、`code` 99991672，要求 `contact:user.employee_id:readonly`；去掉查询参数（`viewers` 用 NONE、不传任何人员编号）后返回 200、`code` 0。
- 传入 `approval_code` 为 `mortise_probe_p1`，返回的是飞书生成的 UUID 形式编号，和传入的不同，和 E2 文档一致。测试定义的编号记在本机 `.sdd/local/feishu-approval.md`，P2、P3 复用（同编号再调一次是更新）。
- owner 的企业是 Feishu Basic Free（基础免费版，2026-12-06 管理后台「My Quota」页看到），所以免费版能用三方审批。
改了什么：spec「接口」里 `setup` 的可见人改成 NONE、不带 `user_id_type`，验收 16 跟着改；decisions 加一条 agent 自定。P2 要顺带看同步实例时用 `user_id` 指定审批人要不要同一个通讯录权限，要的话请 owner 开通或改用 `open_id`。

### P2 · 同步一张单，看待办和状态更新
做什么：用 P1 的定义同步一个 PENDING 实例，任务给 owner 自己（按 owner 的 `user_id`），带一条 `action_configs`；看 PC 和手机的待办里出现没有、显示了哪些字段、owner 有没有马上收到提醒。再用 UPDATE 模式依次同步成 APPROVED（任务改 APPROVED）、再用更小的 `update_time` 同步回 PENDING，看待办怎么变、旧数据会不会盖掉新数据；另建一张同步成 TERMINATED，看待办是不是消失。
结果是 X 就改什么：更小的 `update_time` 盖掉了新状态 → 结果同步改成每次带「当前时间」而不是决定时间，并在规矩里写明。TERMINATED 后还留在待办里 → 过期时改同步成 HIDDEN 或把任务改 DONE，以实测为准。同步后没有马上提醒 → 维持另发审批机器人消息。
实际结果：2026-12-06 跑过，三条都按现在的 spec 走，spec 正文不用改。
- 用 P1 的测试定义同步两张 PENDING 实例 A、B，`update_mode` 为 UPDATE，任务按 owner 的 `user_id` 指定，带 APPROVE、REJECT 两个 `action_configs` 和一个 43 字符的 `action_context`。不带 `user_id_type` 查询参数时返回 200、`code` 0，不需要通讯录权限。
- owner 电脑端的待办里出现了两张，标题、`form` 的三项（系统、工具、摘要）、发起人「AI 技能（经 Mortise）」都按传入的显示；列表上没有快捷按钮。显示的「到达时间」取的是传入的 `start_time`，不是同步时刻。同步后 owner 没收到任何提醒 → 维持另发审批机器人消息。手机端这次没看，快捷按钮在手机上是否出现留给 P3。
- A 用 UPDATE 同步成 APPROVED（任务 APPROVED），再用小 60 秒的 `update_time` 同步回 PENDING：两次都返回 200、`code` 0，应答回显的是请求内容；随后调 E6 的校验接口，飞书存的 `update_time` 是较大的那次。owner 看到 A 在「已办」里显示「已同意」，不在待办 → 旧数据没盖掉新数据，结果同步沿用决定时间作 `update_time`。
- B 同步成 TERMINATED（任务 DONE）：owner 的待办和已办里都看不到 B → D5 的「过期同步成已终止」可行。
- 同步接口的应答回显请求，不能拿来判断飞书是否采纳；要确认用校验接口。


### P3 · 快捷审批的回调长什么样、要回什么
做什么：owner 在本机起一个只记录请求的小服务，用临时隧道暴露成 https 地址，填进测试定义的回调地址，配上口令和加密密钥。给 owner 发一条模板 1028 的审批机器人消息（带快捷审批），分别在电脑端和手机端按「同意」；再在手机端待办列表里按一次「拒绝」。消息和任务的 `action_context` 各放一个 43 字符的测试串，另试一个 200 字符的。记下回调的请求头、来源 IP、解密后的参数、`task_id` 和 `message_id` 有没有、`action_context` 是否原样带回；小服务依次回 HTTP 200 空体、200 加 `{"code":0}`、500，看卡片怎么变。
结果是 X 就改什么：电脑端卡片上没有快捷按钮 → 「代价和已知限制」写明电脑上要点详情去审批页批。成功响应要特定格式 → 写进「接口」第 5 节。请求头里有签名或时间戳 → 加上校验，并把 E4「没有时间戳和签名」改掉。`action_context` 没带回或被截短 → 任务签名改成 Mortise 存一个每条任务的随机值、回调按 `task_id` 查，spec「接口」第 4、5 节和验收 1、8 跟着改。来源 IP 在飞书公布的出口 IP 清单里 → 记下，spec Open 3 写成以后的一份；不在 → Open 3 关掉。
实际结果：2026-12-06 跑过（第三轮才成功；前两轮隧道没连上，见末条）。
- 测试定义改用回调地址 `https://<临时隧道>/feishu/approval/callback`，口令和加密密钥是进程里随机生成、用完丢弃的。用 P1 返回的编号 `90936C…` 当 `approval_code` 去更新，飞书没有更新而是新建了一个定义（返回 `4C6A…`）；改传 P1 当初传入的 `mortise_probe_p1`，返回 `90936C…`，是更新。→ 飞书按传入的自定义编号匹配定义，setup 每次要传固定的自定义编号。多建的 `4C6A…` 定义没用，可以删。
- 发了两条模板 1028 的机器人消息，`action_context` 分别 43 和 200 个字符；同步了一张 PENDING 实例 C，任务的 `action_context` 43 个字符。owner 在电脑端卡片 M1、手机端卡片 M2 上各按「同意」，在手机待办列表里对 C 按「拒绝」。
- 4 次回调都是 `POST`，`Content-Type: application/json`，`User-Agent: Go-http-client/2.0`，请求体只有 `{"encrypt": "..."}`。按 E4 的方法（base64 解码、前 16 字节作 IV、AES-256-CBC、密钥取 key 的 SHA-256）解开，`token` 等于配置的口令。请求头里没有签名、时间戳、随机数（除隧道自己加的头外只有常规头）。解出来没有 `reason` 字段。
- 两种形状：卡片上按的只有 `action_type`、`action_context`、`user_id`、`message_id`、`token`，没有 `approval_code`、`instance_id`、`task_id`；待办列表上按的另有 `approval_code`（是飞书给的编号 `90936C…`）、`instance_id`、`task_id`。`message_id` 是 JSON 数字，超过 2^53，按普通 JSON 解析后末几位变成 0。
- `action_context` 43 和 200 个字符都原样带回。
- 响应：第 1 次回 HTTP 200 空体、第 2 次回 200 加 `{"code":0}`，owner 看到 M1、M2 两张卡片都变成已同意；第 3 次（C 的拒绝）回 500，owner 看到待办状态没变；1.4 秒后又来了一次 C 的 APPROVE 回调（推测 owner 失败后按了同意），也回 500，状态仍没变。
- 来源 IP：4 次 4 个不同地址（`106.120.145.132`、`36.110.131.200`、`2408:871a:3000:1::1c3`、`116.132.239.129`），有 IPv4 也有 IPv6。没和飞书公布的出口 IP 清单比对。
- 前两轮失败的原因：cloudflared 默认用 QUIC 连 Cloudflare，在 owner 本机（流量经本机代理，解析到 198.18.x）一直超时，隧道没建起来，回调没送到；改 `--protocol http2` 后正常。
改了什么：spec「接口」第 4 节加 `taskContext`（单号、任务编号放进 `action_context`），第 5 节 `readCallback` 按两种形状解析、不读 `message_id`，`setup` 传固定自定义编号，第 6 节定了成功响应；名单的租户编号限 48 字节；「给你看的一页」改成电脑端卡片能按；验收 6、8、14 跟着改；开放问题 2 关掉，3 写进实测的 IP。


### P4 · 摘要里的格式符号和敏感内容会不会出事
做什么：同步实例的 `form` 和机器人消息的 `summaries` 里分别放带 Markdown 链接写法、换行、手机号、邮箱的文字，看在飞书里显示成什么，会不会被拒。
结果是 X 就改什么：Markdown 被渲染成可点的链接 → 规矩里写明的转义要盖住这几种符号，验收 3 加这些用例。含手机号、邮箱被拒 → 「代价和已知限制」写明，并把这种拒绝归成「明确拒绝」。
实际结果：2026-12-06 跑过。
- 同一组 4 行文字（Markdown 链接加粗体斜体、带换行、手机号加邮箱、`# > ~ | 反引号`）各发一份原样和一份按 spec 转义的，到同步实例的 `form`（前 3 行）和模板 1028 的 `summaries`（4 行）。飞书都返回 200、`code` 0，带手机号和邮箱的没被拒。
- 机器人消息 `summaries` 按 Markdown 渲染：原样那份里链接变成可点的「点我」，加粗、斜体生效，换行真的换行；`# > ~ |` 和反引号原样显示，不渲染。转义那份里 `\` 不显示，链接写法变成普通文字，换行变空格；但裸网址 `https://example.com` 仍被自动变成可点的链接。
- 又发一条试四种拆法：`https：//`（全角冒号）、冒号后插零宽空格、没有协议头的 `example.com/x` 和 `www.example.com`、`https[:]//`，四种都没变成链接。
- 同步实例的 `form` 不渲染 Markdown：原样那份显示原文，转义那份把 `\` 原样显示出来；换行在待办列表里显示成空格；长的值按宽度截断加省略号。
- 手机号、邮箱在两处都原样显示，没被打码，也没变成链接。
- 机器人卡片上的「查看详情」在电脑端用系统浏览器打开，不是飞书侧边栏。
改了什么：spec「接口」第 4 节的参数摘要分成两种写法，`form` 只把换行换成空格、不转义；`summaries` 转义并把 `://` 换成 `：//`（选全角冒号，因为看得出是拆开的网址；零宽空格看着和真链接一样）；验收 3 跟着改。卡片「查看详情」走系统浏览器这件事留给 P5 一起看。


### P5 · 在飞书侧边栏里打开审批页能不能登录并批（人工）
做什么：本机起 Mortise 服务，P2 那样同步一张真实待批单，`pc_link` 指向它的审批页。owner 在飞书电脑端点「查看详情」，看侧边栏里能不能走完登录、回到那张单并批；手机端照样试一次。
结果是 X 就改什么：侧边栏里登录走不通 → `display_method` 改 BROWSER。手机端打不开本机地址 → 不改 spec，「代价和已知限制」写明手机端要等有公网地址。
实际结果：（还没跑）
