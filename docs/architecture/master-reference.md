# Mortise 总参考

一句话：给 AI 技能包用的治理底座，技能读写企业系统时都经过这里。

## 目标和不做
给谁用：各行业的 AI 技能包，以及接入它们的 AI 客户端和平台。
解决什么：技能读写企业系统时，按调用者本人的权限判定，写操作先审批，同样的请求不重复执行，每一步进签名审计链。

「永远不做」owner 还没说，先不写。

## 阶段表

这张表每个阶段一行，说明它的 spec 放在哪、做什么、做到了哪、关键决策记在哪里。各阶段的 spec 放在 `docs/architecture/NN-<目标>/`，NN 是两位编号，和表里一致；开工时从小到大挑编号。「状态」列抄各份 spec 页头的 Status，spec 改状态时一起改。

| 阶段 | 目录 | 一句话 | 状态 | 关键决策 |
|---|---|---|---|---|
| 0 | `00-baseline` | 记下现状和已被别处依赖的格式，不提新设计 | ready | 无 |
| 1 | 待定 | 等 00 验收后与 owner 定 | 待定 | 无 |

## 以后再说
这一节记说好以后回来做的事，每条一行，格式是：什么事 · 谁做 · 什么时候做或挡着什么 · 出处。挡着上线的事，第三栏写「挡上线」，`--status` 会单独列出来。

这一节不是工作队列：开工规则不从这里挑活。要做哪一条，先为它写 spec；写了 spec，就把这一行换成指向那份 spec 的链接。

- `Dockerfile` 里 COPY 的 `LICENSE`、`NOTICE`、`adapters/` 仓库里没有，镜像应该构建不出来（没实际构建过） · agent · 要跑演示 compose 之前 · 00-baseline log.md「盘点时发现、这份不处理的问题」；owner 2026-12-04「先记进以后再说」
- 对外的名字还带原仓库的 `biz` 前缀（令牌头 `biz-actor+jwt`、三个 Cookie 名、导出格式 `biz-audit/1`、数据库模式和四个角色名），要不要改名 · owner 定，agent 做 · 第一次对外发布之前，之后改就是破坏性变更 · 00-baseline log.md 同一节；owner 2026-12-04「先记进以后再说」
- 权限配置里 `rows` 条目写错或不支持的键不报错、被悄悄丢掉（`packages/core/src/rbac.ts` → `rowRuleSchema` 不是严格模式），行过滤会比写配置的人以为的宽；修的时候走 heavy · agent · 挡上线 · 00-baseline log.md「评审 · 2026-12-04 · 审过 b271f2a」的既有问题；owner 2026-12-04「都按推荐」（推荐项：记进以后再说，标挡上线）
- 公开入口的守卫测试只比导出的「名字 + 声明处数」，把纯数据接口（如 `Principal`）换成 `declare class` 查不出；修法是在 `tests/repo/baseline-guards.test.ts` → `exportsOf` 里把符号种类也一起比，或换成 API Extractor 的接口报告 · agent · 下一次改 `packages/core/src/index.ts` 或 `types.ts` 的导出之前 · 00-baseline log.md「评审 · 2026-12-04 · 审过 b40ce3f」；owner 2026-12-04「升级完后 00 按新规则收口」
