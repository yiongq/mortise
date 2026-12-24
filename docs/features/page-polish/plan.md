# page-polish · plan

## 当前 / 需要你
当前：2026-12-24 实现、文档和测试都写完，在分支 `claude/page-polish`，两份独立评审的发现已处置。owner 点名做完后推送开 PR、打开 Auto-fix，走查通过且 CI 过了就合并，合并后部署到线上、用真手机看。
需要你：
- 走查验收 13：先在本机看电脑和模拟的手机屏幕，部署后用真手机补看。
- 定线上的 `systems.json` 加不加 `labels`。不加的话，线上审批页显示原始名字，授权页上现有的中文名也会变回原始工具名。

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
- [x] 9. 跑 `pnpm check`、`pnpm test:pg`、`pnpm test:oauth`、`pnpm test:browser` 和 `python3 .sdd/spec-check.py`；新上下文里独立评审
- [ ] 10. 准备走查：验收 13，带改前改后截图
- [ ] 11. owner 验收 → 改 Status

## 交接
2026-12-24：接着做步骤 10。演示环境（`pnpm demo:web`）不能配 `labels`，走查中文名要另起一个带 `labels` 的本机环境。CI 不跑浏览器和真实登录两套，本机结果见 log。真手机那一遍在部署之后，所以改 implemented 另开一个只含文档的 PR。那个 PR 里还要把两个坑写进 AGENTS.md「开发」：新测试在旧代码上编译不过、突变用到的名字被删掉（见 log「突变重放」）。

## Open
- 客户端自己填的名字里的隐形字符，授权页现在原样显示。要不要也写成可见文字，得改 mcp-consent 的要求，等 owner 点名；没点名就不动。
- 这份会改 mcp-consent 的确认页，它还没走查。走查 mcp-consent 时这份已经合了，就按新页面看，没合就按现在的页面看。
