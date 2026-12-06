# morning-brief · plan

## 当前 / 需要你
当前：spec 是 ready，D1–D5 都定了。实现在分支 `claude/morning-brief-impl`：技能包骨架和格式检查、计算脚本、取数脚本和演示配置、技能文字和 README、文档都做完，技能包测试全绿（单元 21 个、真库 4 个），`pnpm test` 全绿。正在做步骤 9 的独立评审。
需要你：没有。步骤 10 的真跑（验收 15 到 18）要等演示数据装进飞书（另一份 spec）。

## 步骤
- [x] 1. owner 回决策卡和档位；按回答改 spec。D2 选 A 时，在总参考「以后再说」或新 spec 里登记「演示数据装进飞书」
- [x] 2. 跑探针 P2（Claude Code 从本地市场装插件、`.mcp.json` 带环境变量连本机 Mortise，顺带看验收 3）、P3（Codex 装技能目录、`env_http_headers` 连本机 Mortise），结果填进 evidence.md，照「结果是 X 就改什么」改 spec
- [x] 3. 挑刺评审和可测性试译，带证据的发现修进 spec，记录进 log.md；之后请 owner 批 ready
- [x] 4. 包骨架和格式检查：`skill-packs/manufacturing/` 的必需文件、上游 LICENSE 副本、README、`examples/` 里的演示系统配置和集成配置（两个角色、只开 8 个查询工具、不配服务账号）、仓库根 marketplace.json；先写验收 1、2、13 的测试（`tests/skill-packs/manufacturing/format.test.ts`），看它红再补文件；`package.json` 的 `format`、`format:check` 路径清单加上新目录
- [x] 5. 计算脚本：改编上游 `pulse_compute.py`（出处行、NOTICE），先写验收 4 到 7 的测试，再改中文取值、单位、班次、`context.unavailable`
- [x] 6. 取数脚本和演示配置：先写验收 8 到 12、14 的测试（本机起服务入口和核心，飞书连接器接假的飞书应答），再实现 `mortise_fetch.py`
- [x] 7. 技能文字：改编 `SKILL.md`，写 `reference/brief-page.md` 和从上游改编进来的规则文件；包的 README 写装法
- [x] 8. 同一个 PR 里更新文档：overview「给你看的一页」「还没有的」和模块表加技能包；总参考阶段表（等 PR yiongq/mortise#11 合了再动）；AGENTS.md「开发」的目录布局加 `skill-packs/`；重新生成 `docs/README.md`
- [ ] 9. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置，突变编号补进验收矩阵
- [ ] 10. 准备走查：真跑验收 15 到 18（等演示数据装进飞书），带 owner 看主管和班组长两次晨报；确认验收 4、7、8、9 的自动测试守着同样的场景；agent 先自己开着录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-06：在 `claude/morning-brief-impl` 上做完步骤 4 到 8（计算脚本、取数脚本两块由子 agent 在各自的 worktree 里做，再合进来）。实现时补的澄清记在 spec 修订记录（取数脚本的退出码 1、2，计算脚本命令行写错退出 64，Open 1 因此关掉）。真库测试在本机用 colima 起的一次性 Postgres 跑（AGENTS.md 踩过的坑）。下一步：独立评审，按细则处置；然后开草稿 PR。

## Open
（没有。）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | morning-brief 验收 1: 包目录有必需文件，frontmatter 和链接都对 | test | — |
| 2 | 单元 | morning-brief 验收 2: 改编文件都有出处行并登记在 NOTICE | test | — |
| 3 | live | （人工）Claude Code 从本地市场装上插件 | — | — |
| 4 | 集成 | morning-brief 验收 4: 计算脚本跑演示数据认出 7 个埋点 | test | — |
| 5 | 集成 | morning-brief 验收 5: 拖期和单位冲突没有误报 | test | — |
| 6 | 集成 | morning-brief 验收 6: 同一输入两次输出相同，小计等于合计 | test | — |
| 7 | 集成 | morning-brief 验收 7: 看不到的表和列不当 0 | test | — |
| 8 | 集成 | morning-brief 验收 8: 主管取回的数据和演示数据一致 | test | — |
| 9 | 集成 | morning-brief 验收 9: 班组长看不到的表和列照实记 | test | — |
| 10 | 集成 | morning-brief 验收 10: 每张表的读取记在发起人名下 | test | — |
| 11 | 集成 | morning-brief 验收 11: 凭据不出现在输出里，重定向不跟 | test | — |
| 12 | 集成 | morning-brief 验收 12: 没有调用者令牌或地址不安全时不发请求 | test | — |
| 13 | 单元 | morning-brief 验收 13: 技能包碰不到答案目录 | test | — |
| 14 | 集成 | morning-brief 验收 14: 演示集成不认只带平台凭证的请求 | test | — |
| 15 | live | （人工）Claude Code 主管真跑 3 次 | — | — |
| 16 | live | （人工）Claude Code 班组长真跑 | — | — |
| 17 | live | （人工）数据里的诱导文字不被照做 | — | — |
| 18 | live | （人工）Codex 真跑 | — | — |
