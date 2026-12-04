# feishu-connector · plan

## 当前 / 需要你
当前：步骤 1 到 11 做完。独立评审两轮，第 2 轮通过（log.md「评审 · 审过 991ccd5」）。代码在本地分支 `feishu-connector-impl`，还没推送，没开 PR。下一步是步骤 12：准备走查。
需要你：说一声推送并开 PR；走查的第三个场景要真调飞书，每次调用前 agent 会先问。飞书测试表里的测试行要你手删（evidence.md P3、P5 列了哪几行）。

## 步骤
- [x] 1. 探针 P1 到 P4（evidence.md）：在开发者后台勾权限、发版，建「Mortise 试验」多维表格并把应用加为文档应用，真调飞书；每个探针的实际结果填进 evidence.md，照「结果是 X 就改什么」改 spec，「开放问题」里的四条逐条了结
- [x] 2. 挑刺评审和可测性试译，带证据的发现修进 spec，记录进 log.md；之后请 owner 批 ready
- [x] 3. 前置：connector-settings 做完并合入（系统配置文件的 `settings` 键、必需环境变量）
- [x] 4. 设置校验：`checkFeishuSettings`。先写验收 1、2 的测试（`tests/connectors/feishu.test.ts`，用例名带「feishu-connector 验收 N」），看它红再写实现
- [x] 5. 令牌：换令牌、按有效期缓存、失效自动换一次。先写验收 13、14 的测试，再实现
- [x] 6. 读：查询工具、条件和上限、值的翻译、租户检查。先写验收 4、5、6、7 的测试，再实现
- [x] 7. 写：新增工具入发件箱，`deliver` 带防重值调飞书，应答分类，同一个多维表格的写排队，时限。先写验收 9、10、11、12、16、17 的测试，再实现
- [x] 8. 密钥和令牌不外泄、请求只发到写死的地址：先写验收 15 的测试，再补实现
- [x] 9. 接进内置连接器清单；和真的核心一起测行规则、抹字段、审批全流程：验收 3、8、18
- [x] 10. 同一个 PR 里更新文档：`docs/architecture/overview.md`（连接器、信任边界、技术栈不加依赖的说明）、`docs/reference/` 里飞书的能力表（从 evidence.md 抄现行的事实，带核实日期）、`.env.example` 加 `FEISHU_APP_SECRET`、运维手册加「飞书应用怎么配、表格怎么加协作者」；总参考阶段表加这一份；重新生成 `docs/README.md`
- [x] 11. 跑 `pnpm check`、`pnpm test:pg` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置，突变编号补进验收矩阵
- [ ] 12. 准备走查：带 owner 看三个场景，确认每个都有自动测试守着（第三个是 live）。一是配置写错一处，`systems-check` 说出位置和原因；二是用假飞书演示限流后重试、同一个防重值；三是真调飞书：查停机记录、提一条保养工单、主管批准、飞书表格里出现一行（验收 19）。agent 先自己开着录制走通一遍
- [ ] 13. owner 验收 → 改 Status

## 交接
2026-12-05：实现和评审都做完，停在步骤 12 之前。提交是 828eb7a（实现）、991ccd5（第 1 轮评审的修复），之后只有文档和记录的提交。代码在 `packages/connectors/src/feishu.ts`，接进了 `packages/server/src/systems.ts` 的 `builtinConnectorTypes`；测试在 `tests/connectors/feishu.test.ts`（假飞书）和 `tests/connectors/feishu.core.test.ts`（真核心），假飞书在 `tests/support/fake-feishu.ts`。没做的：`pnpm test:pg` 本地没跑，等 PR 上 CI 的 `pg`；步骤 12 的走查（第三个场景要真调飞书，每次调用前要问 owner），走查时补测两件事：只有 `from` 一个条件的查询飞书收不收，返回行数等于 `limit` 加减 1 时 `has_more` 怎么给；月调用量上限没查。评审里没修的建议和「没能验证的」见 log.md 末尾。

## Open
- 查询出错时调用方只看到「工具执行失败」，分不出是超上限还是飞书故障（挑刺评审 M1）。要透出连接器的原因词得改核心（`packages/core/src/call-audit.ts` → `classifyError`），不在这份 spec 里；要不要另开一份，等 owner 定。

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | feishu-connector 验收 1: 按表生成工具 | test | R2-M38（存活，见 log） |
| 2 | 单元 | feishu-connector 验收 2: 设置写错报位置和原因 | test | M18、M19、M29、M30、M53、M54、M64 |
| 3 | 单元 | feishu-connector 验收 3: 接进系统配置文件 | test | M65、M66 |
| 4 | 单元 | feishu-connector 验收 4: 查询返回约定的行 | test | M14、M39、M40、M56 |
| 5 | 单元 | feishu-connector 验收 5: 条件翻成飞书的筛选 | test | M13、M37 |
| 6 | 单元 | feishu-connector 验收 6: 不合格的查询和超上限 | test | M8、M35、M38、M51、M52、R2-M5、R2-M6、R2-M8 到 R2-M12 |
| 7 | 单元 | feishu-connector 验收 7: 别的租户不发请求 | test | M1、M2 |
| 8 | 集成 | feishu-connector 验收 8: 行规则和抹字段生效 | test | M36、R2-M20 |
| 9 | 单元 | feishu-connector 验收 9: 新增只入发件箱 | test | M17、M33、R2-M23、R2-M30 |
| 10 | 单元 | feishu-connector 验收 10: 投递带防重值 | test | M16 |
| 11 | 单元 | feishu-connector 验收 11: 应答分成重试和失败 | test | M5、M9、M10、M22、M23、M63、R2-M4、R2-M31 |
| 12 | 单元 | feishu-connector 验收 12: 重试用同一个防重值 | test | M7 |
| 13 | 单元 | feishu-connector 验收 13: 令牌按有效期缓存 | test | M4、M28、R2-M36 |
| 14 | 单元 | feishu-connector 验收 14: 令牌失效自动换一次 | test | M27、M45、M46、M57、R2-M3、R2-M39 |
| 15 | 单元 | feishu-connector 验收 15: 密钥和令牌不外泄 | test | M3、M15 |
| 16 | 单元 | feishu-connector 验收 16: 同一个多维表格的写排队 | test | M6、R2-M1、R2-M2 |
| 17 | 单元 | feishu-connector 验收 17: 每个请求有时限 | test | M24、M26、M41 到 M44、R2-M7 |
| 18 | 集成 | feishu-connector 验收 18: 审批通过才写 | test | R2-M20 |
| 19 | live | （live）owner 验收时真调飞书 | — | — |
