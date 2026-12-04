# fix-rbac-rows

Status: implemented
Tier: heavy — 碰权限：行过滤规则写错键被悄悄丢掉，放出去的数据和写配置的人以为的不一样
Changes: 00 §接口（增补）
Approved: ready · 2026-12-04 · 「fix-rbac-rows 改 ready，D1=A」 · 对话
Approved: implemented · 2026-12-04 · 「fix-rbac-rows 改 implemented」 · 对话

## 给你看的一页
做什么：权限配置里的 `rows` 是行过滤规则，规定一个角色只能碰哪些行。现在一条规则里多写或写错的键不报错，被悄悄丢掉，剩下的部分照常生效。比如想写「金额小于 1000」，写成 `{ field: "amount", op: "lt", equals: 1000 }`，系统读成「金额等于 1000」，没有任何提示。这次改成：规则里出现不认识的键，加载配置时就报错。根因是 `packages/core/src/rbac.ts` 里 `rowRuleSchema` 没设成严格模式；同一份配置的其它几层都设了，只漏了这一层。
你会看到：写错键的配置加载不了，服务起不来；报错里写着是哪个角色、第几条规则、哪个键。写对的配置和现在完全一样。下面的例子里用 `op`，验收里换成了更长的键名，免得和报错里别的字碰巧撞上。
不做：不加比较运算符（大于、小于、包含这类），规则仍然只有「某个字段等于某个值」一种；不改行过滤怎么判，`packages/core/src/guard.ts` 一行不动，已有的行过滤测试不改；不改配置的其它部分。
代价和已知限制：
- 以前能加载的错配置，升级后加载失败。仓库里现有的配置都查过，没有写错键的；仓库外有人自己写了配置的，升级时会当场看到报错。
- 键名没错、意思写错的查不出来。字段名写成一个不存在的名字，一行都匹配不上，只会少给；`equals` 填错值、或字段名写成另一个存在的字段，可能多给。
- 有权改配置的人故意把规则写宽，不防。
- 在代码里刻意构造的对象（不可枚举的键、Symbol 键、Proxy）带进来的多余内容查不出来，会被丢掉。从配置文件读出来的对象不会是这种。
- 不经过 `loadRbacConfig`、自己在代码里拼规则对象的，不在这次检查范围内。
要你定的：1 张卡（D1：和已冻结的 00 怎么连，推荐「按增补连」，选错不难退）。agent 另外自定了 3 项，见决策卡文件的「agent 自定」，你可以推翻。
怎么算做完：
1. 规则里有不认识的键，加载配置报错，拿不到配置（验收 1）
2. 报错里读得出哪个角色、第几条、哪个键（验收 2）
3. 一份配置里好几处写错，一次全报出来，不用改一处跑一次（验收 3）
4. 报错里不带写错的那个键的值（验收 4）
5. 写对的配置照常加载，演示系统自带的配置照常加载（验收 5）
6. 从 JSON 文本读进来的配置里，名字叫 `__proto__` 的键同样被拒绝（验收 6）

## 外部依据
- 校验库 zod 4.6.7 的严格对象遇到不认识的键会拒绝，报错带位置和键名、不带值；`JSON.parse` 产生的 `__proto__` 自有键也算不认识的键。E1

## 接口
签名和类型都不变，变的只是 `loadRbacConfig` 接受哪些输入。

```ts
// packages/core/src/rbac.ts
export function loadRbacConfig(input: unknown): RbacConfig;
export type RowRule = { field: string; equals: string | number };
```

实现位置：`packages/core/src/rbac.ts` → `rowRuleSchema`、`loadRbacConfig`

权限配置的完整形状（这次不改，列在这里是为了写测试时有据可依）：

```text
RbacConfig   = { roles: { <角色名>: RoleRule } }                 顶层只有 roles 一个键
RoleRule     = { tools, rows?, mask?, approval?, approver? }     只有 tools 必填
tools        = "*" 或 工具名字符串的数组
rows         = RowRule 的数组；RowRule = { field: 非空字符串, equals: 字符串或数字 }
mask         = 字段名字符串的数组（条目是字符串，不是对象）
approval     = 审批条目的数组；审批条目 = 工具名字符串，或 { tool: 工具名, when: 审批条件 }
审批条件     = { field 或 signal: 名字, gt / gte / lt / lte 四选一: 数字 }，或 { anyOf: [审批条件…] }，或 { allOf: [审批条件…] }
approver     = 布尔
```

一份合法的最小配置：`{ roles: { r: { tools: "*", rows: [{ field: "owner", equals: "$self.userId" }] } } }`。验收里说的「多了某个键」，都是指在一份合法配置上只加这一个键。返回值的形状和输入相同，行规则在 `返回值.roles[角色名].rows`。

`rows` 的每一条只允许 `field`、`equals` 两个键。出现别的键时 `loadRbacConfig` 抛错，不返回配置。抛出的错误的 `message` 文本里有：

- 位置：`roles`、角色名、`rows`、这一条在数组里的下标（从 0 数）；
- 每个不认识的键的名字。

`message` 里没有那些键的值。验收里说 `message` 里「有」或「没有」某个词，都按子串判断（`message.includes(词)`）；位置各部分的格式、顺序、分隔符不规定。「报错里不带值」只指 `message` 这段文本。

### 迁移和回退
只收紧，不改格式：以前合法的配置（每条规则只有 `field`、`equals`）现在照样合法，结果相同。以前带多余键还能加载的配置，现在加载失败，要删掉或改对那些键。回退就是撤掉这次提交，没有存盘数据要迁移，也没有回不去的点。上线不算这份 spec 的完成条件。

## 对 00 的增补
00「接口」一节「2. 权限配置」里写着「`rows` 的条目例外，里面不认识的键不报错，被悄悄丢掉」。这份 spec 实现后，这个例外不再存在，那一段应读作：

`rows`、`mask`、`approval` 不写就是空数组，`approver` 不写就是 false。权限配置每一层对象上不认识的键都拒绝：顶层、角色、`rows` 的条目、写成 `{ tool, when }` 的审批条目、审批条件。

## 一直要成立的规矩
- 权限配置里是对象的一共五层：顶层、角色、`rows` 的条目、写成 `{ tool, when }` 的审批条目、审批条件。在一份合法配置的任何一层上多加一个不认识的键，`loadRbacConfig` 都抛错。（`mask` 的条目和写成字符串的审批条目不是对象，不在其内。）

## 防谁和怎么定级
- 保护什么：行过滤的范围，也就是一个角色经这里能读到、能改到哪些行。
- 边界：`loadRbacConfig` 的输入。它由部署的人写，是可信的人写的、可能写错的内容。
- 防谁：防写配置的人手误或记错写法，不是防恶意输入。
- 不防什么：键名对、值的意思错（字段名拼错、`equals` 填错值）；绕过 `loadRbacConfig` 手拼的规则对象；经过它、但用不可枚举键、Symbol 键、Proxy 刻意构造的对象；拿到配置写权限的人故意写宽规则。
- 资源预算：无。校验只在加载配置时跑一次，不在请求路径上。
- 定级表：
  - blocker：带不认识的键的 `rows` 条目仍然加载成功；顶层或角色层因为这次改动变成不拒绝不认识的键（角色上把 `rows` 拼错会变成没有行过滤）；写对的配置加载不了、加载结果变了。
  - major：报错里读不出角色、条目下标或键名；多处写错只报出一部分；报错带出了键的值；审批条目或审批条件因为这次改动变成不拒绝不认识的键。
  - 建议：报错文字的措辞；只有手拼对象、不可枚举键或 Symbol 键这类刻意构造才出现的情形。

## 验收标准
1. （复现）一条 `rows` 规则写成 `{ field: "amount", op: "lt", equals: 1000 }`，`loadRbacConfig` 抛错，不返回配置。
2. 配置里角色 `clerk` 的 `rows` 有两条，第 1 条合法，第 2 条（下标 1）多了键 `operator`，抛出错误的 `message` 里同时有 `roles`、`clerk`、`rows`、`1` 和 `operator`。
3. 一份配置里角色 `alpha` 的第 1 条多了 `operator` 和 `matchMode` 两个键，角色 `bravo` 的第 1 条多了 `pattern`，一次调用抛出的错误 `message` 里 `alpha`、`bravo`、`operator`、`matchMode`、`pattern` 都在。
4. 一条规则多了键 `op`，值是 `"SENTINEL-7f3a"`，抛出错误的 `message` 里没有 `SENTINEL-7f3a`。
5. 一个角色的 `rows` 写三条合法规则，`equals` 分别是 `"$self.userId"`、普通字符串 `"open"`、数字 `42`，`loadRbacConfig(输入).roles[角色名].rows` 和输入的 `rows` 深度相等。另外，`packages/server/src/systems.ts` 的 `createRuntimeSystems({ demoEnabled: true })` 是同步函数，不需要数据库或别的环境，调用它不抛错。
6. 把 `{"roles":{"r":{"tools":"*","rows":[{"field":"a","equals":1,"__proto__":{"x":1}}]}}}` 这段文本用 `JSON.parse` 读成对象后交给 `loadRbacConfig`，抛错，`message` 里有 `__proto__`。

## 开放问题
（无）

## 修订记录
从 ready 起每次改动记一行：日期 · 哪一节 · 为什么 · 相关的提交号或 PR 号。
- 2026-12-04 · 给你看的一页、防谁和怎么定级 · 评审建议写明：刻意构造的对象（不可枚举键、Symbol 键、Proxy）不在检查范围内（澄清，不改要求） · 21de5b3 的评审
