# page-polish · plan

## 当前 / 需要你
当前：2026-12-24 批了 ready，四张卡都选 A。交互演示已由 yiongq/mortise#67 合进 `main`，D3 的前提满足。owner 点名「合并后推送 page-polish 文档 PR 并开始做」，文档 PR 合进 `main` 后从 `main` 另开实现分支。没写代码。
需要你：没有。实现做完后请你走查（验收 13）。

## 步骤
- [x] 1. 渲染现有页面、核对字段名来源，起草 spec 和决策卡
- [x] 2. owner 定卡、批 ready
- [x] 2a. 交互演示合进 `main` 后对照代码挑刺，收紧规格
- [x] 2b. 文档 PR 先合进 `main`
- [x] 3. 从更新后的 `main` 起实现分支
- [x] 4. 配置里的名字和检查（验收 1、2、3），示例配置补上；浏览器测试的夹具要能配名字和授权服务
- [x] 5. 审批页（验收 4、5、6）。`tests/server/web-views.test.ts` 里创建时间的写法、决定表单和参数原文的先后，`tests/browser/security.spec.ts` 点「查看参数原文（JSON）」的地方要跟着改，写「测试改动」
- [x] 6. 授权页和已授权的客户端（验收 7、8），同时改 mcp-consent 原文并记修订；`tests/server/mcp-consent-flow.test.ts`、`mcp-consent-flow.pg.test.ts` 里「1 项读取」「写入 · 需审批」等断言跟着改，写「测试改动」
- [x] 7. 提示、导航、手机排版、浅色（验收 9 到 12）
- [x] 8. 同一个 PR 里更新运维手册（怎么写 `labels`、升级和回退的先后；「回滚」写「0 条：起上一个镜像，数据不动」的那段要加上先删 `labels`）、overview
- [ ] 9. 跑 `pnpm check`、`pnpm test:pg`、`pnpm test:oauth`、`pnpm test:browser` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审
- [ ] 10. 准备走查：验收 13，带改前改后截图
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-24：规格在 `claude/page-polish-spec`，文档 PR 合并后从步骤 4 开始。对比图是临时画的，没进仓库，排版以 spec「接口」为准。

## Open
- 客户端自己填的名字里的隐形字符，授权页现在原样显示。要不要也写成可见文字，得改 mcp-consent 的要求，等 owner 点名；没点名就不动。
- 客户端授权途中登录失败时，正文仍是「用公司账号登录没有完成，请回到登录页重新登录。」，下面一行写「回到客户端重新发起。」，两句对不上。批准的规格写明「正文不变」，所以没改；要不要把正文也按来处改，等 owner 走查时定。
- 这份会改 mcp-consent 的确认页，它还没走查。走查 mcp-consent 时这份已经合了，就按新页面看，没合就按现在的页面看。
