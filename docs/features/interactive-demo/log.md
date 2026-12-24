# interactive-demo · log

## 实施 · 2026-12-16

- 基线 d3a67e9d，已核对本地分支及远端合并记录，原有变更 #59、#60 已合入，主线检查通过。此分支尚无 PR 或 CI。
- owner 确认 heavy 起草范围和两单展示边界，授权本轮本机隔离试跑与复测。未批准状态变更。
- 已完成基线核实和时序推演，结果见 evidence.md 的 P1、P2。没有新功能验收结论。

## 挑刺评审 · 2026-12-16 · 审过 d2deb755

结论：新上下文独立评审发现 3 项 major 和 1 项建议，未发现有证据的 blocker。已逐项核实并修订。
突变：无（审 spec）
怎么复跑：见 research/ordering.md。原 648 种排列外，补跑到期和新单处理 18 种排列，通过。
- major · 验收 1、2、10、11 · `packages/server/demo/oauth-test.sh` 在测试前已占用登录端口。完整演示移到独占端口的浏览器门禁，旧自动演示另跑，装配单测保留。
- major · 验收 6 · `tests/core/governance.approval.test.ts` 的「01 验收 7」证明执行前过期会另起单。写明新单按普通审批处理，不进演示、不补写。
- major · 验收 2、7、12 · `packages/server/src/web-views.ts` 的 `renderApprovalDetail` 会提示手动重试。演示详情替换冲突指示，验收查整页。
- 建议 · 验收 8 · 增加同租户另一位主管真实提交的反例，单独检查批准后的再次调用次数。

## 可测性试译 · 2026-12-16 · 审过 b8b91ada

- 验收 1 · 可用性标准不明 · 两个端口分别断言登录选项和真实表单。
- 验收 1 · 日志范围不明 · 检查标准输出、错误输出、容器和本轮目录日志。
- 验收 5 · 时间精度 · 可见北京时间，datetime 与事件 ts 逐字比较。
- 验收 5、7 · 同单身份矛盾 · 先按单号和类型动作筛选，身份不符整份隐藏并提示刷新。
- 验收 6 · 时效边界 · 相等算过期。
- 验收 6、7 和单次调用规矩 · 统计位置 · 计入起单之后所有进入治理入口的调用，包含失败。
- 验收 6、7 · 到期时另起单 · 新待批事件只属新单，原单仍显示已批准但过期。
- 验收 7 · 超时归属 · 分开说明列表、详情新增查询与原页面失败。
- 验收 8 · 幂等键 · 不参与单据匹配，再提交只取内存中的原键。
- 验收 8、9 · 权限反例如何准备 · 集成测试构造对应会话，不增加演示账号。
- 验收 9 · 工具列表观察点 · 使用主管主体和原绑定核对治理入口返回的工具。
- 验收 10 · 旧入口不明确 · 列明三个独立复测命令及顺序。
- 验收 10 · 地址范围 · 以本轮生成的目标为准，其他本机端口也不允许。
- 验收 11 · 中断范围 · 明确就绪前两个信号与子命令中断。
- 原公司登录路径规矩 · 资格组合 · 公司登录、审批权、非自批同时成立，令牌会话不允许决定。

## 实施 · 2026-12-16

- 文档阶段跑 pnpm check，96 文件、1335 例全过。spec-check 无阻断。新规格的测试用例和当前架构说明随实现补齐。入口页试生成时还会改动其他规格，按仓库约定留到收尾一并生成。
- 已检查所有改动限于规格目录和总参考当前清单。没有推送、合并或更改主工作树。

## 挑刺评审 · 2026-12-16 · 审过 d4fdda3c

结论：独立复核通过。上轮 3 项 major 和 1 项建议均已修订，未发现新增 blocker。只审规格。验收 10 的快捷命令仍在独立分支，按 plan 在实现前核实。
突变：无（审 spec）
怎么复跑：按 research/ordering.md 复跑，648 种排列和补充的 18 种排列通过。

## 实施 · 2026-12-16

- owner 点名批准 ready，并授权分别推送自动演示和本规格两个分支、各开草稿 PR。文档先合入，再在独立 worktree 实现。未批准合并或验收。

## 实施 · 2026-12-16

- owner 授权合并 #61、#62。两份草稿转正式后分别合入 3900bc78、ef52a57e，两项 ci-ok 通过。独立实现分支 codex/interactive-demo 从 ef52a57e 起。
测试作者提交：9d24c739
测试作者提交：08b6ca91
测试作者提交：1eea19ad
- 启动中断测试在原脚本缺少手动清理提示处失败。浏览器首次启动因原代码没有 demo:web 失败。服务配置和真库契约测试在新模块缺失处失败。测试与对应实现分开编写。
- f56a9c0c 接入本机交互入口、审批决定后的原请求再提交、逐单业务行与审计摘要、两份 README。验收 12 留给 owner 现场走查。
- 真库首轮 11/12，权限场景在给冻结的租户数组追加测试数据时失败。仅在测试夹具内复制租户列表，结束恢复原引用，所有断言保留。

## 评审 · 2026-12-16 · 审过 e8250197

结论：不通过    评审：第 1 轮，独立上下文对照规格与时序（GPT-6）、权限及数据（GPT-6）、突变（GPT-6），另由 GPT-6 独立汇总。核对 ef52a57e 至 e8250197 的评审包、各视角原文和本轮测试记录。未开自动合并。
突变：9 条基线用例通过，11 个突变首跑全部检出，0 个存活。逐个核对退出码和测试报告，登记 M1–M11。验收 1、2、11 只覆盖单测和真库可见部分，验收 9 只覆盖拒绝后的跳转。

门禁：真库 149/149 通过。pnpm check 单测 1335/1337 通过，失败项为 `tests/repo/browser-secrets.test.ts` 的浏览器认证值检查和 `tests/server/web-views.test.ts` 的详情状态标签。浏览器 9/13 通过，含本规格验收 1、2、10、11。失败项为 `tests/browser/security.spec.ts` 的 3 例和 `tests/browser/workflow.spec.ts` 的 1 例。两处测试改动标记均为夹具调整，未见断言放宽。当前提交的 CI 旧代码验证和三组突变重放未核实。验收 12 待人工走查。

发现：

- [major] **验收 5、6**。`web-views.ts` 的 `renderPendingList` 用首次查询的 `items.length` 算待批数量，演示区用后续查询的状态。两次查询之间拒绝最后一单，页面会同时显示两单已决定和「1 张等你处理」。 · 证据：对照规格与时序，`tests/server/interactive-demo.pg.test.ts`「读取列表期间另一页决定最后一单，数量与状态一致」失败。按定级表「显示错误结论」。 · 未处置
- [major] **验收 6**。`approvalStage` 对 `pending` 直接返回待批。读取详情期间恰好到期，`expiry` 显示「已过期」，结果仍为「等待审批，未写入」，批准和拒绝按钮仍可见。 · 证据：对照规格与时序、权限及数据均报告。`web-routes.ts` 在读取审批单后等待详情查询，再取当前时间。`web-views.ts` 的 `approvalStage` 对 `pending` 直接返回待批。查询期间恰好到期，页面同时显示「已过期」「等待审批，未写入」和决定按钮。`tests/server/interactive-demo.pg.test.ts`「读取详情期间恰好到期，状态与决定按钮一致」失败。按定级表「显示错误结论」。 · 未处置
- [major] **验收 7**。`demoOutcome` 只在核实成功时提示自动再提交。待批单缺少发起事件时，决定按钮仍可用，用户却看不到批准会触发自动写入的说明。 · 证据：对照规格与时序、权限及数据均报告。另在待批详情查询超时时，`demoOutcome` 隐藏了批准后自动再提交的说明，按钮仍可操作。`tests/server/interactive-demo.pg.test.ts`「待批摘要无法核实时仍说明批准会自动再提交」失败。按定级表「显示错误结论」。 · 未处置
- [major] **验收 10，初始化数据库地址未逐项校验。** `interactive-launch.mjs` 只校验 worker，`interactive-serve.ts` 校验应用连接。`oauth-demo.mjs` 直接运行 bootstrap，其 `bootstrap.mjs` 只比较管理员地址的主机和库名，未检查端口及所有者地址。违反专用入口对每个数据库目标的要求，按验收底线定为 major。 · 证据：权限及数据，`tests/server/interactive-serve.test.ts`「初始化库的管理员和所有者地址分别限定本轮主机与端口」失败。管理员和所有者各自替换主机或端口，四项断言均未见预期拒绝。 · 未处置
- [建议] `interactive-launch.test.ts` 使用假 Docker，但仍探测本机真实端口。若演示在运行，测试会在发信号前因端口占用退出。 · 证据：对照规格与时序，`packages/server/demo/interactive-launch.mjs` 的 `prepareInteractive` 在 Docker 检查前调用 `portInUse`。未实测端口占用下的这条单测。 · 未处置

### 突变 M1 · interactive-demo 验收 1 · 门禁 test
文件：packages/server/demo/oauth-demo.mjs
测试：tests/server/interactive-launch.test.ts
原文：
```
  return `Stop and remove everything: node packages/server/demo/oauth-demo.mjs down ${argument}`;
```
改成：
```
  return `Stop and remove everything: node packages/server/demo/oauth-demo.mjs stop ${argument}`;
```

### 突变 M2 · interactive-demo 验收 2 · 门禁 test:pg
文件：packages/server/src/interactive-demo.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
  { id: "WO-1002", value: "更换 2 号线过滤器" },
```
改成：
```
  { id: "WO-1002", value: "更换 3 号线过滤器" },
```

### 突变 M3 · interactive-demo 验收 3 · 门禁 test:pg
文件：packages/server/src/interactive-demo.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
      await submit(sample).catch(() => undefined);
```
改成：
```
      await submit({ ...sample, idempotencyKey: randomUUID() }).catch(() => undefined);
```

### 突变 M4 · interactive-demo 验收 4 · 门禁 test:pg
文件：packages/server/src/web-views.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
  denied: "已拒绝，未写入",
```
改成：
```
  denied: "已过期，未写入",
```

### 突变 M5 · interactive-demo 验收 5 · 门禁 test:pg
文件：packages/server/src/interactive-demo.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
       ORDER BY r.seq LIMIT 4`,
```
改成：
```
       ORDER BY r.seq::text LIMIT 4`,
```

### 突变 M6 · interactive-demo 验收 6 · 门禁 test:pg
文件：packages/server/src/interactive-demo.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
        Date.parse(a.expiresAt) <= now().getTime()
```
改成：
```
        Date.parse(a.expiresAt) < now().getTime()
```

### 突变 M7 · interactive-demo 验收 7 · 门禁 test:pg
文件：packages/server/src/interactive-demo.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
       ORDER BY r.seq LIMIT 4`,
```
改成：
```
       ORDER BY r.seq LIMIT 3`,
```

### 突变 M8 · interactive-demo 验收 8 · 门禁 test:pg
文件：packages/server/src/interactive-demo.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
      if (!sample) return;
```
改成：
```
      if (!sample) return unavailable;
```

### 突变 M9 · interactive-demo 验收 9 · 门禁 test:pg
文件：packages/server/src/web-routes.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
    return c.redirect(path, 303);
```
改成：
```
    return c.redirect(result.kind === "refusal" ? "/approvals" : path, 303);
```

### 突变 M10 · interactive-demo 验收 10 · 门禁 test
文件：packages/server/src/cli/interactive-serve.ts
测试：tests/server/interactive-serve.test.ts
原文：
```
    env.SERVER_PORT !== "8000" ||
```
改成：
```
    env.SERVER_PORT !== "18080" ||
```

### 突变 M11 · interactive-demo 验收 11 · 门禁 test
文件：packages/server/demo/oauth-demo.mjs
测试：tests/server/interactive-launch.test.ts
原文：
```
        else if (down(directory).status !== 0)
```
改成：
```
        else if (down(directory).status === null)
```

## 实施 · 2026-12-16

- 在 e8250197 复现首轮 4 项 major。89699a9d 补回归用例并隔离信号测试的端口探测，端口冲突继续由真浏览器覆盖。d50b8757 为三个真库用例名补「复现」，断言不变。问题随本分支引入，旧主线尚无交互模块。
- 54321957 按同一组展示状态计算待批数，详情渲染时复核到期，移除已过期单的决定按钮。待批的自动再提交说明跟随决定按钮，即使摘要不可用也能看到。初始化前分别校验管理员和所有者的数据库地址。
- 原主线 ef52a57e 也复现了 4 个旧浏览器用例失败。登录和查看参数先按现有页面展开折叠区。浏览器登录沿用仓库的非敏感地址导航和表单填入方式。普通详情保留原状态标签。未删除或放宽断言。
- pnpm check 通过，98 文件 1338 例。test:pg 通过，31 文件 152 例。test:browser 在 Chrome 串行通过 13/13，无跳过或重试。旧登录演示、原自动脚本和 pnpm demo 分别通过。spec-check 的测试报告配置只含 Vitest，验收 1、2 另核对 reports/browser/results.json，均通过。
- 从干净源码安装依赖后启动 pnpm demo:web，使用合成主管一批一拒并刷新回看，两张单的写入结果和逐单时间线符合预期。Chrome 桌面和窄屏检查未见横向溢出或页面报错，已执行清理。仅本地试跑，不代替 owner 的现场验收。
- test:oauth 通过 24/24，隔离登录环境已清理。实现分支暂无远端 CI 结论。
## 评审 · 2026-12-16 · 审过 93ff095b

结论：通过    评审：第 2 轮，增量：只看 e8250197..93ff095b。规格与时序（GPT-6）、权限与数据（GPT-6）独立复核，GPT-6 汇总。核对修复、调用方、处置和风险清单、评审包和本地原始报告。未开自动合并。
突变：沿用首轮 M1–M11，首跑 11 个全部检出，0 个存活。逐个核对本版原文只命中一处，登记的测试文件都在。本轮未新增，未在本机整批重放。

发现：

- [major] 验收 5、6，另一页决定最后一单时待批数量仍为 1 · 证据：`packages/server/src/web-views.ts` 的 `renderPendingList` 把普通待批与本轮样例分开计数，样例与 `sampleList` 共用 `demoStage`。真库复现用例修前失败，修后两单均已决定，显示空待批，保留两条回看入口 · 已修 54321957
- [major] 验收 6，详情查询期间到期仍显示待批和决定按钮 · 证据：两视角均复核。演示详情的 `renderApprovalDetail` 和列表在渲染时按同一时间判断到期，普通详情仍用 `approvalStage`。真库用例在时间恰好相等时确认已过期、未写入且没有决定表单。普通详情的状态标签测试也已通过 · 已修 54321957
- [major] 验收 7，摘要无法核实时看不到自动再提交说明 · 证据：两视角均复核。说明从 `demoOutcome` 移到演示详情的决定区。缺少发起事件时仍有提示和决定表单，核实失败隐藏摘要，读取未触发额外调用。已批准但尚未消费时仍显示「尚未确认写入」 · 已修 54321957
- [major] 验收 10，初始化数据库地址未逐项校验 · 证据：`packages/server/demo/oauth-demo.mjs` 只在专用入口、装库前调用 `checkInteractiveConfig`。正常生成配置通过，管理员与所有者分别替换主机、端口的四项断言从失败转为通过，旧演示仍可启动 · 已修 54321957
- [建议] 信号测试依赖真实空闲端口 · 证据：`tests/server/interactive-launch.test.ts` 只在启动子进程模拟空闲端口。信号和清理失败用例通过，浏览器验收 11 仍用真实端口冲突检查原环境不变 · 已修 89699a9d
- [blocker] 三个真库复现用例名缺「复现」 · 证据：违反 `docs/spec-driven-dev.md`「7. 做完前过检查」的命名要求。权限与数据视角复核通过，`tests/server/interactive-demo.pg.test.ts` 仅三处用例名称变动，逻辑和断言未变 · 已修 d50b8757

旧测试：登录与参数原文测试先展开现有折叠区。公开路径导航限定允许的页面，账号和密码沿用不进入步骤标题的输入方式。核对原有断言和八项测试改动标记，未见放宽。上轮失败的 2 个单测和 4 个浏览器用例均通过。

本地验证：pnpm check 通过，单测 1338/1338。用例改名前后两次真库均为 152/152（含交互演示 15/15），OAuth 24/24。浏览器日志与 JSON 报告一致，13/13 通过，无跳过、无重试。桌面与窄屏抽查无横向溢出，控制台无错误，已清理。

范围：验收矩阵中 1–11 有对应自动化用例，12 标为人工。实现尚未推送，CI 旧代码验证及三组突变重放未核实。规格仍为 ready，验收 1–12 待 owner 现场确认。

## 实施 · 2026-12-16

- owner 在内置浏览器看到 Casdoor 原英文模板，指出标识难辨、页面不清楚，要求先优化登录页，再亲自操作。首次查看停在登录前，没有验收结论。
- 8f23ba4e 补登录页测试，原模板缺少深色标识，复现失败。46d68d92 仅在交互入口生成主管登录页样式和引导，保留 Casdoor 原生表单。该临时环境中 demo-org 统一使用中文，影响同组织的 MCP 登录语言。普通演示、部署模板和审批权限不变。
- 初版标识长 597 字符，超出 Casdoor v4.30 的 200 字符限制，启动失败。8879e536 改用 171 字符的图形并补上长度断言。内置浏览器深浅色均能看清标识，窄屏未见横向溢出。
- 测试改动：tests/browser/interactive-demo.spec.ts · login · 真实中文表单按钮是「登录」，原测试误认成「登录并查看待审批单」。99d55d19 改为精确匹配「登录」并补查「用户名」「密码」两个标签，缩短文件提示，移除未生效的自定义标签。保留原决定、真实写入、回看、清理断言。
- 首轮 pnpm check 出现超时及相邻用例失败，串行重跑 1339/1339 通过，未调整超时和门禁。
- Chrome 的 10 项旧入口与普通流程检查通过。修正模板和中文标签后，单独复测交互入口的首次启动、主管登录、清理重开，3/3 通过。

## 评审 · 2026-12-16 · 审过 d8901265

结论：不通过    评审：第 3 轮（最后一轮），增量：只看 93ff095b..d8901265。641acb92 仅追加上轮评审，实质增量为本机登录页和测试。权限与数据视角（GPT-6）复核，汇总评审（GPT-6）核对规格、登录流程、测试变更与原始报告。未开自动合并。
突变：沿用首轮 M1–M11，首跑全部检出，0 个存活。本版逐一核对原文仍只命中一处、对应测试文件仍在。本轮未新增或整批重放。

登录页：`packages/server/demo/casdoor.mjs` 的 `setup` 只在交互目录调用 `styleInteractiveLogin`。对比模板处理前后，只有 `mortise-web-a` 的展示和登录项、`demo-org` 的语言发生变化，同组织 MCP 登录也改为中文。文案只提示临时密码的文件名，未见授权、回调、账号映射或审批逻辑变化。

测试：旧模板缺少深色标识，新增用例修前失败。首版标识导致启动失败，8879e536 缩短后两枚标识实测各 171 字符，单测限制在 200 以内。原按钮文案与真实页面不符，99d55d19 改为精确核对「用户名」「密码」「登录」，保留真实登录、审批、写入、回看及清理断言。旧入口和普通流程 10 例通过。最终版交互入口验收 1、2、11 单独复测 3/3 通过，浏览器报告无跳过或重试。

全量检查未通过。此前串行单测 1339/1339 通过，最终页面改动后两次 `pnpm check` 分别通过 1338/1339 和 1336/1339。末次 `tests/repo/core-http.test.ts`、`tests/server/http-tools-core.test.ts`、`tests/server/openapi.test.ts` 各 1 例超过 5000 毫秒，其中 `http-tools-core` 连续两次超时。登录配置用例 3/3 通过。未确定超时原因，不能据此前串行结果认定最终版本全绿。

本轮未见新增产品退化。下列发现沿用上轮处置。

发现：

- [major] 验收 5、6，另一页决定最后一单时待批数量仍为 1 · 证据：`packages/server/src/web-views.ts` 的 `renderPendingList` 把普通待批与本轮样例分开计数，样例与 `sampleList` 共用 `demoStage`。真库复现用例修前失败，修后两单均已决定，显示空待批，保留两条回看入口 · 已修 54321957
- [major] 验收 6，详情查询期间到期仍显示待批和决定按钮 · 证据：两视角均复核。演示详情的 `renderApprovalDetail` 和列表在渲染时按同一时间判断到期，普通详情仍用 `approvalStage`。真库用例在时间恰好相等时确认已过期、未写入且没有决定表单。普通详情的状态标签测试也已通过 · 已修 54321957
- [major] 验收 7，摘要无法核实时看不到自动再提交说明 · 证据：两视角均复核。说明从 `demoOutcome` 移到演示详情的决定区。缺少发起事件时仍有提示和决定表单，核实失败隐藏摘要，读取未触发额外调用。已批准但尚未消费时仍显示「尚未确认写入」 · 已修 54321957
- [major] 验收 10，初始化数据库地址未逐项校验 · 证据：`packages/server/demo/oauth-demo.mjs` 只在专用入口、装库前调用 `checkInteractiveConfig`。正常生成配置通过，管理员与所有者分别替换主机、端口的四项断言从失败转为通过，旧演示仍可启动 · 已修 54321957
- [建议] 信号测试依赖真实空闲端口 · 证据：`tests/server/interactive-launch.test.ts` 只在启动子进程模拟空闲端口。信号和清理失败用例通过，浏览器验收 11 仍用真实端口冲突检查原环境不变 · 已修 89699a9d
- [blocker] 三个真库复现用例名缺「复现」 · 证据：违反 `docs/spec-driven-dev.md`「7. 做完前过检查」的命名要求。权限与数据视角复核通过，`tests/server/interactive-demo.pg.test.ts` 仅三处用例名称变动，逻辑和断言未变 · 已修 d50b8757

范围：仅本地增量复评。实现未推送，CI 旧代码验证和三组突变重放未核实。规格仍为 ready，验收 1–12 待 owner 逐项确认。

## 实施 · 2026-12-16

- 本机试用（5df547af）。owner 在内置浏览器登录并处理两张样例。首次打开详情约 6 分 16 秒后提交，返回 403，仍待批且没有写入。该间隔超过 packages/server/src/web-auth.ts 的 issueFormCsrf 所设 5 分钟上限。重新打开后批准成功。
- 验收 2–6、11、12 的部分场景。WO-1001 批准后实际 1 行，页面连续刷新 3 次前后均为 1 行，审计序号仍为 1、3、4。WO-1002 拒绝后 0 行，审计序号为 2、6。待批清空仍有两条回看入口。已清理交互环境。
- 另起 pnpm demo 使用独立合成数据。原请求批准后执行返回 ok，重发返回 replayed，离线验签到第 6 条，停机、重启和清理通过。本次仅记录试用结果，未逐项验收或批准状态变更。

## 实施 · 2026-12-16

- owner 点名「批准 interactive-demo 增加独立自动演示结果页，保持每单一次调用」和「允许本轮隔离试跑与复测，不碰线上和飞书」。在 488ccde2 上另起后续分支，验收 13、14 的规格修订为 b1ab1d7c。
- 测试作者提交：35e9904b
- 修前复现。真库夹具将工单有效期独立设为 15 分钟，第 301 秒提交旧表单仍为 403，缺少恢复提示。结果页单测缺渲染模块，浏览器用例因没有 demo:report 命令失败。另由测试作者补充普通入口与演示入口的错误来源对照。
- 修后真库复测。旧表单不产生决定、审计或写入。重新打开详情再批准返回 303，实际写一行。报告字段单测通过。独立运行 pnpm demo:report，首次 ok，重试 replayed，实际 1 行，验签到第 6 条。停机、重启、清理后打印报告位置。在内置浏览器核对桌面和 375 像素宽度的报告，未用手机网络。
- 排查上轮超时。3 个测试文件单独串行运行通过 25/25，HTTP 幂等用例耗时 704 毫秒。未改超时、断言或项目测试配置。

## 实施 · 2026-12-16

- 在 190a3363 上新增的来源错误对照用例发现，单号不合法时页面已隐藏详情链接，提示却仍要求重新打开审批单。首轮真库 153/154。改为统一提示核对最新状态，只在合法单号的链接上写「重新打开审批单」。原测试未改，两条验收 13 单独复测通过。
- 首轮浏览器测试漏设一次性库地址。自带隔离环境的 5 项通过，另 9 项缺少 TEST_DATABASE_URL 在初始化失败。用独立临时库复测，结论以后续记录为准。

## 评审 · 2026-12-16 · 审过 ff214d36

结论：通过    评审：仅限基于 488ccde2 的后续独立范围（验收 13、14）。规格、时序和数据（GPT-6），测试与突变（GPT-6），独立汇总（GPT-6）。核对 488ccde2..190a3363 的评审包、两视角原文及原始报告，两视角再增量核对 190a3363..ff214d36。未开自动合并。
突变：新增 2 个，首跑存活 0 个。逐项核对 190a3363 的差异、输出、JSON 和退出码。两组基线各通过 1 例，退出码均为 0。详情链接误指决定路径、行数校验接受字符串分别触发对应断言，退出码均为 1。ff214d36 中原文各唯一命中，测试未改。登记 M12、M13，未在本机重放 M1–M11。

发现：

- [建议] 非法单号的 403 页面提示重新打开审批单，页面只提供返回列表。依据定级表「不妨碍正确判断和完成流程的措辞」；页面没有错误链接或业务结论。该处仍导致原提交真库门禁失败，修正后须复核。· 证据：`pg.log` 中 `interactive-demo 验收 13: 来源错误只对演示入口提示恢复，链接只含合法单号` 在非法单号分支匹配到「请重新打开审批单」，响应仅含 `href="/approvals"`。 · 已修 ff214d36

两视角均确认 `packages/server/src/web-routes.ts` 的 `webErrorResponse` 只调整提示，合法单号保留详情链接，普通入口不变。190a3363 真库 153/154，修后验收 13 两例单独通过，全量真库 154/154。第 301 秒提交旧表单返回 403，决定、业务行和审计不变，重新打开后批准只写一行。三处测试改动均为调整导入或增加覆盖，未放宽断言。

上版 d8901265 因全量单测超时未通过，保留当时结论。ff214d36 的 `pnpm check` 通过，单测 1340/1340，其中 `tests/repo/core-http.test.ts`、`tests/server/http-tools-core.test.ts`、`tests/server/openapi.test.ts` 共 25/25。未改超时阈值，先前超时原因未确定。

首轮浏览器 5 项通过，另 9 项因缺少 `TEST_DATABASE_URL` 初始化失败。ff214d36 全量重跑 14/14，退出码 0，无跳过或重试。验收 14 核对清理后输出的报告、离线页面的本轮编号、首次 ok、重试 replayed、实际 1 行与验签终点。普通自动演示未生成报告。OAuth 在 190a3363 通过 24/24，提示修正后未单独重跑。

本地自动测试覆盖验收 1–11、13、14。验收 12 为人工，验收 1–14 均待 owner 现场确认。尚无本次实现 PR，当前提交的 CI 旧代码验证、三组突变重放及 ci-ok 均未核实。

### 突变 M12 · interactive-demo 验收 13 · 门禁 test:pg
文件：packages/server/src/web-views.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
      ${v.reopenId ? html`<p><a href="/approvals/${v.reopenId}">重新打开审批单</a></p>` : ""}
```
改成：
```
      ${v.reopenId ? html`<p><a href="/approvals/${v.reopenId}/decision">重新打开审批单</a></p>` : ""}
```

### 突变 M13 · interactive-demo 验收 14 · 门禁 test
文件：packages/server/demo/report.mjs
测试：tests/server/demo.test.ts
原文：
```
    rows !== 1 ||
```
改成：
```
    Number(rows) !== 1 ||
```

## 实施 · 2026-12-16

- 收尾复测。独立评审提交 b199a2cd 后，以与 ff214d36 相同的代码另起临时库和本地 Casdoor，test:oauth 再次通过 24/24，无跳过。最终 pnpm check 限本次单测并发 4，1340/1340。真库 154/154，浏览器 14/14，无跳过或重试。临时环境与预览端口已清理，供查看的离线报告保留。
- 评审范围。按 488ccde2 起的新增范围核对，评审见上一条。默认基线包括原实现 3 轮和独立增量 1 轮，spec-check 提醒超过同一 PR 的三轮上限。未合并或发布，交 owner 裁决。浏览器用例对应的 trace 提醒另以 Playwright 报告核实，验收 1 已通过。

## 实施 · 2026-12-16

- owner 点名「批准 interactive-demo 新增上述交互演示台，独立合成单可重试」「同意分开交付，继续本地开发，暂不推送」「允许本轮隔离试跑和复测，不碰线上和飞书」。独立范围基线 af4dad2f。保留原两张单和离线页，新增一张按需发起的练习单。

## 实施 · 2026-12-16

测试作者提交：aa6ea96d

- 规格修订 3ffe0522。新增八个真库用例在旧代码上均报缺少表单。实现后首次真库 24/25，唯一失败是测试恢复审计数据时假设首次执行和重试序号相邻，引起主键冲突。改为查询并恢复该单实际序号，增加普通服务、额外查询参数、过期表单检查后同文件 25/25 通过。
- 仅交互服务允许发起和重试。练习单使用单独幂等键，重试从原发起程序走治理接口。重放事件按本次追踪号查询，和写入结果在同一条查询中核对。原有两张样例及独立报告不变。
- 测试改动：tests/server/interactive-demo.pg.test.ts · 重放审计缺失、串单、摘要不符或顺序错误均不报成功 · 恢复实际写入序号，不再假设中间没有其他事件，保留所有判断。

## 实施 · 2026-12-16

- 独立评审发现发起已提交而回执丢失时练习单无法回看。两项真库复现在 a831c974 均失败。改为按本次调用的追踪号、幂等键摘要、申请内容和唯一待批审计找回原单。无法确认则不补发，提示清理重开。修复后真库 164/164，另补两项不同追踪号或键的普通单保护。
- 浏览器首轮 9 通过、3 失败、3 未执行。启动失败和两次等待超时，未确认共同原因。失败快照带有临时合成登录值，排查时一行进入工具输出。已销毁环境并清理报告。独立合成标记复现快照留值后关闭 Playwright 的错误页面快照，同一探针确认故意失败仍上报，标记未进输出、附件或 JSON。启动报错只补充白名单阶段。不改变断言、等待时限或重试次数。

## 评审 · 2026-12-16 · 审过 24c4bb5a

结论：通过    评审：限 af4dad2f 起的交互演示台独立交付范围。规格与时序（GPT-6）、权限与数据（GPT-6）、测试与突变（GPT-6）各自审查至 a831c974，再增量核对 a831c974..13d08c10。另由 GPT-6 独立汇总，核对两份评审包、三视角原文与补充、原始报告及 13d08c10..24c4bb5a 的文档差异。改动测试运行配置 tests/browser/playwright.config.ts，不开自动合并，交 owner 合并。
突变：新增 3 个，首跑存活 0 个。核对 a831c974 逐项差异、日志、退出码和 JSON。真库定向基线 3/3，退出 0。拒绝后误报 1 行、重复发起令调用数从 3 变 5、恰好到期仍重试令调用数从 4 变 5，均由相应断言检出，各退出 1。登记 M14–M16。当前版本 M1–M16 原文各匹配一处，测试文件均存在，未在本机整批重放。

发现：

- [major] 发起练习单时若数据库已提交、治理调用回包丢失，WO-1003 永久失去本轮绑定。主管仍能从普通待批列表批准，但不会自动执行，决定后也无法从演示台回看。符合定级表「正常试用无法完成、失败后要手工修复」。违反「交互演示台」的「有单后入口改为回看」「指定主管批准后自动执行一次」及验收 3、15。 · 证据：`packages/server/src/interactive-demo.ts` 的 `register` 仅在收到 `pending` 后登记，`startExercise` 将异常永久缓存成 `null`。在 `tests/server/interactive-demo.pg.test.ts` 的 `round()` 后用 `invoke.mockImplementationOnce(async (...args) => { await original(...args); throw Error("reply lost") })`，提交发起表单，从库取 WO-1003 单号并打开详情、批准、回列表。用当前生产模块和内存治理替身模拟该时序，实际得到 3 张单、`detail` 无匹配，详情显示「批准后不会自动执行」，批准后总调用数仍为 3，未消费，列表连续两次显示「暂时无法核实，请刷新」。若起单前就抛错，同样永久提示刷新。 · 已修 13d08c10

核对时应区分已落库与未送达，保持一轮只发起一次，不能仅凭相同参数接管普通单。三视角均核对了修复。真库两项复现修前均失败，修后通过。发起已提交时，`recoverPractice` 在同租户只读事务中凭本次追踪号、键摘要及原请求匹配唯一待批事件。找回后可批准并同键重试，只写一行。未送达时不补发，提示清理重开。最终报告另确认同参但追踪号或键不同的两项均未接管普通单。

四处测试变更保留原断言、等待时限和重试次数。启动失败只补充白名单阶段，关闭 Playwright 错误页快照并增加门禁配置断言。修后探针仍报告故意失败，未检出合成标记。修前探针同时报告 JSON 不存在，不能据此认定修前 JSON 含标记。24c4bb5a 仅将单次重试限制归入第三张决策卡，修正规格摘要与修订记录。

浏览器前两次分别为 9 通过、3 失败、3 未运行和 12 失败、3 未运行。第二次日志含数据库空间不足。此前一次全量检查误收集临时探针，套件失败。以上均未计为通过。核对最终日志、JSON 和退出码，`pnpm check` 通过，单测 1340/1340，真库 166/166（含交互演示 29/29），OAuth 24/24，浏览器 15/15，无跳过或重试。验收 15 在真实浏览器核对了批准、重试、刷新和回看后同一行业务数据、一次重放及四步时间线。

验收矩阵中 1–11、13–17 的自动用例均在最终报告中逐项通过。验收 12 为人工，现场验收和状态批准仍待 owner。本轮未推送，当前提交的 PR、CI 旧代码验证、三组突变重放及 ci-ok 均未核实。

### 突变 M14 · interactive-demo 验收 15 · 门禁 test:pg
文件：packages/server/src/web-views.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
  const count = result.row ? 1 : 0;
```
改成：
```
  const count = result ? 1 : 0;
```

### 突变 M15 · interactive-demo 验收 16 · 门禁 test:pg
文件：packages/server/src/interactive-demo.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
      started ??= register(practice).catch(() => null);
```
改成：
```
      started = register(practice).catch(() => null);
```

### 突变 M16 · interactive-demo 验收 17 · 门禁 test:pg
文件：packages/server/src/interactive-demo.ts
测试：tests/server/interactive-demo.pg.test.ts
原文：
```
      Date.parse(a.expiresAt) > now().getTime()
```
改成：
```
      Date.parse(a.expiresAt) >= now().getTime()
```

## 实施 · 2026-12-16

- 浏览器第二轮真库报磁盘空间不足。owner 许可「允许清理未使用的构建缓存，继续验证」。清理本轮临时演示镜像和未使用的构建缓存后，重新隔离验证，结果见本轮独立评审。先前误收集的合成标记探针已移除，未放宽测试收集范围。
- 本轮临时容器、卷、网络及新建演示镜像已清理，演示端口已释放。保留三个独立交付范围，未推送，未改状态。

## 验收 · 2026-12-16

- 现场 · 0e3d5dc9 · 本机 Docker 与内置浏览器。启动记录 live-0e3d5dc9-1552/start.log，初始库两张待批、业务数据 0 行。打开本地登录页后 owner 说「这个先放放吧  先把后面的实现了」。本次未完成现场走查，不计验收通过。专用环境已清理，保留 ready。

## 实施 · 2026-12-24 · 合进最新 main

- c8a6d6e3 把 `codex/demo-console`（a467b4f3）合进 f696ea08。`main` 这边加了客户端授权，两边都给 `webRoute`、`webResponseBoundary` 和 `route` 加了第三个布尔参数。
- fa6aae97 把这几个布尔参数改成带名字的 `WebFeatures`：试着把五处调用写反，能编译，相关单元测试一处都没发现。新增测试守每个功能只认自己的页面。
- fa6aae97 上本机：`pnpm check` 1369 项、`test:pg` 192 项、`test:oauth` 28 项、`test:browser` 18 项通过，浏览器那套真起了演示环境，跑完没有残留容器。
- 评审后补一条测试：授权的页面带固定的安全响应头，待审批页的导航有「已授权的客户端」。

## 评审 · 2026-12-24 · 审过 fa6aae97

结论：通过    评审：范围只有合并，即 c8a6d6e3（f696ea08 与 a467b4f3）和 fa6aae97，不重审交互演示和 #63 到 #66。由一个新上下文的子 agent（Opus 5.6）完成，不是 heavy 的多视角加汇总。对两边改过的文件逐行计数比对，用内嵌 PGlite 加真 HTTP 的临时探针验证两个功能同开、只开客户端授权和停机排空，相关单元测试 197 项通过。评审本身没跑 pnpm check、test:pg、test:oauth、test:browser、真演示和镜像构建，CI 的旧代码验证与突变重放未核实；未开自动合并：改了测试运行配置 tests/browser/playwright.config.ts。
突变：在 fa6aae97 试 8 种改坏法，各跑 8 个相关单元测试文件，1 种变红（停机改回 `closeIdleConnections`），7 种在单元测试里存活。未跑 pg，不能算全部门禁下存活，不登记。存活的是：`webFeatures` 的 `interactive` 写成 `true`、`false`、跟着 consent 走，`consent` 写成 `true`、跟着 interactive 走（后一种另跑整套单元测试，1371 项仍全绿），删掉列表页的 `grants` 一行，`serve.ts` 不传 `interactiveDemo`。9e63bbbd 上复跑，`consent` 跟着 interactive 走和删 `grants` 两种变红。`consent` 写成 `true` 和 `serve.ts` 不传 `interactiveDemo` 两种没有复跑，首次回报也漏报了。

发现：

- [建议] 待审批列表页导航里「已授权的客户端」由冲突解决时保留的 `grants: !!consent && canDecide(session.principal)` 决定，没有测试守着。行为是对的。 · 证据：删掉 `packages/server/src/web-routes.ts` 这一行，8 个相关单元测试文件 78 项全绿，pg 用例只断言 /oauth/grants 页自己的标题 · 已修 9e63bbbd（复跑同一改坏法变红）
- [建议] fa6aae97 的测试只钉住 `webRoute`，没钉住 `packages/server/src/http.ts` 的 `webFeatures` 从配置推出开关的几行。 · 证据：`consent` 改成 `!!web?.interactiveDemo`，整套单元测试全绿，而 /oauth/grants 仍回 200，内容安全策略和 no-store 两个响应头消失，日志路由标签变成 unmatched · 已修 9e63bbbd（`consent` 跟着 interactive 走或写成 `false` 都变红）。`interactive` 几行没有补单元测试，读代码判断由 pg 用例「验收 13: 来源错误只对演示入口提示恢复」守，该用例在 fa6aae97 上通过，没有用改坏法实测
- [建议] `interactiveReviewer` 不拒绝配了 `authorizationServer` 的配置。 · 证据：在合法配置里加 `oauth.authorizationServer`，函数没有抛错 · 不修：只算建议，本机生成的配置不会带它，两个功能同开的探针也正常
- [建议] `tests/browser/helpers.ts` 的 `login` 合并后有两段都在展开集成令牌登录。 · 证据：`tokenLogin` 一段和 `form.isVisible()` 一段相邻，前一段展开后，后一段不会再点 · 不修：只算建议，不影响结果

既有问题：

- /oauth 各页的响应头在 `main` 上就没有测试守着。f696ea08 上把 `consent` 写死成 `false`，6 个相关单元测试文件 55 项全绿。9e63bbbd 补了 /oauth/grants 和 /oauth/authorize 两页。
- 各 log.md 里未撤销的突变有 14 条，原文不是正好出现一次，两个父提交上次数相同：feishu-approval 的 M87、M104、M105、M106，morning-brief 的 M5、M30、M64，systems-config 的 M2、M6、M17、M21、M29、M41、M58。interactive-demo 的 16 条和 mcp-consent 未撤销的 27 条都正好一次。
- `docs/README.md` 和重新生成的结果不一致，两个父提交上就如此。

单点核对：9e63bbbd · 看了 mcp-consent-flow.test.ts 新增的一条（响应头和导航入口，三种改坏法都变红）、log.md 的实施记录、plan.md 的当前、步骤和交接；test:pg 192 项、test:oauth 28 项、test:browser 18 项与本机报告一致，pnpm check 的项数没有报告可核 · 通过

## 实施 · 2026-12-24 · 旧代码验证

- PR yiongq/mortise#67 首次 Actions 51506608850 的 red-on-base 失败，报「测试进程异常」，其余七项通过。原因是新加的「每个可选功能只认自己的页面」按新参数写法调用 `webRoute`，旧代码的类型对不上，类型检查抛出两条未处理错误。
- 改成不绑参数类型后，在旧代码的独立副本上跑整套单测，没有未处理错误，这条由断言判失败。没改产品代码、门禁和断言。

单点核对：b87d334c · 看了 web-routes.test.ts 改用命名空间导入取 `webRoute`（断言一字未动，对调 consent 和 interactive、去掉三个开关中任一个的判断，共四种改坏法都变红）和 log.md 的实施记录（失败的运行、七项通过和两条类型错误属实；旧代码 f696ea08 上只重跑了这个测试文件，类型不再报错，由断言判失败，整套单测没有重跑） · 通过

## 验收 · 2026-12-24

- 现场 · 8b3c2e61 · 本机 Docker 与内置浏览器，全新合成数据。登录和三次决定由 owner 点，发起、重试、核对数据库和清理由 agent 做。留存在本机 live-8b3c2e61/：启动和清理输出、每步的截图、数据库快照、离线报告。没有录像。
- 验收 1、2：启动输出有阶段、入口、账号、密码文件位置和清理命令，密码文件权限是仅本人可读写。owner 登录后列表有 WO-1001、WO-1002 两张待批，业务表 0 行。
- 验收 15：发起 WO-1003，owner 批准后写入 1 行。重试一次，页面显示 `replayed`，仍是 1 行，时间线四步，对应审计 3、4、5、7（6 是投递记录，页面不列）。
- 验收 3、4、5：owner 批准 WO-1001，业务表新增对应一行，审计为申请、批准、写入。拒绝 WO-1002，没有写入，审计止于拒绝。待批清空后两张单都能重新打开，页面和数据库一致。
- 验收 11：按终端打印的命令清理。前后对比容器、卷和网络，只少了本轮的，临时目录已删，两个端口已释放。这次没有重开第二轮。
- 验收 14：清理后单独跑 `pnpm demo:report` 通过，离线报告是首次 ok、重试 replayed、实际 1 行、验签到第 6 条，没有残留。
- 验收 12：owner 走完登录、一批一拒和回看。打开密码文件的命令由 agent 给出，不是 owner 自己从 README 找的。
- 没有现场演示、只有自动测试的：验收 6 到 10、13、16、17，以及验收 15 的拒绝分支。
- 结论：待 owner 逐项确认。规格仍为 ready。
- owner 逐项判断：先回「确认，改 implemented」，没点名规格。再用选择题列明走过的是验收 1 到 5、11、12、14、15，没走的是 6 到 10、13、16、17 和拒绝练习单，owner 选「走过的都通过，没走的以自动测试为准，interactive-demo 改 implemented」。

## 实施 · 2026-12-24 · 收尾

- 改成 implemented 时检查要求每条验收在 CI 的报告里有通过的用例，验收 1 原来只有浏览器测试，CI 不跑那套。7fa60202 补一条单元测试，用替身代替 Docker 和登录服务，跑完整个启动命令，核对输出、文件权限和不含密码。把密码打进输出、把密码文件改成 0644、去掉最后的清理命令，三种改坏法都变红。容器日志和登录页仍由浏览器测试守着。
- 合并评审记的既有问题「14 条未撤销突变的原文不是正好一次」挪进总参考「以后再说」，「`docs/README.md` 和生成结果不一致」已重新生成。

## 评审 · 2026-12-24 · 审过 9637129b

结论：通过    评审：收尾 PR，单个新上下文的子 agent（Opus 5.6），只看 8b3c2e61..9637129b，读完整 diff、spec、plan、decisions 和本机 live-8b3c2e61/。逐号核对验收 1 到 17，数据库快照、截图、清理前后对比和离线报告与「验收 · 2026-12-24」的数字一致。owner 两句原话由派评审的会话提供，评审没看到原对话，只核对了写法、点名和 log 与页头一致。整号没走的 6 到 10、13、16、17，owner 是在列明清单后点名接受以自动测试为准的，按已定算。没有夹带：7fa60202 补的单元测试和矩阵改动是状态检查要的，没动产品代码。没跑 pnpm check、test:pg、test:oauth、test:browser，没查 CI，是否全绿以 yiongq/mortise#67 当前提交的 CI 和本机报告为准；未开自动合并：改了浏览器测试配置，由 owner 合
突变：不登记新的。在独立拷贝里只跑 interactive-launch.test.ts。「收尾」一节说的三种改坏法和 M1 都变红，另试的密码取错账号、把 Casdoor 管理员密码打到 stderr、密码文件提示指向整份账号表也变红。去掉 `setup.mjs` 里给目录的 `chmodSync` 存活，是等价改动，`mkdtempSync` 建的目录本来就是 0700。去掉 `checkEmptyDemo`、不起 tsa、serve、worker 两种也存活，因为替身 Docker 对这些命令都算成功，这部分要靠浏览器测试，log 没有说这条单元测试能守。放到旧代码 f696ea08 上由断言判失败，没有未处理错误
发现：
- [major] 走查没有录像，记录只写了「没有录像」，没写原因，也没请 owner 认可。定级照 drop-biz-prefix 收尾评审对走查形式不合规的先例 · 证据：docs/spec-driven-dev.md 细则第 2 条「两种形式都全程录制真实操作」「界面留可回放记录」；live-8b3c2e61/ 里界面部分只有 9 张截图，没有 WO-1001、WO-1002 决定前的详情页 · 交 owner
- [major] 验收 12 里「初次试用者按 README 能找到密码」没有走到，却随 12 一起记成通过。这条是（人工），没有自动测试可以代替，「没走的以自动测试为准」盖不住它 · 证据：spec 验收 12 原文；验收矩阵 12 只有「你用」；「验收 · 2026-12-24」写明打开密码文件的命令由 agent 给出。README.zh-CN.md「在浏览器里自己审批」第 1 步确实写了去哪找 · 交 owner
- [建议] 「没有现场演示」只按整号列，验收 1、11、14 里没走的部分没写全：1 的容器日志和响应不含密码，11 的端口冲突、中断和清理失败，14 的普通自动演示不出报告。密码文件权限和端口已释放两句也没有留下输出 · 证据：start.log、down.log、report.log 和前后对比里都没有这些内容；这几部分有点名的自动测试 · 不修：只算建议，这一行就是补充
- [建议] 新测试注释说「失败时不把密码打进测试输出」，只在前面的断言都通过时成立。泄露和提示缺失同时发生，`toContain` 会先失败并打印整段 stdout。把查密码的断言挪到最前就能避免 · 证据：把 `Username: mgr-a` 一行改成打印密码文件内容，失败输出里出现了那串密码 · 不修：只算建议，密码是一次性合成值，目录随测试删除
- [建议] 总参考阶段表阶段 1 的「状态」一格没补 `interactive-demo：implemented`，下面的「当前阶段的 spec」表里有这份。照规则应在这个 PR 里补。同一格还缺 approval-decision-channel、write-row-check，drop-biz-prefix 收尾评审没把这种缺漏计入结论，这里照办 · 证据：docs/spec-driven-dev.md「怎么维护阶段表」「spec 的状态变了，同一个 PR 里改这一格」；`docs/architecture/master-reference.md` 阶段 1 一行没有 interactive-demo · 已修 4d8796b5（三份一起补上）
- [建议] 审过 fa6aae97 那条里两条「不修」的建议（`interactiveReviewer` 不拒绝 `authorizationServer`、`tests/browser/helpers.ts` 重复展开登录）只留在本文件，没进「以后再说」；plan 里「评审超过三轮」的提醒也随这次改写删了，spec-check 仍在警 · 证据：细则第 8 条「建议级和既有问题进「以后再说」」，总参考里搜不到这两条 · 已修 4d8796b5（两条建议进了「以后再说」；超过三轮的提醒留在 spec-check 的警告里，不再写进 plan）
既有问题的去处：14 条突变用只读脚本核对过，541 个突变块里 21 条原文不是正好一次，7 条已撤销，剩下 14 条的编号与总参考一致。`docs/README.md` 重新生成后没有差异。/oauth 响应头一条已由 9e63bbbd 补测试，算已定。spec 开放问题和 plan 的 Open 都是（无）

owner 回复：全部 · 「两处都接受现状，继续推送合并 #67」（2026-12-24 对话。问的是没有录像、验收 12 没验证新用户只看 README 找密码这两处。录像缺失的原因是内置浏览器只能留截图；验收 12 的这一部分按没有验证接受，不算走过。）

单点核对：b4dc3fd1（连同 4d8796b5、05f8ece3） · 看了 9637129b..b4dc3fd1 的全部差异：只有总参考（阶段 1「状态」补三份、「以后再说」加一行）、本文件、plan.md 和重新生成的 `docs/README.md`。三份页头都是 implemented；评审记录和原稿比只改了两条建议的处置，提交号和内容属实；「owner 回复」让两条「交 owner」不再列出，验收 12 没走的部分没有写成走过。owner 原话由派核对的会话提供，没有独立核实 · 通过
