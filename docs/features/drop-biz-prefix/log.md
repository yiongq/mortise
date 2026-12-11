# drop-biz-prefix · log

## 挑刺评审 · 2026-12-12 · 审过 b8064e89
评审：新上下文的子 agent（Opus），没参与起草，只读本目录四个文件、00 的「接口」、AGENTS.md、docs/spec-driven-dev.md 和相关代码、测试、演示脚本、CI 配置。角度：安全（权限会不会变宽）、完整性（对照表和白名单漏了什么）、测试（会不会测空）、流程。跑过 `python3 .sdd/spec-check.py --base e3f9f3d6`：拦 0。
结论：15 条，2 条流程 blocker、6 条 major、7 条建议，全部修进 spec 或 plan，没有要 owner 另定的。
突变：无（审 spec）
- [blocker] `Changes:` 页头没写改法（增补还是替换），细则要求写；spec-check 只在写了「替换」时才查模块，所以没拦 · 证据：`docs/spec-driven-dev.md`「页头」；`.sdd/spec-check.py` → `chk_pairs` · 依据：违反成文规则 · 已修：改成 `Changes: 00-baseline §接口（增补）`，正文加「对 00 的增补」一节，写明 00 里哪几节的旧名按对照表读、名字以外不变；decisions.md 的自定那一行跟着改
- [blocker] plan 的「当前 / 需要你」还停在「等 owner 定卡」，步骤 1 已打勾 · 证据：plan.md · 依据：AGENTS.md 核心块第 2 条 · 已修：重写「当前 / 需要你」和「交接」
- [major] 白名单和验收自相矛盾：测「旧名被拒」、迁移运行器认旧库、运维手册写清理步骤都得写旧名，却都不在白名单里，守卫按定义必红，实现时只能临场把整个 `tests/` 放过 · 证据：验收 4、5、6、8 与原白名单；`tests/server/oauth-token.test.ts` 里「typ 是调用者令牌的」那条会继续用旧头而守卫不报 · 已修：「接口」第 3 节：旧名只写在 `packages/core/src/legacy-names.ts`，其余地方（含测试）从这里取；守卫按「整份放过的路径 + 每个文件允许的字面量」判，写明判法；现有测试的旧名一律换新名；运维手册不直接写旧名
- [major] 验收 2 的快照维度不够：表的行级安全开关和强制、表属主、模式授权、角色属性、库上 PUBLIC 的 TEMP、演示 `install.sql` 的策略都不在里面 · 证据：删掉 0001 里 `ENABLE ROW LEVEL SECURITY` 那句或给 worker 多授 `CREATE ON SCHEMA`，原验收 2 仍绿 · 已修：验收 2 逐项列全；定级表 blocker 行加上行级安全开关和角色属性
- [major] 无法核实快照真是改名前拍的：plan 让人手工换好名再提交 · 证据：plan 原步骤 4 · 已修：原样快照（名字不换）在旧代码上单独一笔提交到 `tests/fixtures/drop-biz-prefix/`，测试里照对照表换名后比；评审在那笔提交上重拍，要一致；定级表 blocker 加「快照不是改名前原样拍的」
- [major] 角色是整个实例共有的，只删库会留下 `biz_*` 角色，规矩 1 不成立、运行器只查模式也不报；E6 说「只有选 C 用得上」不对 · 证据：`packages/core/sql/bootstrap-roles.sql` 是无条件 `CREATE ROLE`；E6 · 已修：规矩 1、验收 1 改成「实例里没有旧角色」；迁移运行器也查旧角色；「迁移和回退」写清删卷或 `DROP OWNED BY` 再 `DROP ROLE`；E6 改写
- [major] 计划在 feishu-approval 的 log 追加「撤销突变」，会让那份 spec 成为实现 PR 的主角，CI 要求那份新增评审记录并重放它 60 多条突变 · 证据：`.sdd/spec-check.py` → `classify_specs`、`chk_review`、`mode_mutants` · 已修：实现 PR 不碰那份 log；真要撤销另开只改文档的 PR；「代价」一条和 plan 步骤 7 跟着改
- [major] 改名命中最多的 `tests/server/casdoor.oauth.test.ts` 和逐个查 `__Host-` Cookie 的 `tests/browser/security.spec.ts` 只在 `test:oauth`、`test:browser` 里跑，CI 和 plan 都不跑 · 证据：`.github/workflows/ci.yml` · 已修：plan 步骤 7 加这两个门禁（要起 Casdoor 和浏览器，先问 owner）；「代价」加一条
- [建议] 验收 8 的判定条件和先后没写清：沿用旧连接串会先报「角色不对」，只删库留角色会放行 · 证据：`packages/core/src/migrate.ts` → `migrate` 第一步查 `current_user` · 已修：「接口」第 4 节写明在查当前角色之前先查（模式或旧角色），验收 8 拆成三种情形
- [建议] 原验收 7（固定事件的哈希不变）测不出改名的影响，旧代码上必然相等，和「先写红测试」矛盾 · 证据：`packages/core/src/audit-chain.ts` 的哈希只吃事件、序号和前一个哈希 · 已修：改成用改名前原样导出的文件，只换第一行后新代码校验通过、不换校验失败
- [建议] 验收 10 的判法没写清（字符串全仓放行还是只在某文件、整行跳过还是删掉字面量再搜） · 证据：同一行 `biz_type` 和 `biz_app` 并存时整行跳过会漏拦 · 已修：「接口」第 3 节写明判法；验收 10 写成纯函数，用三组合成输入测
- [建议] 验收 5 的属性漏了 `HttpOnly`、`SameSite=Lax` · 证据：`packages/server/src/web-security.ts` → `setWebCookie` · 已修：规矩和验收 5 写全属性串
- [建议] 对照表「临时目录前缀」一行含糊，漏了演示运行目录前缀（三处正则要一致）、测试证书名、浏览器测试的受众 · 证据：`packages/server/demo/setup.mjs`、`verify.mjs`、`compose-command.mjs` 里的 `biz-02a-demo-`；`packages/core/test/tsa.ts` · 已修：对照表逐个列出
- [建议] 白名单整份放过还在用的 master-reference.md，`docs/features/**` 也放得太宽 · 证据：「以后再说」里有写旧名的条目 · 已修：master-reference.md 不整份放过，收尾 PR 改掉；`docs/features/**` 只放过 log、evidence、decisions、plan、research、附件和已冻结的 spec.md
- [建议] 测试辅助和共用测试库没写进「怎么改」：旧代码测试留下的 `biz` 模式会让新运行器在每个真库测试里停下 · 证据：`packages/core/test/postgres.ts` → `installForTest`；`scripts/pg-test-up.sh` 的容器在分支间共用 · 已修：「接口」第 4 节写明 `installForTest` 也清旧模式和旧角色
