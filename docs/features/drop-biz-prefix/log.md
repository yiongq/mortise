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

## 可测性试译 · 2026-12-12 · 审过 57ecc561
试译：新上下文的子 agent（Sonnet），只读 spec.md。24 条，全部改了 spec 或写明理由，没有交 owner 的。
- 验收 1、规矩 1 · 9 张表没列名，`biz_` 怎么匹配 · 改了 spec：对照表列出 9 张表名（含 `schema_migrations`）；验收 1 写明用真库测试辅助建库、按字面前缀 `LIKE 'biz\_%'` 查
- 验收 2、规矩 2 · 快照格式、读法、比较方式、换名范围、哪个库、`schema_migrations` 算不算 · 改了 spec：JSON；用 `pg_catalog` 读；排序后当集合比；只换模式名、角色名和表达式里的 `biz.` 前缀；同一个测试库跑完建角色、迁移和演示 `install.sql`；`schema_migrations` 算
- 验收 2 · 「评审重拍」是流程动作不是验收 · 改了 spec：从验收里移到 plan 步骤 4
- 验收 3、规矩 3 · 「起来」怎么判、其余角色组合 · 改了 spec：照现有测试直接调 `assertDatabaseRole`；只有点名的一个角色通过，另外三个新角色和旧角色一律报角色不对。报错文字沿用现有的，不重新规定
- 验收 4、规矩 5 · 怎么签、「错误一样」比什么、错值范围 · 改了 spec：照现有调用者令牌测试的签法；比 HTTP 状态和错误码；错值列出旧头、大写、`x`、不带 `typ`。`typ` 和签名谁先查不规定：结果在外面看不出来
- 验收 5、规矩 6 · 怎么登录、属性串怎么比、哪些响应、旧名带哪几个、跳到哪 · 改了 spec：照现有网页路由测试（令牌登录、假的公司账号登录提供方）；名值之后逐字比 `Max-Age=<秒数>; Path=/; Secure; HttpOnly; SameSite=Lax`；含登出清 Cookie 的响应；三个旧名都带；请求 `/approvals`，303 跳 `/login?returnTo=…`
- 验收 6、规矩 7 · 导出入口、怎么改头、别的格式值 · 改了 spec：照现有导出测试；只换值其余字节不动；`biz-audit/1`、`mortise-audit/2`、缺键三种都按格式错误拒
- 验收 7、规矩 8 · 时间戳回执是旧名测试证书签的，新代码信任哪个根 · 改了 spec：夹具连同当时的审计公钥和时间戳根证书一起提交，证书里的旧名不换，校验用它们
- 验收 8、规矩 4 · 报错怎么和「角色不对」区分、「什么都不建」在哪看、场景怎么造、`mortise_app` 跑迁移 · 改了 spec：报错文字以 `Pre-rename database or roles found` 开头；比对前后 `pg_class` 对象清单；测试管理员建场景，三种情形写明库里有什么、实例里剩哪个能登录的旧角色、用谁连；没有旧库时 `mortise_app` 连报角色不对
- 验收 9 · 每步成功怎么判、新名在哪看 · 改了 spec：演示 verify 退出码 0；令牌 `aud`、库名；Casdoor 演示拿到的令牌范围和客户端。仍标（live）
- 验收 10、规矩 9 · 纯函数入参出参、文本文件怎么判、`Status` 从哪读、附件范围、测它的测试是哪些、字面量删法 · 改了 spec：入参「路径 + 内容」、出参「路径加行号」；git 认作文本的文件；读页头 `Status:` 行，缺、draft、ready 都不放过；`docs/features/**` 下除 spec.md 外全放过；测试文件按 `tests/**/feishu-approval*`；字面量区分大小写逐字匹配、换成空格再搜；验收 10 加 `Status: ready` 和大写两组输入
- 规矩 9 和验收 4 到 8 · `legacy-names.ts` 只写了一个常量名 · 改了 spec：列出五个导出名和形状

## 评审 · 2026-12-12 · 审过 38b02208
结论：不通过    评审：heavy 两个视角各新派一个子 agent，只读评审包：对照 spec（Opus）、安全（Opus）；汇总评审新派子 agent（Opus 5.5），只读评审包和两个视角的回复原文；没有反驳者核查。本轮作者还没交处置清单，各条处置照视角原文，写「待作者」的记成未处置。两个视角都没跑验收 9（live）、`test:oauth`、`test:browser` 和全量 `test:pg`；未开自动合并：还没有 PR，且结论不通过
突变：出了 45 个（对照 spec 29 个，M1–M30 不含 M19；安全 16 个，M50–M65），首跑存活 3 个：M14、M28（已登记，对应下面两条未处置的 major），M16（改的是测试代码，不登记，并入下面「读 git 文件列表那一层」那条）；其余 42 个被点名验收的测试、相关测试或建库那一步杀死。登记 44 块，原样追加在本记录后面，两边编号不重，没改号。其中 15 块门禁是 test:pg：总参考「以后再说」写着 CI 的 spec-check job 没有数据库、重放不了 test:pg 的突变，这份是第一份登记这种突变的 heavy，对照 spec 视角提请交 owner 定
发现：
- [major] 守卫多放过一个字面量 `drop-biz-prefix`。spec「接口」第 3 节「所有文件都允许的字面量」只列了 `biz-agent-kit`，`tests/support/legacy-name-guard.ts` → `EVERYWHERE` 却多放了 `` `drop-${OLD}-prefix` ``。结果是白名单外任何文件写 `drop-biz-prefix` 都不报，验收 10 和规矩「旧名只出现在第 3 节守卫允许的地方」按原文不成立，也属于问题 D。反过来按原文去掉它，当前仓库有 14 个文件报违规，说明 spec 本身自相矛盾；spec 的修订记录里没有这一条。对照 spec、安全两个视角都报，都定 major，依据定级表 major「守卫漏拦」那一行（安全视角：这个字面量藏不住真的旧标识符，所以是 major，不升 blocker） · 证据：（对照 spec）spec 第 3 节原文和 `EVERYWHERE` 那一行；实跑去掉这个字面量后，「当前仓库没有违规」变红，14 个文件报违规（总参考、deploy-tunnel、feishu-login、mcp-consent 的 spec、运维手册、点名验收的测试名等）。（安全）去掉这个字面量后，「当前仓库没有违规」报 33 条违规，分布在 14 个文件，其中有 `packages/core/src/migrate.ts`、`packages/core/test/postgres.ts`、`docs/ops/runbook.md`、`docs/architecture/master-reference.md`、三份 ready/draft 的 spec，可见现在的 spec 原文和仓库对不上 · 交 owner（对照 spec：这是放宽，要 owner 点名批；批了在第 3 节补上并记修订记录。安全：处置只能二选一，删掉（改掉这些引用），或交 owner（修订 spec 第 3 节））
- [major] 守卫对「飞书字段名只许在飞书审批文件里出现」的路径判断没被测住。依据定级表 major「守卫漏拦」（对照 spec） · 证据：存活突变 M14，把这一判断改成 `path.includes("feishu-approval")`，守卫测试仍然全绿；改后这三个真实文件里写 `biz_name`、`biz_type`、`@i18n@biz` 都不再报：`packages/server/src/feishu-approval.ts`、`packages/server/src/feishu-approval-config.ts`、`packages/server/src/cli/feishu-approval-setup.ts` · 未处置（视角原文：待作者：补一条用例，例如 `packages/server/src/feishu-approval.ts` 里出现 `biz_type` 要报违规）
- [major] 验收 8 要求「`db:migrate` 报错文字以 `Pre-rename database or roles found` 开头」，测试只调了 `migrate()` 函数，属于「只测了辅助函数」。表里没有对应的行，按底线（让一条验收不成立）定为 major（对照 spec） · 证据：存活突变 M28，把 `packages/core/src/cli/migrate.ts` 的 catch 改成只在有 SQLSTATE 时才打印；碰到旧库时 `db:migrate` 退出码仍是 1，但 stderr 是空的。改后全量单元测试、5 个迁移相关的真库测试文件、oxlint、tsc 都绿。退出码那一半有测：M11 被 `install.pg.test.ts` 杀掉 · 未处置（视角原文：待作者：给验收 8 加一条用 spawnSync 跑 `db:migrate` 的情形（a），断言 stderr 开头的文字和退出码）
- [major] 守卫读 git 文件列表的那一层（`tests/repo/legacy-name-guard.test.ts` → `trackedTextFiles`）是空心的：没有断言读到了哪些文件，只要它返回的不是文本文件，或者返回空，「当前仓库没有违规」照样是绿的；纯函数的合成输入测试只覆盖判断逻辑。对照 spec 定建议（改的是测试代码），安全定 major（问题 B，定级表「守卫漏拦」）；照定级表 major「守卫漏拦」那一行定 major，问题 B 的底线也是至少 major · 证据：（对照 spec）M16 把 `tests/repo/legacy-name-guard.test.ts` 里 `info!.startsWith("i/-text")` 取反，「当前仓库没有违规」仍绿；正向对照在现有代码上实跑过：`git add` 一个含 `biz_app` 的文件，这条用例会变红。（安全）在 38b02208 的临时 worktree 里，把这个文件里的 `if (info!.startsWith("i/-text")) return [];` 改成 `if (!info!.startsWith("i/-text")) return [];`，也就是只扫 git 认作二进制的文件；再跑 `pnpm exec vitest run --project unit tests/repo/legacy-name-guard.test.ts`，结果 6 passed · 未处置（对照 spec 原写「不修：只算建议」，是按建议定的级，定成 major 后不适用；安全：待作者处置）
- [建议] 运维手册「接飞书审批」的回退段是机械换名的，换完照做回不去：回退到没有 0003 的代码，就是改名前的代码，按 spec 第 5 节它读不了 `mortise` 库。依据定级表「建议：文档漏改」（对照 spec） · 无证据 · 不修：只算建议
- [建议] deploy-tunnel spec 新加的那行修订记录，最后一栏写的是「drop-biz-prefix 实现分支」，格式要求写提交号或 PR 号（对照 spec） · 无证据 · 不修：只算建议
- [建议] 守卫读 `Status:` 时取的是文件里第一行 `^Status:`，不限于页头。它多假设了一个前提：一份缺页头 `Status:` 行、正文里又写了这一行的 spec，这要专门构造才出得来（安全） · 证据：一份 spec.md 正文里有 `biz_app`、代码块里有一行 `Status: implemented`，调 `findLegacyNames` 返回 `[]`，被整份放过 · 无机器证据之外的影响 · 不修：只算建议

### 突变 M1 · drop-biz-prefix 验收 4 · 门禁 test
文件：packages/server/src/token.ts
原文：
```
      header.typ !== "mortise-actor+jwt" ||
```
改成：
```
      String(header.typ).toLowerCase() !== "mortise-actor+jwt" ||
```

### 突变 M2 · drop-biz-prefix 验收 4 · 门禁 test
文件：packages/server/src/token.ts
原文：
```
      header.typ !== "mortise-actor+jwt" ||
```
改成：
```
      !String(header.typ).endsWith("-actor+jwt") ||
```

### 突变 M3 · drop-biz-prefix 验收 4 · 门禁 test
文件：packages/server/src/token.ts
原文：
```
      header.typ !== "mortise-actor+jwt" ||
      !identifier(header.kid) ||
```
改成：
```
      !identifier(header.kid) ||
```

### 突变 M4 · drop-biz-prefix 验收 5 · 门禁 test
文件：packages/server/src/web-security.ts
原文：
```
Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax
```
改成：
```
Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax
```

### 突变 M5 · drop-biz-prefix 验收 5 · 门禁 test
文件：packages/server/src/web-security.ts
原文：
```
Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax
```
改成：
```
Max-Age=0; Path=/; Secure; SameSite=Lax
```

### 突变 M6 · drop-biz-prefix 验收 5 · 门禁 test
文件：packages/server/src/web-security.ts
原文：
```
export const WEB_OIDC_COOKIE = "__Host-mortise-oidc";
```
改成：
```
export const WEB_OIDC_COOKIE = "__Host-mortise-login";
```

### 突变 M7 · drop-biz-prefix 验收 6 · 门禁 test
文件：packages/core/src/audit-export.ts
原文：
```
    format: z.literal("mortise-audit/1"),
```
改成：
```
    format: z.string(),
```

### 突变 M8 · drop-biz-prefix 验收 6 · 门禁 test
文件：packages/core/src/audit-export.ts
原文：
```
    format: z.literal("mortise-audit/1"),
```
改成：
```
    format: z.string().startsWith("mortise-audit/"),
```

### 突变 M9 · drop-biz-prefix 验收 6 · 门禁 test
文件：packages/core/src/audit-export.ts
原文：
```
    format: z.literal("mortise-audit/1"),
```
改成：
```
    format: z.literal("mortise-audit/1").optional(),
```

### 突变 M10 · drop-biz-prefix 验收 6 · 门禁 test
文件：packages/core/src/audit-export.ts
原文：
```
      format: "mortise-audit/1",
```
改成：
```
      format: "mortise-audit/2",
```

### 突变 M11 · drop-biz-prefix 验收 8 · 门禁 test:pg
文件：packages/core/src/cli/migrate.ts
原文：
```
    process.exitCode = 1;
  } finally {
```
改成：
```
  } finally {
```

### 突变 M12 · drop-biz-prefix 验收 10 · 门禁 test
文件：tests/support/legacy-name-guard.ts
原文：
```
      if (cleaned.toLowerCase().includes(OLD))
```
改成：
```
      if (cleaned.includes(OLD))
```

### 突变 M13 · drop-biz-prefix 验收 10 · 门禁 test
文件：tests/support/legacy-name-guard.ts
原文：
```
    return status === "implemented" || status.startsWith("superseded");
```
改成：
```
    return status !== "draft";
```

### 突变 M14 · drop-biz-prefix 验收 10 · 门禁 test
文件：tests/support/legacy-name-guard.ts
原文：
```
    path === "packages/connectors/src/feishu-approval.ts" ||
```
改成：
```
    path.includes("feishu-approval") ||
```

### 突变 M15 · drop-biz-prefix 验收 10 · 门禁 test
文件：tests/support/legacy-name-guard.ts
原文：
```
  "docs/architecture/00-baseline/",
```
改成：
```
  "docs/architecture/00-baseline/",
  "tests/",
```

### 突变 M17 · drop-biz-prefix 验收 10 · 门禁 test
文件：tests/support/legacy-name-guard.ts
原文：
```
  return feishu ? [...EVERYWHERE, ...FEISHU_ONLY] : EVERYWHERE;
```
改成：
```
  return [...EVERYWHERE, ...FEISHU_ONLY];
```

### 突变 M18 · drop-biz-prefix 验收 10 · 门禁 test
文件：tests/support/legacy-name-guard.ts
原文：
```
    if (!path.endsWith("/spec.md")) return true;
```
改成：
```
    return true;
```

### 突变 M20 · drop-biz-prefix 验收 8 · 门禁 test:pg
文件：packages/core/src/migrate.ts
原文：
```
    if (legacy.rows[0].found)
      throw new MigrationError(
        "Pre-rename database or roles found: drop the old schema and roles as the runbook says, then rebuild",
      );
    if ((await client.query("SELECT current_user AS role")).rows[0].role !== "mortise_owner")
      throw new MigrationError("Migrations require current_user mortise_owner");
```
改成：
```
    if ((await client.query("SELECT current_user AS role")).rows[0].role !== "mortise_owner")
      throw new MigrationError("Migrations require current_user mortise_owner");
    if (legacy.rows[0].found)
      throw new MigrationError(
        "Pre-rename database or roles found: drop the old schema and roles as the runbook says, then rebuild",
      );
```

### 突变 M21 · drop-biz-prefix 验收 8 · 门禁 test:pg
文件：packages/core/src/migrate.ts
原文：
```
      [LEGACY_SCHEMA, LEGACY_ROLES],
```
改成：
```
      [LEGACY_SCHEMA, LEGACY_ROLES.slice(0, 1)],
```

### 突变 M22 · drop-biz-prefix 验收 2 · 门禁 test:pg
文件：packages/core/migrations/0001_init.sql
原文：
```
CREATE POLICY worker_read ON mortise.outbox FOR SELECT TO mortise_worker USING (true);
```
改成：
```
CREATE POLICY worker_read ON mortise.outbox FOR SELECT TO mortise_app USING (true);
```

### 突变 M23 · drop-biz-prefix 验收 2 · 门禁 test:pg
文件：packages/core/sql/bootstrap-roles.sql
原文：
```
CREATE ROLE mortise_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
```
改成：
```
CREATE ROLE mortise_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS;
```

### 突变 M24 · drop-biz-prefix 验收 2 · 门禁 test:pg
文件：packages/server/demo/install.sql
原文：
```
GRANT SELECT, INSERT ON demo.records TO mortise_app;
```
改成：
```
GRANT SELECT, INSERT, UPDATE ON demo.records TO mortise_app;
```

### 突变 M25 · drop-biz-prefix 验收 2 · 门禁 test:pg
文件：packages/core/migrations/0002_web_sessions.sql
原文：
```
ALTER TABLE mortise.web_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mortise.web_sessions FORCE ROW LEVEL SECURITY;
```
改成：
```
ALTER TABLE mortise.web_sessions ENABLE ROW LEVEL SECURITY;
```

### 突变 M26 · drop-biz-prefix 验收 3 · 门禁 test
文件：packages/server/src/worker.ts
原文：
```
  await assertDatabaseRole(o.pool, "mortise_worker");
```
改成：
```
  await assertDatabaseRole(o.pool, "mortise_app");
```

### 突变 M27 · drop-biz-prefix 验收 3 · 门禁 test
文件：packages/server/src/cli/serve.ts
原文：
```
    await assertDatabaseRole(pool, "mortise_app");
```
改成：
```
    await assertDatabaseRole(pool, "mortise_worker");
```

### 突变 M28 · drop-biz-prefix 验收 8 · 门禁 test:pg
文件：packages/core/src/cli/migrate.ts
原文：
```
      console.error(
        typeof cause?.code === "string"
          ? `${error.message} (SQLSTATE ${cause.code}: ${String(cause.message)})`
          : error.message,
      );
```
改成：
```
      if (typeof cause?.code === "string")
        console.error(`${error.message} (SQLSTATE ${cause.code}: ${String(cause.message)})`);
```

### 突变 M29 · drop-biz-prefix 验收 3 · 门禁 test:pg
文件：packages/server/src/database-role.ts
原文：
```
    role?.active_role !== expected ||
    role.login_role !== expected ||
    role.superuser !== false ||
```
改成：
```
    role.superuser !== false ||
```

### 突变 M30 · drop-biz-prefix 验收 1 · 门禁 test:pg
文件：packages/core/sql/bootstrap-roles.sql
原文：
```
CREATE ROLE mortise_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
```
改成：
```
CREATE ROLE biz_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
```

### 突变 M50 · drop-biz-prefix 验收 4 · 门禁 test
文件：packages/server/src/token.ts
原文：
```
      header.typ !== "mortise-actor+jwt" ||
```
改成：
```
      !["mortise-actor+jwt", "biz-actor+jwt"].includes(header.typ as string) ||
```

### 突变 M51 · drop-biz-prefix 验收 6 · 门禁 test
文件：packages/core/src/audit-export.ts
原文：
```
    format: z.literal("mortise-audit/1"),
```
改成：
```
    format: z.enum(["mortise-audit/1", "biz-audit/1"]),
```

### 突变 M52 · drop-biz-prefix 验收 5 · 门禁 test
文件：packages/server/src/web-security.ts
原文：
```
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax`;
```
改成：
```
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax`;
```

### 突变 M53 · drop-biz-prefix 验收 5 · 门禁 test
文件：packages/server/src/web-security.ts
原文：
```
  return `${name}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`;
```
改成：
```
  return `${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`;
```

### 突变 M54 · drop-biz-prefix 验收 5 · 门禁 test
文件：packages/server/src/web-security.ts
原文：
```
    const key = (eq < 0 ? part : part.slice(0, eq)).trim();
```
改成：
```
    const key = (eq < 0 ? part : part.slice(0, eq)).trim().replace("__Host-biz-", "__Host-mortise-");
```

### 突变 M55 · drop-biz-prefix 验收 3 · 门禁 test
文件：packages/server/src/worker.ts
原文：
```
  await assertDatabaseRole(o.pool, "mortise_worker");
```
改成：
```
  await assertDatabaseRole(o.pool, "mortise_app");
```

### 突变 M56 · drop-biz-prefix 验收 3 · 门禁 test
文件：packages/server/src/cli/worker.ts
原文：
```
    await assertDatabaseRole(pool, "mortise_worker");
```
改成：
```
    await assertDatabaseRole(pool, "mortise_app");
```

### 突变 M57 · drop-biz-prefix 验收 3 · 门禁 test
文件：packages/server/src/cli/serve.ts
原文：
```
      assertDatabaseRole(pool, "mortise_app").then(
```
改成：
```
      assertDatabaseRole(pool, "mortise_worker").then(
```

### 突变 M58 · drop-biz-prefix 验收 10 · 门禁 test
文件：tests/support/legacy-name-guard.ts
原文：
```
      if (cleaned.toLowerCase().includes(OLD))
```
改成：
```
      if (cleaned.includes(OLD))
```

### 突变 M59 · drop-biz-prefix 验收 10 · 门禁 test
文件：tests/support/legacy-name-guard.ts
原文：
```
  return feishu ? [...EVERYWHERE, ...FEISHU_ONLY] : EVERYWHERE;
```
改成：
```
  return feishu ? [...EVERYWHERE, ...FEISHU_ONLY] : [...EVERYWHERE, ...FEISHU_ONLY];
```

### 突变 M60 · drop-biz-prefix 验收 10 · 门禁 test
文件：tests/support/legacy-name-guard.ts
原文：
```
    return status === "implemented" || status.startsWith("superseded");
```
改成：
```
    return status !== "draft";
```

### 突变 M61 · drop-biz-prefix 验收 2 · 门禁 test:pg
文件：packages/core/migrations/0001_init.sql
原文：
```
CREATE POLICY worker_read ON mortise.outbox FOR SELECT TO mortise_worker USING (true);
```
改成：
```
CREATE POLICY worker_read ON mortise.outbox FOR SELECT TO mortise_app USING (true);
```

### 突变 M62 · drop-biz-prefix 验收 2 · 门禁 test:pg
文件：packages/core/migrations/0002_web_sessions.sql
原文：
```
ALTER TABLE mortise.web_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mortise.web_sessions FORCE ROW LEVEL SECURITY;
```
改成：
```
ALTER TABLE mortise.web_sessions ENABLE ROW LEVEL SECURITY;
```

### 突变 M63 · drop-biz-prefix 验收 2 · 门禁 test:pg
文件：packages/server/demo/install.sql
原文：
```
CREATE POLICY demo_tenant ON demo.records TO mortise_app
```
改成：
```
CREATE POLICY demo_tenant ON demo.records
```

### 突变 M64 · drop-biz-prefix 验收 8 · 门禁 test:pg
文件：packages/core/src/migrate.ts
原文：
```
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1)
          OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ANY($2)) AS found`,
      [LEGACY_SCHEMA, LEGACY_ROLES],
```
改成：
```
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1) AS found`,
      [LEGACY_SCHEMA],
```

### 突变 M65 · drop-biz-prefix 验收 8 · 门禁 test:pg
文件：packages/core/src/migrate.ts
原文：
```
    // 改名前的库和角色在查当前角色之前就拦下，什么都不建（drop-biz-prefix「接口」第 4 节）。
    const legacy = await client.query(
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1)
          OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ANY($2)) AS found`,
      [LEGACY_SCHEMA, LEGACY_ROLES],
    );
    if (legacy.rows[0].found)
      throw new MigrationError(
        "Pre-rename database or roles found: drop the old schema and roles as the runbook says, then rebuild",
      );
    if ((await client.query("SELECT current_user AS role")).rows[0].role !== "mortise_owner")
      throw new MigrationError("Migrations require current_user mortise_owner");
```
改成：
```
    if ((await client.query("SELECT current_user AS role")).rows[0].role !== "mortise_owner")
      throw new MigrationError("Migrations require current_user mortise_owner");
    // 改名前的库和角色在查当前角色之前就拦下，什么都不建（drop-biz-prefix「接口」第 4 节）。
    const legacy = await client.query(
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1)
          OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ANY($2)) AS found`,
      [LEGACY_SCHEMA, LEGACY_ROLES],
    );
    if (legacy.rows[0].found)
      throw new MigrationError(
        "Pre-rename database or roles found: drop the old schema and roles as the runbook says, then rebuild",
      );
```

## 评审 · 2026-12-12 · 审过 e6d34f6d
结论：通过    评审：复审第 2 轮，增量：只看 38b02208..e6d34f6d；heavy 的复审本应每个视角一份再汇总，这一轮由一个新上下文的子 agent（Opus 5.5）同时核对上一轮对照 spec、安全两个视角的发现并直接写记录；只读五样（上一轮发现和 M14、M28、M16 原文，去掉 log.md、plan.md 的修复 diff，作者处置清单，细则 8「发现先分类，再处置」原文，spec「防谁和怎么定级」）；三条「已修」都带了改动、新风险、边界；未开自动合并：还没有 PR
突变：没出新突变；在 e6d34f6d 的临时 worktree 里重跑上一轮存活的 3 个，全部变红：M14 红在「飞书审批以外的文件里出现飞书字段名报违规」（expected [] to have a length of 1），M16 红在「当前仓库没有违规」（expected [] to include 'packages/core/src/migrate.ts'），M28 红在验收 8 的真库测试（expected '' to match /^Pre-rename database or roles found/）；未打突变时守卫测试 6 passed、验收 8 测试 passed；全量 `test:pg` 29 个文件 128 条、单元测试 89 个文件 1256 条全绿
发现：
- [major] 守卫多放过字面量 `drop-biz-prefix`，spec「接口」第 3 节没列（定级表 major「守卫漏拦」） · 证据：见上一轮记录 · 交 owner（plan「需要你」已写规则原文、批与不批的代价和建议）
- [major] 守卫「飞书字段名只许在飞书审批文件里出现」的路径判断没被测住（定级表 major「守卫漏拦」） · 证据：M14 原来存活，现在重跑变红 · 已修 bc2dbeeb
- [major] 验收 8 的 `db:migrate` 报错文字只测了 `migrate()` 函数（底线：让一条验收不成立） · 证据：M28 原来存活，现在重跑变红；新加的子进程在 finally 删旧模式之前跑完，前后 `pg_class` 清单相同的断言在 M28 之外也照常通过 · 已修 bc2dbeeb
- [major] 守卫读 git 文件列表那一层空心（定级表 major「守卫漏拦」，问题 B） · 证据：M16 原来存活，现在重跑变红 · 已修 bc2dbeeb
- [建议] 修复没有改生产代码，只加断言；改动的两个测试文件没有调用方，全量测试全绿，没看到退化。上一轮三条建议已记进总参考「以后再说」（e6d34f6d） · 无证据 · 不修：只算建议
单点核对：59a10cb7 · e6d34f6d 之后的改动：spec「接口」第 3 节只加了字面量 `drop-biz-prefix`，修订记录引了 owner 原话「照推荐定」，没夹带别的放宽（上一条交 owner 的 major 落地）；新加 tests/core/drop-biz-prefix-pglite.test.ts，快照换名挪到 tests/support/rename-map.ts；撤销的 15 块和重登的 M66–M80 原文、改成逐字相同，只换了门禁；在 59a10cb7 的临时 worktree 里 M66–M80 在 pglite 单元测试下逐个变红（M75 在建库那一步失败），未打时 4 条全绿，全量单元测试全绿；中间的 15463073、cf94598c、49579e6d、338792cd 只动 log、plan、README · 通过

## 实施 · 2026-12-12 · test:pg 的突变改由 pglite 单元测试守
- owner 定（2026-12-12，主会话对话）：主会话提议「drop-biz-prefix 放过 drop-biz-prefix 这个词；pg 突变先试 pglite，不行再加 CI 数据库」，问「照推荐定吗？」，owner 答「照推荐定」。
- 照 feishu-approval 的先例，新加 `tests/core/drop-biz-prefix-pglite.test.ts`（`createTestDatabase`）：验收 2 的快照比对、验收 3 的拒绝、验收 8 的旧库检查（`migrate`，含任一个旧角色和用旧属主跑），以及验收 8 的命令行（把命令行里的 `pg` 换成同一个 pglite 库上的池，断言 stderr 和退出码）。快照比对和改名换名函数挪到 `tests/support/rename-map.ts`，真库测试照旧保留。
- 门禁是 `test:pg` 的 15 个突变，在 `pnpm exec vitest run --project unit tests/core/drop-biz-prefix-pglite.test.ts` 下逐个重放都变红（M30 让建角色脚本失败，四条用例在建库那一步就停下）。原块门禁写的是 `test:pg`，CI 的 spec-check 没有数据库重放不了：撤销原编号，同样的原文和改成按门禁 `test` 重新登记。没有哪个只能在真 Postgres 上测。
撤销突变 M11：门禁改成 test，pglite 单元测试守着，用 M66 重新登记
撤销突变 M20：门禁改成 test，pglite 单元测试守着，用 M67 重新登记
撤销突变 M21：门禁改成 test，pglite 单元测试守着，用 M68 重新登记
撤销突变 M22：门禁改成 test，pglite 单元测试守着，用 M69 重新登记
撤销突变 M23：门禁改成 test，pglite 单元测试守着，用 M70 重新登记
撤销突变 M24：门禁改成 test，pglite 单元测试守着，用 M71 重新登记
撤销突变 M25：门禁改成 test，pglite 单元测试守着，用 M72 重新登记
撤销突变 M28：门禁改成 test，pglite 单元测试守着，用 M73 重新登记
撤销突变 M29：门禁改成 test，pglite 单元测试守着，用 M74 重新登记
撤销突变 M30：门禁改成 test，pglite 单元测试守着，用 M75 重新登记
撤销突变 M61：门禁改成 test，pglite 单元测试守着，用 M76 重新登记
撤销突变 M62：门禁改成 test，pglite 单元测试守着，用 M77 重新登记
撤销突变 M63：门禁改成 test，pglite 单元测试守着，用 M78 重新登记
撤销突变 M64：门禁改成 test，pglite 单元测试守着，用 M79 重新登记
撤销突变 M65：门禁改成 test，pglite 单元测试守着，用 M80 重新登记

### 突变 M66 · drop-biz-prefix 验收 8 · 门禁 test
文件：packages/core/src/cli/migrate.ts
原文：
```
    process.exitCode = 1;
  } finally {
```
改成：
```
  } finally {
```

### 突变 M67 · drop-biz-prefix 验收 8 · 门禁 test
文件：packages/core/src/migrate.ts
原文：
```
    if (legacy.rows[0].found)
      throw new MigrationError(
        "Pre-rename database or roles found: drop the old schema and roles as the runbook says, then rebuild",
      );
    if ((await client.query("SELECT current_user AS role")).rows[0].role !== "mortise_owner")
      throw new MigrationError("Migrations require current_user mortise_owner");
```
改成：
```
    if ((await client.query("SELECT current_user AS role")).rows[0].role !== "mortise_owner")
      throw new MigrationError("Migrations require current_user mortise_owner");
    if (legacy.rows[0].found)
      throw new MigrationError(
        "Pre-rename database or roles found: drop the old schema and roles as the runbook says, then rebuild",
      );
```

### 突变 M68 · drop-biz-prefix 验收 8 · 门禁 test
文件：packages/core/src/migrate.ts
原文：
```
      [LEGACY_SCHEMA, LEGACY_ROLES],
```
改成：
```
      [LEGACY_SCHEMA, LEGACY_ROLES.slice(0, 1)],
```

### 突变 M69 · drop-biz-prefix 验收 2 · 门禁 test
文件：packages/core/migrations/0001_init.sql
原文：
```
CREATE POLICY worker_read ON mortise.outbox FOR SELECT TO mortise_worker USING (true);
```
改成：
```
CREATE POLICY worker_read ON mortise.outbox FOR SELECT TO mortise_app USING (true);
```

### 突变 M70 · drop-biz-prefix 验收 2 · 门禁 test
文件：packages/core/sql/bootstrap-roles.sql
原文：
```
CREATE ROLE mortise_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
```
改成：
```
CREATE ROLE mortise_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS;
```

### 突变 M71 · drop-biz-prefix 验收 2 · 门禁 test
文件：packages/server/demo/install.sql
原文：
```
GRANT SELECT, INSERT ON demo.records TO mortise_app;
```
改成：
```
GRANT SELECT, INSERT, UPDATE ON demo.records TO mortise_app;
```

### 突变 M72 · drop-biz-prefix 验收 2 · 门禁 test
文件：packages/core/migrations/0002_web_sessions.sql
原文：
```
ALTER TABLE mortise.web_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mortise.web_sessions FORCE ROW LEVEL SECURITY;
```
改成：
```
ALTER TABLE mortise.web_sessions ENABLE ROW LEVEL SECURITY;
```

### 突变 M73 · drop-biz-prefix 验收 8 · 门禁 test
文件：packages/core/src/cli/migrate.ts
原文：
```
      console.error(
        typeof cause?.code === "string"
          ? `${error.message} (SQLSTATE ${cause.code}: ${String(cause.message)})`
          : error.message,
      );
```
改成：
```
      if (typeof cause?.code === "string")
        console.error(`${error.message} (SQLSTATE ${cause.code}: ${String(cause.message)})`);
```

### 突变 M74 · drop-biz-prefix 验收 3 · 门禁 test
文件：packages/server/src/database-role.ts
原文：
```
    role?.active_role !== expected ||
    role.login_role !== expected ||
    role.superuser !== false ||
```
改成：
```
    role.superuser !== false ||
```

### 突变 M75 · drop-biz-prefix 验收 1 · 门禁 test
文件：packages/core/sql/bootstrap-roles.sql
原文：
```
CREATE ROLE mortise_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
```
改成：
```
CREATE ROLE biz_importer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
```

### 突变 M76 · drop-biz-prefix 验收 2 · 门禁 test
文件：packages/core/migrations/0001_init.sql
原文：
```
CREATE POLICY worker_read ON mortise.outbox FOR SELECT TO mortise_worker USING (true);
```
改成：
```
CREATE POLICY worker_read ON mortise.outbox FOR SELECT TO mortise_app USING (true);
```

### 突变 M77 · drop-biz-prefix 验收 2 · 门禁 test
文件：packages/core/migrations/0002_web_sessions.sql
原文：
```
ALTER TABLE mortise.web_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mortise.web_sessions FORCE ROW LEVEL SECURITY;
```
改成：
```
ALTER TABLE mortise.web_sessions ENABLE ROW LEVEL SECURITY;
```

### 突变 M78 · drop-biz-prefix 验收 2 · 门禁 test
文件：packages/server/demo/install.sql
原文：
```
CREATE POLICY demo_tenant ON demo.records TO mortise_app
```
改成：
```
CREATE POLICY demo_tenant ON demo.records
```

### 突变 M79 · drop-biz-prefix 验收 8 · 门禁 test
文件：packages/core/src/migrate.ts
原文：
```
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1)
          OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ANY($2)) AS found`,
      [LEGACY_SCHEMA, LEGACY_ROLES],
```
改成：
```
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1) AS found`,
      [LEGACY_SCHEMA],
```

### 突变 M80 · drop-biz-prefix 验收 8 · 门禁 test
文件：packages/core/src/migrate.ts
原文：
```
    // 改名前的库和角色在查当前角色之前就拦下，什么都不建（drop-biz-prefix「接口」第 4 节）。
    const legacy = await client.query(
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1)
          OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ANY($2)) AS found`,
      [LEGACY_SCHEMA, LEGACY_ROLES],
    );
    if (legacy.rows[0].found)
      throw new MigrationError(
        "Pre-rename database or roles found: drop the old schema and roles as the runbook says, then rebuild",
      );
    if ((await client.query("SELECT current_user AS role")).rows[0].role !== "mortise_owner")
      throw new MigrationError("Migrations require current_user mortise_owner");
```
改成：
```
    if ((await client.query("SELECT current_user AS role")).rows[0].role !== "mortise_owner")
      throw new MigrationError("Migrations require current_user mortise_owner");
    // 改名前的库和角色在查当前角色之前就拦下，什么都不建（drop-biz-prefix「接口」第 4 节）。
    const legacy = await client.query(
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1)
          OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ANY($2)) AS found`,
      [LEGACY_SCHEMA, LEGACY_ROLES],
    );
    if (legacy.rows[0].found)
      throw new MigrationError(
        "Pre-rename database or roles found: drop the old schema and roles as the runbook says, then rebuild",
      );
```

## 实施 · 2026-12-12 · test:oauth、test:browser、本机演示库
- owner 同意（2026-12-12，主会话对话）：主会话列了「1. 跑 test:oauth、test:browser（本机临时起 Casdoor 和浏览器，不碰外网，跑完就删）2. 重建本机演示库（旧库演示审批单和审计记录会没）3. 推上去开草稿 PR」，问「三件都同意吗？」，owner 答「三件都同意」。
- `pnpm test:oauth`（一次性 postgres:18.6 当业务库，脚本自己起停 Casdoor）：20 条 19 过。挂的是「12 验收 14: 真 Casdoor 上 SDK 客户端登录到同参重试只执行一次」，`tools/list` 多出 `mortise_approval_status`；总参考「以后再说」早记了这一条（write-entry 之后一直红，`test:oauth` 不在 CI），和改名无关。拿 `mortise.mcp` 范围、`mortise-*` 客户端的用例都过。Casdoor 的容器、卷、演示目录脚本已删干净。
- `pnpm test:browser`：9 条全过。
- 本机演示库：按运维手册「改名后重建库」先查要删什么。没有在跑或停着的 Mortise 演示 compose 项目、卷或网络；`mortise-learn-pg`、`mortise-feishu-load-pg` 两个容器里没有 `biz_*`、`mortise_*` 角色，不是演示库，没动；临时目录里只剩一个 11 月 26 日的空目录 `biz-02a-demo-*`（没有 `.env`、子目录是空的、没有对应的容器和卷），分不清是本仓库还是 biz-agent-kit 留下的，没动。所以没有要删的旧演示库。
- 用新代码重建一遍演示环境（验收 9 的闭环，`node packages/server/demo/verify.mjs`）：在 `build` 一步失败，根目录 `Dockerfile` 的 `COPY adapters ./adapters` 找不到目录；`main` 上一样（`adapters` 不在仓库里），deploy-tunnel 的「接口」已写明去掉这一行（它的验收 1）。只在工作区临时删掉这一行再跑 verify：镜像、MCP、审计、停机检查全过，退出码 0；跑完 `Dockerfile` 还原（没提交），verify 自己删了容器、卷和演示目录，留下的一个 `mortise-demo:mortisedemo…` 镜像也删了。验收 9 要等 deploy-tunnel 修好镜像构建后，在走查里再走一遍。

## 验收 · 2026-12-12 · 场景 1 到 3
- 在哪走的：owner 的机器，提交 8a87ac1d，一次性 postgres:18.6 容器（跑完已删）。owner 同意开始的原话：主会话问「现在开始验收吗？」，owner 答「现在验收」（2026-12-12 主会话对话，经主会话转达）。
- 形式：agent 跑完，owner 看的是主会话贴的关键输出，不是在旁边看着走；主会话核对过三份录制。
- 场景 1（验收 1、2、3、10）：新代码起库，库里只有 `mortise` 模式和四个 `mortise_*` 角色，搜旧名 0 行；权限和改名前的快照逐条相同；服务和后台进程只认新角色、仓库守卫无违规，这两项是当场跑的自动测试。
- 场景 2（验收 8）：库里有旧模式时 `db:migrate` 报 `Pre-rename database or roles found…`、退出码 1，前后库里的东西没有差别；删掉旧模式再跑，三份迁移都成功。没单独演示只剩旧角色的情况，由自动测试守。
- 场景 3（验收 6、7）：改名前导出的文件原样校验报 `invalid header`；只改第一行的格式名后通过，3 条记录、1 个锚定。文件是测试数据，不是业务记录。
- owner 逐场景的原话：主会话问「这三个场景，各自对还是不对？」，owner 答「场景 1 对，场景 2 对，场景 3 对」（2026-12-12 主会话对话，经主会话转达）。
- 还没验：验收 9（演示一键闭环，卡在 `Dockerfile` 的 `COPY adapters`）、验收 5 的 Cookie、验收 4 的旧令牌头，等 deploy-tunnel 修好镜像构建后一起补验。
- 录制：`.sdd/local/walkthrough/drop-biz-prefix/` 下的 `scenario-1.log`、`scenario-2.log`、`scenario-3.log`，只在本机，不进仓库。
- 实现由 yiongq/mortise#40 按 8a87ac1d 合进 main（e494768a）。owner 原话「合并 #40，开收尾草稿 PR」（2026-12-12 主会话对话，经主会话转达）。

## 验收 · 2026-12-13 · 补验 1 到 3
- 在哪走的：owner 的机器，代码是 `main` 的 4b63d487（yiongq/mortise#42 已去掉 `Dockerfile` 的 `COPY adapters`，镜像能构建）的临时检出，没改代码；两套全新的演示环境，跑完容器、卷、网络、镜像都已删。
- 形式：agent 跑完，owner 看的是主会话贴的关键输出，不是在旁边看着走；主会话核对过录制。
- 补验 1（验收 9）：`node packages/server/demo/verify.mjs` 退出码 0，打印「Synthetic image, MCP, audit and shutdown checks passed.」；库名是 `mortise_demo`；演示命令签出的令牌 `typ` 是 `mortise-actor+jwt`、`aud` 是 `mortise-demo`；真 Casdoor 发的访问令牌范围含 `mortise.mcp`、客户端是 `mortise-mcp-a`，拿它调 `/mcp` 回 200。
- 补验 2（验收 5）：`oauth-demo.mjs` 起演示，真 Chrome（无界面）用演示账号走公司账号登录再登出。服务自己的 Cookie 正好是 `__Host-mortise-login`、`__Host-mortise-oidc`、`__Host-mortise-session` 三个，没有带 `biz` 的名字；同一个会话值换成旧名 `__Host-biz-session` 请求 `/approvals`，303 跳到 `/login?returnTo=%2Fapprovals`，用新名是 200。只连本机，Casdoor 登录页要取的两个外网样式地址拦掉了。
- 补验 3（验收 4）：对同一套演示的 `/mcp` 发请求，钥匙当场生成，声明都一样，只换头里的 `typ`：`mortise-actor+jwt` 回 200；`biz-actor+jwt`、`MORTISE-ACTOR+JWT`、`x`、不带 `typ` 都回 401 `authentication_failed`，应答彼此相同。
- owner 的原话：主会话贴了三项的关键输出，问「这三项都对、批 implemented 吗？」，owner 答「补验 1、2、3 都对，批」（2026-12-13 主会话对话，经主会话转达）。「批」没点名这份 spec，Status 先不改，主会话在请 owner 补一句点名的。
- 到这里，验收 1 到 10 都走过了。
- 录制：`.sdd/local/walkthrough/drop-biz-prefix/recheck/` 下的 `recheck-9.log`、`recheck-9b.log`、`recheck-5.log`、`recheck-4.log`、`recheck-4-5-all.log`，只在本机，不进仓库。

## 验收 · 2026-12-13 · 改 Status
- owner 补了点名的原话「drop-biz-prefix 改 implemented，推到 #41」（2026-12-13 主会话对话，经主会话转达）。Status 改成 implemented，页头加了 Approved。
- 收尾分支先合进了最新的 `main`（77581e5c，sdd 升到 2.9.0），没有冲突。这个 PR 只改文档，按 owner 的要求本机不重跑测试套件和历史突变，看推上去后当前提交的 CI。
- 跟进事项：spec「开放问题」和 plan「Open」都是（无）；评审留下的三条建议已在总参考「以后再说」。
- 补记 2026-12-12 已经回过的「交 owner」，上文「test:pg 的突变改由 pglite 单元测试守」那条有原话，当时漏了按格式写的两行：

owner 回复：守卫多放过一个字面量 · 「照推荐定」
owner 回复：守卫多放过字面量 drop · 「照推荐定」

## 评审 · 2026-12-13 · 审过 cb3be081
结论：通过    评审：收尾 PR，单个新上下文的子 agent（Opus 5.5），读完整 diff（含 log.md、plan.md）、spec 和本机录制（含 recheck/），按 review.md「收尾 PR」核对四件事；按 owner 的限制没跑测试、没重放突变，也没查 CI，是否全绿以 yiongq/mortise#41 当前提交的 CI 为准；未开自动合并：转正式和合并由 owner 定
突变：不出（收尾 PR 只改记录和页头）
发现：
- [major] 走查时 owner 不在场：六个场景都是 agent 先跑完，owner 事后看主会话贴的关键输出；补验起 Docker 和 Casdoor 之前有没有再问 owner，记录里也没写。spec 的定级表没有对应的行，按三级定 · 证据：docs/spec-driven-dev.md 细则第 2 条「owner 在旁边看」「agent 当着 owner 的面跑命令」「走查要 owner 在场」；本文件「验收 · 2026-12-12 · 场景 1 到 3」和「验收 · 2026-12-13 · 补验 1 到 3」的「形式」一行都写「不是在旁边看着走」 · 交 owner
- [建议] 验收 5、6 只走了一部分，「到这里，验收 1 到 10 都走过了」说得偏满：验收 5 的旧 Cookie 只试了会话那一个，验收 6 只试了 `biz-audit/1`，没试 `mortise-audit/2` 和去掉这个键。两条都没标（人工）或（live），没走的部分有点名它们的自动测试 · 证据：录制 `recheck/recheck-5.log`、`scenario-3.log`；`tests/server/drop-biz-prefix.test.ts` 里「验收 5」「验收 6」的用例 · 不修：只算建议，这一行就是更正
既有问题：
- [既有] spec「修订记录」那一行末栏写的是分支名 `claude/impl-drop-biz-prefix`，细则第 4 条要求写提交号或 PR 号；对应的是提交 59a10cb7、yiongq/mortise#40 · 证据：在 77581e5c 上同样是这个写法
- [既有] 总参考阶段表阶段 1 的「状态」一格没有列 drop-biz-prefix，这次改 Status 也就没有格可改；同样没列的还有已经 implemented 的 approval-decision-channel、write-row-check · 证据：77581e5c 的 `docs/architecture/master-reference.md`「阶段表」
- [既有] plan 步骤 4 打了勾，但其中「评审在这笔提交上重拍一次，要一致」在本文件里找不到记录，没法确认做过。能查到的是：快照在 79cb7eb3 单独提交，早于改名的 dc67cdbf，之后没再改过 · 证据：在 77581e5c 上步骤 4 已打勾，两轮 heavy 评审和单点核对的记录都没提重拍
补做重拍（上面第三条既有问题，2026-12-13，同一个评审）：在 79cb7eb3 的临时检出里，用全新的一次性 postgres:18.6 容器跑 `tests/fixtures/drop-biz-prefix/capture.ts`，得到的 `privileges.json` 和提交的那份按解析后的 JSON 比，没有差别；提交的那份从 79cb7eb3 到 815a4c6f 没改过。导出文件每次的密钥和时间戳不同，没有逐字比，脚本自己校验了新导出的那份。容器、检出、输出目录已删。录制：`.sdd/local/walkthrough/drop-biz-prefix/recheck/retake.log`，只在本机，不进仓库

owner 回复：走查时 owner 不在场 · 「认可这次验收」

## 验收 · 2026-12-13 · owner 认可走查形式，更正授权
- 主会话列了 A「认可这次：结果你都看过，录制也都在，代价是这次没按规矩来，会如实写进记录」和 B「当面重走一遍」，说明了补验三项开跑前没单独问过 owner，问「认可这次的验收形式吗？」，owner 答「认可这次验收」（2026-12-13 主会话对话，经主会话转达）。按 A 记：这次走查没照细则第 2 条请 owner 在场，不补走。
- 更正：补验起 Docker 和 Casdoor 没有事前问过 owner。2026-12-12 主会话给 owner 的两段话只说到等镜像修好再补验（「等部署那边把镜像修好，再补验这一条」，owner 答「现在验收」；「等部署那边修好镜像，补验剩下的三项」，owner 答「合并 #40，开收尾草稿 PR」），都没提要起 Docker 和 Casdoor，owner 也没单独对这一点说过同意。2026-12-13 镜像合入后，主会话没先问 owner 就让本会话开跑，事后才向 owner 说明。这偏离了 plan 步骤 8 的「先问 owner」。

单点核对：7077bcd4 · 看了 63c8a23f、7077bcd4 和合 main 的 a449cee0：`owner 回复：` 一行对得上那条 major，两处原话都是「认可这次验收」；更正授权那条写明没事前问过 owner，和前面的验收记录不矛盾（主会话的问话只核对了文件里前后一致，没看原对话）；总参考只在阶段 1 状态格加了 drop-biz-prefix，`docs/README.md` 重新生成无差异，spec.md 只有页头改动，a449cee0 的内容和 git 自动合并的结果相同；plan 与事实相符，只是「交接」没写分支还要先推、草稿要转正式，不影响结论 · 通过
