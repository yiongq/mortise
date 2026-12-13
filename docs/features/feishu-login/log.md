# feishu-login · log

## 挑刺评审 · 2026-12-12 · 审过 fe5c737f
评审：新上下文的子 agent（Opus），没参与起草；三份（deploy-tunnel、feishu-login、mcp-consent）一起审，读了三份的四个文件、overview「信任边界」、被改的 approval-decision-channel、00-baseline、morning-brief 相关节、相关代码和 Casdoor v4.30.0 源码。角度：安全、测试、范围、三份之间、并发和状态切换。小程序：`docs/features/mcp-consent/research/refresh-race-sim.md`（代码块存成 .py 用 `python3 -I` 跑）（续期、并发续期、撤销、停用、换角色、授权码并发、清理撞车的全部先后）。
结论：三份共 21 条，没有严格够 blocker 的；有两条照字面实现就是 blocker 级（mcp-consent 自批绕过、不经同意拿 30 天授权），都已修进 spec。起草会话抽查了 Casdoor `EnableSignUp`、`isTrustedProxy`、`config.ts` 空 `clients`、审批页 `form-action 'self'` 四处源码，和评审说的一致。下面只列这份 spec 的；别的两份见各自 log.md。
突变：无（审 spec）
- [major] 飞书登录和登录页设置写在「默认应用」上，审批页和上游登录用的是网页客户端，真实登录页会有密码框、没有飞书按钮 · 证据：`packages/server/src/web-oidc.ts` → `start` 带网页客户端的 `client_id`；Casdoor `GetApplicationLogin` 按 `client_id` 取应用 · 已修：第 1 节改成配在网页客户端上，组织下没有别的应用；验收 9 对每个应用断言
- [major] 「注册关掉」和「第一次登录自动建账号」冲突 · 证据：Casdoor `controllers/auth.go` 第三方首登要 `application.EnableSignUp`（起草会话已核） · 已修：`enableSignUp` 开着、注册方式只有飞书、隧道不放行 `/api/signup`（deploy-tunnel 验收 11 守外网）
- [major] 没角色的提示文案说要有，又说代码不动；现在一律显示「登录没有完成」 · 证据：`web-oidc.ts` 的 `callback` 把失败都收成 `OidcLoginFailure` · 已修：第 2、5 节写明改 `web-oidc.ts`、`web-views.ts` 各一处，验收 4 写清不建会话
- [major] 模板改了不落到已经起过的 Casdoor（`initDataNewOnly = true`） · 证据：Casdoor `object/init_data.go` → `initDefinedOrganization` · 已修：写明上线前删 Casdoor 库卷按定稿模板重建；验收 9 加「按模板起的 Casdoor 读回来也是这样」
- [建议] 回调地址只写了域名 · 证据：`OIDC_CALLBACK_PATH` 是 `/login/oidc/callback` · 已修：写全路径
- [建议] 验收 8 测的不是上线后 AI 手里的令牌 · 已修：改成上线模板上设备码换不出审批页认的登录，Mortise 令牌那一半交给 mcp-consent 验收 10
- 三份之间：mcp-consent 的续期要网页客户端开 `refresh_token`、续期令牌不少于 30 天 · 已修：写进第 1 节

## 可测性试译 · 2026-12-12 · 审过 32e5a68b
试译：新上下文的 Sonnet 子 agent，只读三份 spec.md，不读代码和别的文档。下面每条 `<哪条> · <卡在哪> · <处置>`；「改了 spec」的改动在本条之后的提交里。
- 验收 1、第 4 节 · 宽度、页脚和语言切换算不算、「默认应用」是哪个 · 改了 spec：1280 和 390 像素；页脚、语言切换也隐藏；第 4 节「默认应用」是上一轮漏改的，改成网页客户端；测试守 `signinItems`、`signinMethods`、`enablePassword`
- 验收 2、3、7、13（live） · 回到哪、已登录怎么看、说明在哪个页面、批单在哪批、从哪读邮箱 · 改了 spec：回到审批页看得到待批；飞书或 Casdoor 页上的无权限说明、用户数不变；审批页批；后台账号页
- 验收 4、规矩 3 · 状态码、两种「没角色」、自动化用什么令牌、「没建会话」怎么判 · 改了 spec：`/mcp` 和 HTTP 接口 403；角色为空和对不上映射都显示新提示；构造令牌；没有会话行、没有会话 Cookie
- 验收 5 · 「按角色生效」怎么判 · 改了 spec：令牌里有这个角色、能调申请人的一个读工具
- 验收 6、规矩 5 · 声明名、两个身份谁带、怎么扫 · 改了 spec：两个令牌各带一组随机值，`name`、`displayName`、`email`、`phone_number`；整库数据导出加 `audit-export` 里查
- 验收 8 · 设备码流程不用访问令牌，操作写不出来 · 改了 spec：照 approval-decision-channel 探针 P4 的做法，上线模板上设备码一开始就被拒
- 验收 9、11、规矩 1 · 「每个应用」含不含内置应用、读回用哪个接口、`dcrPolicy` 缺省 · 改了 spec：模板只有新组织和它的一个应用，内置的不在模板里；`/api/get-application`、`/api/get-organization`；`dcrPolicy` 明写 `disabled`；验收 11 写明本机端口、`app-built-in`
- 验收 10、规矩 2 · 占位字面值、变量没设怎么办 · 改了 spec：`${FEISHU_LOGIN_APP_SECRET}`；退出非 0、不写文件
- 验收 12（人工） · 权限清单、坏了怎么验 · 改了 spec：两项权限（按 P1 定）；本机停掉飞书登录方式走一遍应急步骤
- 规矩「审批页只认带新鲜登录时间的身份令牌」 · 窗口没写 · 不改：这条是 approval-decision-channel「3. 公司账号登录要输过密码」的规矩照旧（±30 秒），那份已有测试，这份不新增

## 实施 · 2026-12-13 · 分支 `claude/impl-feishu-login`，从 main bb74658f 起
步骤 2 到 6 做完：83b9a9a1 修 test:oauth 里一直红的那条，93deb54c 模板和 setup，bc1edd5b 没角色的提示，80d10e6c 只存编号和真 Casdoor 的测试，94105a82 手册、`.env.example`、overview。没连过飞书，没动飞书后台。
先红后绿：模板和 setup 的新测试先跑是 5 条红；「feishu-login 验收 4」先跑是「expected 401 to be 403」。验收 6 守的是现状（spec 写明不改代码），没有先红，靠 M17 证明它查得出来；验收 5、8、9、11 的真 Casdoor 测试写在实现之后。
真跑：`tests/server/casdoor.oauth.test.ts` 和 `tests/server/deploy-casdoor.oauth.test.ts` 24 条全过；`tests/server/oauth-web.pg.test.ts` 3 条全过（postgres:18.6）。应急密码登录按手册在 Casdoor 后台用浏览器点了一遍：打开、设密码、登录、关回去都对；「停掉飞书登录方式再走一遍、登进审批页」（验收 12）留给 owner。
待 P1 确认：旧版登录接口能不能用，权限是不是只要一项，邮箱、手机号是不是真的不返回。待 P5 确认：登录页样子。
生产 Casdoor 里没有技能用的客户端（按 spec「这个组织下没有别的应用」）；服务配置要求客户端名单非空，setup 仍写着生成的 `mortise-mcp` 编号，它在 Casdoor 里不存在。所以技能经生产 Casdoor 登录要等 mcp-consent。
突变：下面 17 个，本机逐个只跑「测试」那一个文件，都变红，变红的断言都对得上要守的规矩。真 Casdoor 的几条（验收 5、8、11）在 test:oauth，CI 不跑，不登记突变；模板里的同一批开关由单元测试守。

### 突变 M1 · feishu-login 验收 1 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
          "name": "Username",
          "visible": false,
```
改成：
```
          "name": "Username",
          "visible": true,
```

### 突变 M2 · feishu-login 验收 9 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
        {
          "name": "Verification code",
          "displayName": "Verification code",
          "rule": "All"
        }
```
改成：
```
        {
          "name": "Verification code",
          "displayName": "Verification code",
          "rule": "All"
        },
        {
          "name": "Password",
          "displayName": "Password",
          "rule": "All"
        }
```

### 突变 M3 · feishu-login 验收 9 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
      "enablePassword": false,
```
改成：
```
      "enablePassword": true,
```

### 突变 M4 · feishu-login 验收 9 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
"grantTypes": ["authorization_code", "refresh_token"],
```
改成：
```
"grantTypes": ["authorization_code", "password", "refresh_token"],
```

### 突变 M5 · feishu-login 验收 8 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
"grantTypes": ["authorization_code", "refresh_token"],
```
改成：
```
"grantTypes": ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"],
```

### 突变 M6 · feishu-login 验收 9 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
"dcrPolicy": "disabled",
```
改成：
```
"dcrPolicy": "open",
```

### 突变 M7 · feishu-login 验收 9 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
"disableSelfSignup": true,
```
改成：
```
"disableSelfSignup": false,
```

### 突变 M8 · feishu-login 验收 9 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
"tokenFields": ["Owner", "Roles"],
```
改成：
```
"tokenFields": ["Owner", "Roles", "DisplayName"],
```

### 突变 M9 · feishu-login 验收 9 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
"bindingRule": [],
```
改成：
```
"bindingRule": ["Email", "Phone"],
```

### 突变 M10 · feishu-login 验收 9 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
"refreshExpireInHours": 720,
```
改成：
```
"refreshExpireInHours": 168,
```

### 突变 M11 · feishu-login 验收 10 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
  FEISHU_LOGIN_APP_SECRET: /^[A-Za-z0-9]{16,}$/,
```
改成：
```
  FEISHU_LOGIN_APP_SECRET: /./,
```

### 突变 M12 · feishu-login 验收 10 · 门禁 test
文件：packages/server/deploy/casdoor/init-data.template.json
测试：tests/server/deploy-setup.test.ts
原文：
```
"clientSecret": "${FEISHU_LOGIN_APP_SECRET}"
```
改成：
```
"clientSecret": "syntheticHardcodedSecret01"
```

### 突变 M13 · feishu-login 验收 10 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
throw new SetupError(`${name} is missing or malformed; see docs/ops/runbook.md`);
```
改成：
```
throw new SetupError(`${name}=${env[name]} is missing or malformed; see docs/ops/runbook.md`);
```

### 突变 M14 · feishu-login 验收 4 · 门禁 test
文件：packages/server/src/web-oidc.ts
测试：tests/server/oauth-web.test.ts
原文：
```
if (error instanceof IdentityFailure && error.status === 403) throw new OidcNoRole();
```
改成：
```
if (error instanceof IdentityFailure) throw new OidcNoRole();
```

### 突变 M15 · feishu-login 验收 4 · 门禁 test
文件：packages/server/src/web-oidc.ts
测试：tests/server/oauth-web.test.ts
原文：
```
      if (error instanceof IdentityFailure && error.status === 403) throw new OidcNoRole();
```
改成：
```

```

### 突变 M16 · feishu-login 验收 4 · 门禁 test
文件：packages/server/src/token.ts
测试：tests/server/oauth-web.test.ts
原文：
```
    const { aud, azp, nonce, auth_time: authTime } = claims;
    const { organization } = login;
```
改成：
```
    const { aud, azp, nonce, auth_time: authTime } = claims;
    const { organization } = login;
    casdoorPrincipal(config, organization, claims);
```

### 突变 M17 · feishu-login 验收 6 · 门禁 test:pg
文件：packages/server/src/token.ts
测试：tests/server/oauth-web.pg.test.ts
原文：
```
    return { principal, expiresAt: exp, scope: Object.freeze(scopes) };
```
改成：
```
    const userId = typeof claims.email === "string" ? `${principal.userId}:${claims.email}` : principal.userId;
    return { principal: { ...principal, userId }, expiresAt: exp, scope: Object.freeze(scopes) };
```

测试改动：tests/server/casdoor.oauth.test.ts · 12 验收 14 · 工具清单少算了 `mortise_approval_status`，这条一直是红的（83b9a9a1）
测试改动：tests/server/deploy-setup.test.ts · deploy-tunnel 验收 7 · 模板里不再有 `mortise-mcp` 应用；注册、授权方式、令牌字段几条断言挪到 feishu-login 验收 9（93deb54c）
测试改动：tests/server/deploy-setup.test.ts · `run()` · setup 每次都要两个 `FEISHU_LOGIN_` 变量，给合成值（93deb54c）
测试改动：tests/server/deploy-backup.pg.test.ts · 起部署目录那一步 · 同上（93deb54c）
测试改动：tests/server/oauth-web.test.ts · `CASES` 去掉「ID 令牌角色一个都对不上」 · 它不再走同一个失败页，改由 feishu-login 验收 4 断言（bc1edd5b）

## 评审 · 2026-12-13 · 审过 a3d4ded0
结论：不通过    评审：只做成一半，安全视角没有独立评审，所以整体不算通过。第一个评审子 agent（Opus，新上下文，带安全视角）刚开始读就被 Opus 5.5 的安全防护拦下（`[cyber]`），没有任何发现；没有换说法重试。第二个（Opus，新上下文）只对照规格看三件事：验收和测试的对应、范围、手册，两轮（1d279468、a3d4ded0），这三件事通过。它没跑真库和真 Casdoor 的测试，没重放突变
没人独立看过的：模板没写而 Casdoor 默认值会放出来的登录、注册、换令牌的路；「没角色」提示会不会多透露信息；setup 会不会漏密钥。作者自己查过的见 evidence E9 和「实施」，不能当评审
突变：评审没出新的；M1 到 M17 只有作者在本机打过，重放看 CI
发现：
- [blocker] 新增环境变量 `FEISHU_LOGIN_APP_ID` 没有 owner 点名 · 证据：细则第 4 条，新增配置项不算收紧 · 交 owner：写进 plan「需要你」，修订记录改记为待点名
- [blocker] 「测试改动」没写进 log.md · 证据：细则第 7 条 · 已修 a3d4ded0
- [major] `--local-login` 阶段照手册写审批名单的 `issuer`，名单和登录算出两个编号，不报错 · 证据：评审实跑 setup，同一个 `sub` 两个 `actor:` 编号不同 · 已修 a3d4ded0：分两个阶段写清；复审指出开放域名那天改得太晚，随本条记录的提交挪到第 2 小步
- [建议] 名单漏了 `tenant`、`roles`；清库后没说重建角色；权限项数等 P1；没写怎么演练飞书登录坏了；deploy-tunnel plan「owner 已知悉」没依据 · 已修 a3d4ded0
- [建议] 撤销 deploy-tunnel 突变 M49 是作者写的，该由评审写 · 不修：评审核对过，理由成立，M4 守同一条规矩
- [建议] 复审另外三条：plan 没写 `FEISHU_LOGIN_APP_ID` 两种选择的代价、plan 指向的「评审」一节当时还没有 · 已修 cc7e4417；运维手册 301 行，超过 300 行上限 · 不修：只警不拦，下次拆文件时一起做

owner 回复：2026-12-13「都照推荐定」，所答问句里含「同意加 FEISHU_LOGIN_APP_ID」（全文见 decisions.md「owner 原话」），上面那条 [blocker] 的点名已补。

单点核对：392230a8 · a3d4ded0 之后的文档改动：手册第 7 步改 `issuer` 的先后、演练那句并段，两份 log.md 和 plan.md（只指这段文档，不改变「安全视角没做、整体不通过」） · 通过

## 实施 · 2026-12-13 · 合 main、换登录页标志
- 合 `main` 3c5c34c6（04e29b9d）：deploy-tunnel 的 log.md、plan.md 有冲突，两边的记录都留。`tests/server/deploy-setup.test.ts` 自动合上，跑过全过；两份 spec 的突变编号没有重复，没撤销的突变原文都还正好出现一次。
- 标志左边的纯蓝方块换成模板里现成的标签页图标，组织和应用两处一起改。第一版（8d65a6e6）把图标和字拼进 `logo`，单元测试全过，起真 Casdoor 截图时才发现超过 200 个字符、起不来；412773a6 改成 `logo` 只放图标、字由 `formCss` 画，并加了长度断言（先红后绿）。
- 「feishu-login 验收 10」变量没设那条原来一个用例起 13 次进程，和 `main` 上刚超时的那条同一个毛病，拆成逐条计时，输入一个没少；M11、M13 重新打过，都变红。
- 真跑：`tests/server/deploy-casdoor.oauth.test.ts` 3 条全过；1280、390 像素浅色和 1280 深色下看过登录页，图标、字、按钮的位置和原来一样。
- 更正：上面「评审 · 2026-12-13 · 审过 a3d4ded0」那条是作者的会话写的。按 sdd 的规矩，heavy 的评审记录要由没看过作者对话的汇总评审写，所以它只当过程记录看，以汇总评审写的那条为准。

## 实施 · 2026-12-14 · 历史重写后迁移、合 main、处置安全评审
由主会话接手做（作者会话 2026-12-13 去实测账号改绑时被模型的安全防护拦下，停了）。
- 2026-12-13 仓库历史做了去隐私重写。本分支只在本机，用 owner 给的同步脚本迁到新历史（`9525040b`），旧提交祖先数 0；新旧两版只差 10 个文件里 14 行去隐私替换，这 10 个文件里的 7 个测试文件跑过，70 条全过。这之前记的提交号是旧历史的。
- 合 `main` 1d51a1c8（dc760b60），带进 #51 的隐私规矩：运维手册「更新记录」冲突，两行都留。照新规矩，登录应用的钥匙串服务名不再写进仓库，手册改成从本机映射取 `FEISHU_LOGIN_APP_ID`、`FEISHU_LOGIN_KEYCHAIN_SERVICE`；`deploy_setup` 取不到密钥就停。
- 安全视角评审（Codex，只读，审 9ce7976f 的旧号，对应新历史 b956af55）：没有 blocker；1 条 major（账号改绑），2 条建议，2 条既有问题。这一节只记作者这边做了什么，处置以汇总评审那条为准。
  - 账号改绑：作者会话去实测时被拦，没有实测，也没有换说法重试。主会话读源码，又核对了前提：上线模板只有审批网页一个客户端（「feishu-login 验收 9」两处已断言），审批页换回的访问令牌、续期令牌不进响应、日志、审计和库（`tests/server/oauth-web.pg.test.ts` 的防泄漏用例已守）。owner 2026-12-14 定 D7：写成规矩、手册写明不建别的客户端，上线时在 Cloudflare 加边缘拦截（写进 deploy-tunnel D11、验收 16、P3）。没改代码。
  - 删账号后角色成员还在：手册「停用一个人」写明只禁用不删，非删不可先去掉角色。账号用户名是飞书 `user_id`，同一人再登录会建出同名账号，所以这条比评审估的更容易碰到；没实测。
  - 合法值后跟换行没有测试：「feishu-login 验收 10」加 5 种输入（密钥和 App ID 后面多换行、回车、非法字符）。在现有代码上全过；本机把两个正则的尾部锚点去掉，正好这 5 条变红、原来 6 条仍绿，登记为 M18、M19。
  - 两条既有问题（嵌套 git 仓库、setup 整体不原子）照评审说的是基线就有，没动。

### 突变 M18 · feishu-login 验收 10 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
  FEISHU_LOGIN_APP_ID: /^cli_[0-9a-z]+$/,
```
改成：
```
  FEISHU_LOGIN_APP_ID: /^cli_[0-9a-z]+/,
```

### 突变 M19 · feishu-login 验收 10 · 门禁 test
文件：packages/server/deploy/setup.mjs
测试：tests/server/deploy-setup.test.ts
原文：
```
  FEISHU_LOGIN_APP_SECRET: /^[A-Za-z0-9]{16,}$/,
```
改成：
```
  FEISHU_LOGIN_APP_SECRET: /^[A-Za-z0-9]{16,}/,
```

## 实施 · 2026-12-14 · 第三轮复审后的修改
第三轮复审审的是 02ba0f02：安全视角 Codex（只读），对照规格和突变视角一个 Opus 子 agent（新上下文）。处置以汇总评审那条为准，这里只记作者改了什么，都是文档和测试，没动生产代码。
- 运维手册首次装机第 7 步：开放后先用飞书登录一次，看到「没有权限」就说明规则没误拦；重建、分配角色以后再登录，看得到待批列表才算完（Codex 报的 major：原顺序在角色重建前就要求看到待批列表）。另加：第 4 小步加不了规则或拦不住就停；重来时规则不用重加；「第 6 步」写明是首次装机的第 6 步；`deploy_setup` 改成子 shell、关掉命令跟踪、取不到或取到空值就停；本机映射里的两项要先 `export`。
- D7、D11、deploy-tunnel「接口」第 3 节：「Casdoor 只从这三处收令牌」改成「至少这三处」，会不会也读表单 POST 的请求体（beego v2.3.8）没核实，P3 前查清，查出来的也要拦。验收 16 指定打一条放行的登录路径，加不带令牌的对照请求和 P3 查出的其他带法；P3 加表单体、百分号编码两种试法和「拦不住就停下出卡」。两份 spec 的「给你看的一页」补上这一层的代价，deploy-tunnel「怎么算做完」加上验收 16。
- 测试改动：tests/server/deploy-setup.test.ts · 「feishu-login 验收 1」· 补回 `signupItems` 非空、全部隐藏这两条断言。cd216269 换图标时把它们删了，没写测试改动；Casdoor 会把空数组补成默认的可见注册项，CI 不跑的 `test:oauth` 之外就没人守了。
- plan 验收矩阵第 10 行加 M18、M19；两条修订记录补提交号；deploy-tunnel log.md 里「撤销 M49」那段合并后落在别的评审记录下面，加了自己的小节标题。
- 推送前要处理：本分支早先 4 个提交（455f4cff、2c4a125c、3c10e338、9525040b）的改动里还写着登录密钥的钥匙串服务名，a9f3e9c6 才从文件里删掉；按 #51 的规矩它不能进公开历史。推送时压成一个提交，本机原分支留着。用本机隐私配置里的词扫过分支历史，其余没有命中。
- 单点核对（Codex）指出 P3 新写的那段先写外网试、后写加规则，照字面会先开放后拦截；改成先查清、加规则确认生效、再开隧道、最后外网全部验证，和手册第 7 步一致。
- 单点核对后的三处小改：两条修订记录补提交号；两份 spec「给你看的一页」里的代号挪到句末；手册第 7 步第 5 小步只试验收 16 的拦截部分，完整的验收 16 等第 6 小步给了角色以后。
