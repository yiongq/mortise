# morning-brief · plan

## 当前 / 需要你
当前：spec 是 draft。探针 P1 做完了；挑刺评审（2 blocker、15 major 全修）、可测性试译、复审都过了，记在 log.md。P2、P3 等 owner 回卡后跑（要 owner 在场）。
需要你：
1. 确认档位：建议 heavy（取数脚本碰调用者凭据，客户端行为要先实测）；D1 不选 A 就降 standard。
2. 回 decisions.md 的 4 张卡。D1（计算脚本怎么拿数据）、D4（技能包格式）选错难退，各回一行，比如「D1=A」；D2 请顺带确认「保养工单已选导进飞书」。agent 自定的 10 项一并看。
3. 读 spec 开头「给你看的一页」，确认「怎么算做完」写对了。卡定了、P2/P3 跑完以后，再回一句「morning-brief 改 ready」。

## 步骤
- [ ] 1. owner 回决策卡和档位；按回答改 spec。D2 选 A 时，在总参考「以后再说」或新 spec 里登记「演示数据装进飞书」
- [ ] 2. 跑探针 P2（Claude Code 从本地市场装插件、`.mcp.json` 带环境变量连本机 Mortise，顺带看验收 3）、P3（Codex 装技能目录、`env_http_headers` 连本机 Mortise），结果填进 evidence.md，照「结果是 X 就改什么」改 spec
- [ ] 3. 挑刺评审和可测性试译，带证据的发现修进 spec，记录进 log.md；之后请 owner 批 ready
- [ ] 4. 包骨架和格式检查：`skill-packs/manufacturing/` 的必需文件、上游 LICENSE 副本、README、`examples/` 里的演示系统配置和集成配置（两个角色、只开 8 个查询工具、不配服务账号）、仓库根 marketplace.json；先写验收 1、2、13 的测试（`tests/skill-packs/manufacturing/format.test.ts`），看它红再补文件；`package.json` 的 `format`、`format:check` 路径清单加上新目录
- [ ] 5. 计算脚本：改编上游 `pulse_compute.py`（出处行、NOTICE），先写验收 4 到 7 的测试，再改中文取值、单位、班次、`context.unavailable`
- [ ] 6. 取数脚本和演示配置：先写验收 8 到 12、14 的测试（本机起服务入口和核心，飞书连接器接假的飞书应答），再实现 `mortise_fetch.py`
- [ ] 7. 技能文字：改编 `SKILL.md`，写 `reference/brief-page.md` 和从上游改编进来的规则文件；包的 README 写装法
- [ ] 8. 同一个 PR 里更新文档：overview「给你看的一页」「还没有的」和模块表加技能包；总参考阶段表（等 PR yiongq/mortise#11 合了再动）；AGENTS.md「开发」的目录布局加 `skill-packs/`；重新生成 `docs/README.md`
- [ ] 9. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置，突变编号补进验收矩阵
- [ ] 10. 准备走查：真跑验收 15 到 18（等演示数据装进飞书），带 owner 看主管和班组长两次晨报；确认验收 4、7、8、9 的自动测试守着同样的场景；agent 先自己开着录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-06：起草了 spec、decisions.md、evidence.md（E1–E8、P1–P3）、log.md 和 `research/`（探针 P1 的记录、客户端安装调研和对抗核查）。挑刺评审、可测性试译、复审和两次单点核对都做完，最后审过 43f9c84。没写代码。保养工单会话已按这份的格式对齐（共享笔记 `morning-brief-answers-to-maintenance-workorder.md`）。总参考「当前阶段的 spec」表没加这一行（PR yiongq/mortise#11 在加）。下一步：等 owner 回卡和档位，再跑 P2、P3。

## Open
1. 计算脚本自检不过的退出码 2 和 Python 参数错的退出码相同（复审建议）：实施改编 `pulse_compute.py` 时看要不要换成专用退出码，换了就在修订记录里记一行。
2. 保养工单会话提议（2026-12-06）：示例配置里的 `supervisor` 加 `approver: true`（保养工单的工单要它审批），晨报不受影响；另加的 `technician` 角色和保养工单自己的集成归那份 spec。owner 回卡后改 spec 时写进 decisions.md 的角色那一行。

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
