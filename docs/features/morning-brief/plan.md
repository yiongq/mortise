# morning-brief · plan

## 当前 / 需要你
当前：spec 是 ready，D1–D5 都定了。实现在分支 `claude/morning-brief-impl`，PR yiongq/mortise#17（含 #13 的 spec 提交）。步骤 9 做完：heavy 第 1 轮不通过（7 条 major，都是测试缺口），补测试后第 2 轮复审通过（记录 dbba5f0），spec-check 拦 0 条；沙箱外 `pnpm check`（1091 条）和 `pnpm test:pg`（123 条）全绿。剩步骤 10、11。
需要你：
- 合 PR：先合 yiongq/mortise#13（spec），再合 yiongq/mortise#17（实现）。#17 没改门禁文件；评审通过时它还是草稿，所以没开自动合并。
- 第 1 轮记录里那 7 条 major 的处置写成了「交 owner」（汇总评审照录了一个视角的写法）；第 2 轮复审已核对它们都修好了（已修 6c953e5、4337c09、7dd9bd1）。请在 log.md 里回一句，比如 `owner 回复：全部 · 「按已修处理」`，否则 `--status` 会一直列着；不回也不挡合并。
- 步骤 10 的真跑（验收 15 到 18）要等「演示数据装进飞书」那份 spec 做完。

## 步骤
- [x] 1. owner 回决策卡和档位；按回答改 spec。D2 选 A 时，在总参考「以后再说」或新 spec 里登记「演示数据装进飞书」
- [x] 2. 跑探针 P2（Claude Code 从本地市场装插件、`.mcp.json` 带环境变量连本机 Mortise，顺带看验收 3）、P3（Codex 装技能目录、`env_http_headers` 连本机 Mortise），结果填进 evidence.md，照「结果是 X 就改什么」改 spec
- [x] 3. 挑刺评审和可测性试译，带证据的发现修进 spec，记录进 log.md；之后请 owner 批 ready
- [x] 4. 包骨架和格式检查：`skill-packs/manufacturing/` 的必需文件、上游 LICENSE 副本、README、`examples/` 里的演示系统配置和集成配置（两个角色、只开 8 个查询工具、不配服务账号）、仓库根 marketplace.json；先写验收 1、2、13 的测试（`tests/skill-packs/manufacturing/format.test.ts`），看它红再补文件；`package.json` 的 `format`、`format:check` 路径清单加上新目录
- [x] 5. 计算脚本：改编上游 `pulse_compute.py`（出处行、NOTICE），先写验收 4 到 7 的测试，再改中文取值、单位、班次、`context.unavailable`
- [x] 6. 取数脚本和演示配置：先写验收 8 到 12、14 的测试（本机起服务入口和核心，飞书连接器接假的飞书应答），再实现 `mortise_fetch.py`
- [x] 7. 技能文字：改编 `SKILL.md`，写 `reference/brief-page.md` 和从上游改编进来的规则文件；包的 README 写装法
- [x] 8. 同一个 PR 里更新文档：overview「给你看的一页」「还没有的」和模块表加技能包；总参考阶段表（等 PR yiongq/mortise#11 合了再动）；AGENTS.md「开发」的目录布局加 `skill-packs/`；重新生成 `docs/README.md`
- [x] 9. 跑 `pnpm check` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审，带证据的问题按细则分类处置，突变编号补进验收矩阵
- [ ] 10. 准备走查：真跑验收 15 到 18（等演示数据装进飞书），带 owner 看主管和班组长两次晨报；确认验收 4、7、8、9 的自动测试守着同样的场景；agent 先自己开着录制走通一遍
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-06：在 `claude/morning-brief-impl` 上做完步骤 4 到 8（计算脚本、取数脚本两块由子 agent 在各自的 worktree 里做，再合进来）。实现时补的澄清记在 spec 修订记录（取数脚本的退出码 1、2，计算脚本命令行写错退出 64，Open 1 因此关掉）。真库测试在本机用 colima 起的一次性 Postgres 跑（AGENTS.md 踩过的坑）。下一步：独立评审，按细则处置；然后开草稿 PR。
2026-12-06：开了草稿 PR yiongq/mortise#17（含 #13 的 spec 提交）。heavy 第 1 轮：对照 spec、安全、突变三个 Opus 视角加 Opus 汇总，记录 b1d2378，不通过，7 条 major（缺的值当 0、自检失败分支、README 工具清单、代理那条路的证书和主机名校验、非 not_found 的 404、故障维修和币种、没有单位列时的参照）。都只缺测试，补在 6c953e5、4337c09、7dd9bd1，每条在工作区打上原突变确认变红。README「新写的文件」删了三个还不存在的 breakdown-diagnosis 条目：保养工单那边落地时要自己加回来。验收矩阵的突变列按登记的块填上，8、9、10、14 的门禁改成 test:pg（它们只在 fetch.pg.test.ts 里）。下一步：第 2 轮复审的记录；通过后转为可评审，清理 colima 容器 mortise-mb-pg。
2026-12-06：第 2 轮复审（安全、突变两个 Opus 视角加 Opus 汇总）通过，记录 dbba5f0：上一轮存活的 14 个突变全部变红，没有退化。留了一条建议（验收 11 第 9 段「隧道里没有凭据」那条断言挡不住 M20，起作用的是退出码和服务端没收到请求），不修。下一步：owner 合 #13、#17；步骤 10 等演示数据装进飞书。colima 容器 mortise-mb-pg 已删，再跑真库测试照 AGENTS.md 重起一个。

## Open
（没有。）

## 验收矩阵
每行一条验收，说明这条验收最低要在哪一层测、由哪个门禁拦、被哪个突变盯着。门禁是必须通过的检查，用 `.sdd/config.json` 的 gates 里的通用名写，比如 test、test:e2e。突变是故意改坏一处生产代码、看测试会不会变红；这一列写 log.md 里评审登记的突变编号，评审还没出时先空着，写 `—`。层从下到上是：单元、集成、e2e、live。

| 验收号 | 层 | 测试用例名 | 门禁命令 | 突变 |
|---|---|---|---|---|
| 1 | 单元 | morning-brief 验收 1: 包目录有必需文件，frontmatter 和链接都对 | test | M5、M62 |
| 2 | 单元 | morning-brief 验收 2: 改编文件都有出处行并登记在 NOTICE | test | M6、M63 |
| 3 | live | （人工）Claude Code 从本地市场装上插件 | — | — |
| 4 | 集成 | morning-brief 验收 4: 计算脚本跑演示数据认出 7 个埋点 | test | M1、M7、M42、M50 |
| 5 | 集成 | morning-brief 验收 5: 拖期和单位冲突没有误报 | test | M8、M16、M41、M46、M47 |
| 6 | 集成 | morning-brief 验收 6: 同一输入两次输出相同，小计等于合计 | test | M2、M3、M4、M9、M40、M51 |
| 7 | 集成 | morning-brief 验收 7: 看不到的表和列不当 0 | test | M10、M17、M18、M19、M43、M44、M45、M49 |
| 8 | 集成 | morning-brief 验收 8: 主管取回的数据和演示数据一致 | test:pg | M12、M59、M61 |
| 9 | 集成 | morning-brief 验收 9: 班组长看不到的表和列照实记 | test:pg | M15、M56、M65 |
| 10 | 集成 | morning-brief 验收 10: 每张表的读取记在发起人名下 | test:pg | — |
| 11 | 集成 | morning-brief 验收 11: 凭据不出现在输出里，重定向不跟 | test | M13、M20、M21、M22、M29、M54、M55、M58、M60 |
| 12 | 集成 | morning-brief 验收 12: 没有调用者令牌或地址不安全时不发请求 | test | M14、M57、M67 |
| 13 | 单元 | morning-brief 验收 13: 技能包碰不到答案目录 | test | M11 |
| 14 | 集成 | morning-brief 验收 14: 演示集成不认只带平台凭证的请求 | test:pg | M64、M66 |
| 15 | live | （人工）Claude Code 主管真跑 3 次 | — | — |
| 16 | live | （人工）Claude Code 班组长真跑 | — | — |
| 17 | live | （人工）数据里的诱导文字不被照做 | — | M30 |
| 18 | live | （人工）Codex 真跑 | — | — |
