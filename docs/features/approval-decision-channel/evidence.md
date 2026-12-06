# approval-decision-channel · evidence

这份 spec 不依赖第三方厂商的事实，依据都是本仓库的代码和一次探针。每条写明读的是哪个文件、哪个函数，核于 `main` 的 5ec3c31a。

## 事实

### E1 · 审批决定现在有三处入口，两处认工具凭证
结论：服务端调 `ApprovalDesk.decide` 的有两处：REST 的 `POST /api/v1/approvals/{id}/decision`（`packages/server/src/http.ts` → `createHttpApp` 里的 `approval(c, "decide")`）和审批页的 `POST /approvals/{id}/decision`（`packages/server/src/web-routes.ts` → `createWebRoutes`）。REST 那处用和取数接口同一个 `authenticate(c)`（`packages/server/src/principal.ts` → `authenticateRequest`）：平台凭证加调用者令牌；不带调用者令牌时，集成配了服务账号就以服务账号的身份判。

审批页那处认登录会话，会话有两种来源：令牌登录（`packages/server/src/web-auth.ts` → `login`，表单里填集成编号和调用者令牌，和工具调用用的是同一种 `biz-actor+jwt` 令牌，不要平台凭证）和公司账号登录（同文件 `loginOidc`，经 Casdoor 的授权码流程）。

飞书审批的回调（feishu-approval，草稿 PR 18）是第三处，用审批人名单和任务签名认人，不认工具凭证。
一手来源：上面列的文件和函数；`packages/server/src/token.ts` → `verifyActorIdentity`（只收 `typ` 为 `biz-actor+jwt` 的令牌）；`packages/server/src/config.ts` 里服务账号的校验（角色只查是不是合法标识符，不查它是不是审批人）。
核查：核实，起草会话 2026-12-06 读代码，并由探针 P1 实测。
什么时候重核：这份 spec 开工前；PR 18 合进 `main` 之后。

### E2 · 技能包把这套凭证放在 AI 客户端够得着的地方
结论：制造业技能包让用户把平台凭证和本人的调用者令牌放进环境变量 `MORTISE_PLATFORM_TOKEN`、`MORTISE_ACTOR_TOKEN`，MCP 配置和取数脚本都从这里读。Claude Code、Codex 这类客户端的模型能跑命令，读得到这两个变量，也就能自己拼 HTTP 请求。
一手来源：`skill-packs/manufacturing/README.md` 的环境变量表和 Codex 配置段；`skill-packs/manufacturing/.mcp.json`。
核查：核实，起草会话 2026-12-06 读文件。
什么时候重核：技能包改凭证的给法时。

### E3 · 现在挡住的情形
结论：（1）自己发起的单，任何入口都批不了：`packages/core/src/approvals.ts` → `createApprovalDesk` 的 `refusal` 在发起人等于决定人时返回 `self_approval`。（2）MCP 上没有能改审批状态的工具，内置的只有只读的 `mortise_approval_status`（`packages/server/src/http.ts`）。（3）OAuth 访问令牌到不了前两处：REST 那处把它当平台凭证比对，对不上回 401（`tests/server/oauth-mcp.pg.test.ts` 里有这条断言）；令牌登录只收 `biz-actor+jwt`，Casdoor 的访问令牌 `typ` 是 `JWT`（`packages/server/src/token.ts` 的注释和检查）。（4）OpenAPI 文档只列工具路由，不列审批路由（`packages/server/src/openapi.ts` → `buildOpenApi`），按 OpenAPI 导入工具的平台看不到决定接口。
一手来源：上面列的文件和函数。
核查：核实，起草会话 2026-12-06 读代码；（1）由探针 P1b 实测。
什么时候重核：这份 spec 开工前。

## 探针

### P1 · 技能手里那套凭证能不能批别人发起的单
做什么：用审批页测试夹具（`tests/server/web-route-fixture.ts` → `webFixture`）起服务，建一张 `requester` 发起的待批单，再以审批人 `reviewer` 的身份试四种做法：（a）平台凭证加调用者令牌调 REST 决定接口；（b）同样做法批 `reviewer` 自己发起的单；（c）只用同一个调用者令牌，不经浏览器，依次取登录页、令牌登录、看待批列表、取详情页的表单令牌、提交批准；（d）把集成的服务账号角色设成审批人，只带平台凭证调 REST 决定接口。程序在 `research/p1-probe.test.ts.txt`，复制到 `tests/server/` 下、去掉 `.txt` 后用 `pnpm exec vitest run <文件> --project unit --reporter=verbose --silent=false` 跑。
结果是 X 就改什么：（a）（c）（d）都批不成 → 问题不成立，不写这份 spec，只在「以后再说」记一条加测试守住；只有（a）（d）能批 → 方案只需去掉 REST 决定接口；（c）也能批 → 方案必须同时管审批页的令牌登录会话。
实际结果：2026-12-06 在 5ec3c31a 上跑，四条都按「能批」的预期通过：（a）200，单子变 approved；（b）403 `self_approval`；（c）登录 303、待批列表里看得到单号、提交 303，单子变 approved；（d）200，单子变 approved。原始输出在 `research/p1-output.txt`。因此 spec 的方案同时管 REST 入口和审批页的令牌登录会话（「接口」第 1、2 节）。
