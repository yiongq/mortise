// Interpolate only the validated scalars. The report must work from disk without a server.
export function renderReport({ id, first, retry, rows, verifiedThrough }) {
  if (
    typeof id !== "string" ||
    !/^demo-[0-9]+$/.test(id) ||
    first !== "ok" ||
    retry !== "replayed" ||
    rows !== 1 ||
    typeof verifiedThrough !== "string" ||
    !/^[1-9][0-9]*$/.test(verifiedThrough)
  ) {
    throw new Error("Invalid automatic demo report");
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>写入与重试 · Mortise 自动演示</title>
  <style>
    * { box-sizing: border-box }
    :root { color-scheme: dark; --mint: #56dca1; --line: #303432; --muted: #a9b2ae }
    body { margin: 0; background: #121413; color: #f0f4f1; font: 15px/1.65 system-ui, "PingFang SC", sans-serif }
    main { max-width: 916px; margin: auto; padding: 0 32px 48px }
    header, .brand, .hero, .summary, li, footer { display: flex; align-items: center }
    header, .hero, .summary, li { justify-content: space-between }
    header { height: 80px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 14px }
    .brand { gap: 10px }
    .brand b { font-size: 21px; color: white; letter-spacing: -.6px }
    .brand span { border-left: 1px solid #404542; padding-left: 14px; margin-left: 4px; line-height: 1.2 }
    .hero { margin: 32px 0; gap: 12px }
    h1, h2, p, ol { margin: 0 }
    h1 { font-size: clamp(27px, 4vw, 38px); letter-spacing: -.035em; line-height: 1.35 }
    p { color: var(--muted); margin-top: 9px }
    .diagram { width: 31%; flex: none; background: radial-gradient(ellipse, #23433570, transparent 70%) }
    section { overflow: hidden; border: 1px solid #363d39; border-radius: 16px; background: #1a1d1b }
    .summary, li, footer { padding: 22px 28px; gap: 12px; flex-wrap: wrap }
    .summary { background: #202622; border-bottom: 1px solid #363d39 }
    .summary b { font: 500 16px ui-monospace, monospace; overflow-wrap: anywhere }
    .summary span { display: block; font-size: 13px; color: var(--muted); margin-bottom: 4px }
    strong { font-size: 24px; line-height: 1; color: var(--mint) }
    ol { list-style: none; padding: 0 }
    li { position: relative; padding-left: 68px; min-height: 110px }
    li + li, footer { border-top: 1px solid var(--line) }
    li::before { content: ""; position: absolute; left: 31px; top: 32px; width: 10px; height: 10px; border: 2px solid currentColor; background: #1a1d1b; border-radius: 50%; z-index: 1 }
    li:first-child::after { content: ""; position: absolute; left: 37px; top: 44px; height: calc(100% - 10px); border-left: 1px dashed #58635d }
    li:first-child { color: var(--mint) }
    li:last-child { color: #a7c5ff }
    h2 { font-size: 18px; color: #f0f4f1 }
    li p { margin-top: 4px }
    code { font: 600 15px ui-monospace, monospace; padding: 6px 11px; border-radius: 6px; background: #233a30 }
    li:last-child code { background: #263143 }
    footer { font-size: 14px; background: #171a18 }
    footer svg { color: var(--mint) }
    footer span { flex: 1; overflow-wrap: anywhere }
    .note { font-size: 13px; margin-top: 18px }
    @media(max-width: 650px) {
      main { padding: 0 18px 28px }
      header { height: 64px; font-size: 12px }
      .brand { gap: 6px }
      .brand b { font-size: 18px }
      .brand span { padding-left: 9px }
      .diagram { display: none }
      .summary, footer { padding: 18px }
      li { padding: 18px 18px 18px 44px; gap: 8px }
      li::before { top: 26px; left: 17px }
      li:first-child::after { top: 38px; left: 23px }
      code { font-size: 13px }
    }
  </style>
</head>
<body>
<main>
  <header>
    <div class="brand">
      <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#3ecf8e" fill-rule="evenodd" d="M1.5 6 6 1.5H22.5V18L18 22.5H1.5Z M6 9H13.5V19.5H6Z"/>
      </svg>
      <b>Mortise</b><span>自动演示</span>
    </div>
    <span>本机 · 合成数据</span>
  </header>
  <div class="hero">
    <div>
      <h1>重试没有重复写入</h1>
      <p>审批通过后，同一请求发送了两次。数据库里只新增了一行。</p>
    </div>
    <svg class="diagram" viewBox="0 0 260 140" fill="none" stroke-linejoin="round" aria-hidden="true">
      <g stroke-width="1.6">
        <path d="M32 37H70Q80 37 87 47L98 61Q105 70 115 70H162" stroke="#56dca1"/>
        <path d="M32 103H70Q80 103 87 93L98 79Q105 70 115 70" stroke="#a7c5ff" stroke-dasharray="5 4"/>
        <g stroke="#56dca1" fill="#1f382d">
          <rect x="14" y="24" width="28" height="26" rx="6"/>
          <path d="M21 34H35M21 40H30M145 65L151 70L145 75"/>
          <circle cx="115" cy="70" r="4" fill="#56dca1"/>
        </g>
        <g stroke="#a7c5ff" fill="#232e40">
          <rect x="14" y="90" width="28" height="26" rx="6"/>
          <path d="M21 100H35M21 106H30"/>
        </g>
      </g>
      <g stroke="#57c390" fill="#193629">
        <path d="M161 82L202 62L243 82V95L202 116L161 95Z"/>
        <path d="M161 82L202 103L243 82M202 103V116"/>
        <path d="M161 63L202 43L243 63V76L202 97L161 76Z"/>
        <path d="M161 63L202 84L243 63M202 84V97"/>
        <path d="M161 44L202 24L243 44V57L202 78L161 57Z" fill="#287452"/>
        <path d="M161 44L202 24L243 44L202 65Z" fill="#56dca1"/>
        <path d="M202 65V78"/>
        <path d="M190 44L199 49L215 40" stroke="#174631" stroke-width="3"/>
      </g>
    </svg>
  </div>
  <section aria-label="写入和重试结果">
    <div class="summary">
      <div><span>记录编号</span><b>${id}</b></div>
      <div><span>实际写入</span><strong>${rows} 行</strong></div>
    </div>
    <ol>
      <li>
        <div><h2>首次执行</h2><p>写入成功，读回的记录与申请内容一致。</p></div>
        <code>${first}</code>
      </li>
      <li>
        <div><h2>同一请求重试</h2><p>直接返回首次执行的结果，没有新增记录。</p></div>
        <code>${retry}</code>
      </li>
    </ol>
    <footer>
      <svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.7" aria-hidden="true">
        <path d="M12 2L3 6V11Q3 18 12 22Q21 18 21 11V6Z M8 12L11 15L16 9"/>
      </svg>
      <span>审计链验签通过，已核验至第 ${verifiedThrough} 条记录</span>
    </footer>
  </section>
  <p class="note">本报告仅展示本次独立自动演示的结果。交互演示中的审批单请在审批台查看。</p>
</main>
</body>
</html>`;
}
