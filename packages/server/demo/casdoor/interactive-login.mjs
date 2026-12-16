// 只给 demo:web 使用。保留 Casdoor 原生的输入框、自动登录选择、提交和错误提示。
const svg = (source) => "data:image/svg+xml," + encodeURIComponent(source);
const brand = (color) =>
  svg(`<svg xmlns="http://www.w3.org/2000/svg" width="122" height="28" viewBox="0 0 122 28">
  <path fill="#3ecf8e" fill-rule="evenodd" d="M2 7 7 2H26V21L21 26H2Z M7 10H16V23H7Z"/>
  <path fill="#3ecf8e" opacity=".42" d="M7 10H11V19H16V23H7Z"/>
  <text x="36" y="21" fill="${color}" font-family="Arial,sans-serif" font-weight="700" font-size="22">Mortise</text>
</svg>`);

const intro = `<div class="demo-intro">
  <h1>登录审批台</h1>
  <p>使用演示主管账号 <strong>mgr-a</strong> 审批两张维修单。</p>
</div>`;
const hint = `<p class="demo-hint">打开启动终端提示的 <code>reviewer-password</code> 文件，复制其中的临时密码。</p>`;

const css = `
.login-background {
  background-color:var(--background);
  background-image:radial-gradient(ellipse at 50% 15%, #3ecf8e12, transparent 55%);
}
.login-content > div {max-width: 452px}
.login-panel:not(.login-panel-bleed) {
  border-radius:18px;
  box-shadow:0 18px 56px #00000012, 0 2px 6px #00000008;
}
.login-logo-box {justify-content:space-between; align-items:center; margin-bottom:28px}
.login-logo-box::after {
  content:"本地演示";
  font-size:12px;
  font-weight:600;
  color:color-mix(in srgb, #3ecf8e 48%, var(--foreground));
  background:#3ecf8e18;
  padding:4px 10px;
  border-radius:6px;
}
.demo-intro {text-align:left; margin-bottom:24px}
.demo-intro h1 {font-size:26px; font-weight:650; line-height:1.4; letter-spacing:-.02em}
.demo-intro p, .demo-hint {text-align:left; font-size:14px; line-height:1.65; color:var(--muted-foreground)}
.demo-intro p {margin-top:6px}
.demo-intro strong, .demo-hint code {color:var(--foreground); font-family:ui-monospace,monospace}
.demo-hint {font-size:13px; margin-top:-8px; overflow-wrap:anywhere}
.login-form input {height:44px; font-size:16px; border-radius:9px}
.login-form input:focus-visible {border-color:#26ac75; box-shadow:0 0 0 3px #3ecf8e30}
.login-form .login-button {height:46px; font-size:15px; font-weight:650; color:#082b1c; background:#3ecf8e; border-radius:9px}
.login-form .login-button:hover {background:#63dfa7}
`;

export function styleInteractiveLogin(data) {
  const app = data.applications.find((a) => a.name === "mortise-web-a");
  data.organizations.find((org) => org.name === app.organization).languages = ["zh"];
  app.title = "登录审批台 · Mortise 本地演示";
  app.displayName = "Mortise";
  app.logo = brand("#16241f");
  app.logoDark = brand("#ededed");
  app.themeData.colorPrimary = "#27b67b";
  app.formCss = app.formCssMobile = css;
  app.signinItems = [
    { name: "Logo", visible: true },
    { name: "Languages", visible: true },
    { name: "Text 1", visible: true, customCss: intro },
    { name: "Username", visible: true, label: "演示账号", placeholder: "mgr-a" },
    { name: "Password", visible: true, label: "临时密码", placeholder: "输入本轮演示密码" },
    { name: "Text 2", visible: true, customCss: hint },
    { name: "Forgot password?", visible: false },
    { name: "Login button", visible: true, label: "登录并查看待审批单" },
  ];
}
