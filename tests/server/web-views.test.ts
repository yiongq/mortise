import type { ApprovalView } from "../../packages/core/src/approvals.js";
import { describe, expect, it } from "vitest";
import {
  WEB_CSS,
  WEB_TEXT,
  approvalStage,
  renderApprovalDetail,
  renderFailedList,
  renderLogin,
  renderMessage,
  renderPendingList,
} from "../../packages/server/src/web-views.js";

const now = new Date("2026-11-16T08:00:00.000Z");
const evil = `<script>alert(1)</script>"'&`;

function approval(over: Partial<ApprovalView> = {}): ApprovalView {
  return {
    id: "6f1c2d3e-4a5b-4c6d-8e7f-001122334455",
    system: "erp-demo",
    tool: "create_order",
    args: { note: evil, qty: 3 },
    initiatorId: "alice",
    status: "pending",
    createdAt: "2026-11-16T07:50:00.000Z",
    expiresAt: "2026-11-16T09:50:00.000Z",
    ...over,
  };
}

const s = async (h: unknown) => String(await h);
const forms = (out: string) =>
  (out.match(/<form\b[\s\S]*?<\/form>/g) ?? []).map((f) => f.replace(/\s+/g, " "));
const tagWith = (out: string, needle: string) =>
  (out.match(/<input\b[^>]*>/g) ?? [])
    .map((t) => t.replace(/\s+/g, " "))
    .find((t) => t.includes(needle));

function assertNoScript(out: string) {
  expect(out).not.toMatch(/<script/i);
  expect(out).not.toMatch(/\son[a-z]+=/i);
  expect(out).not.toMatch(/style=/i);
}

describe("03 验收 9: 页面可见性与自批拒绝 › 模板", () => {
  it("03 验收 9: 详情分别显示创建、决定和消费时间的渲染值", async () => {
    const out = await s(
      renderApprovalDetail({
        approval: approval({
          status: "approved",
          decidedAt: "2026-11-16T07:55:00.000Z",
          consumedAt: "2026-11-16T07:58:00.000Z",
        }),
        now,
      }),
    );
    for (const [label, value] of [
      ["创建时间", "2026-11-16 07:50:00 UTC"],
      ["决定时间", "2026-11-16 07:55:00 UTC"],
      ["核心执行时间", "2026-11-16 07:58:00 UTC"],
    ]) {
      expect(out).toMatch(new RegExp(`<dt>${label}</dt>\\s*<dd><time[^>]*>${value}</time></dd>`));
    }
  });

  it("转义参数原文、工具名和发起人，且页面不含脚本或内联样式", async () => {
    const out = await s(
      renderApprovalDetail({
        approval: approval({ tool: evil, initiatorId: evil, system: evil }),
        now,
        logoutCsrf: "c-logout",
        decisionCsrf: { approved: "c-a", denied: "c-d" },
      }),
    );
    assertNoScript(out);
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).not.toContain(evil);
  });

  it("只有等待审批且给了表单令牌时才出现两份各自绑定决定的表单", async () => {
    const id = approval().id;
    const pending = await s(
      renderApprovalDetail({
        approval: approval(),
        now,
        decisionCsrf: { approved: "c-a", denied: "c-d" },
      }),
    );
    expect(pending).toContain(`action="/approvals/${id}/decision"`);
    const decisionForms = forms(pending).filter((f) => f.includes("/decision"));
    expect(decisionForms).toHaveLength(2);
    expect(decisionForms.some((f) => /value="c-a"/.test(f) && /value="approved"/.test(f))).toBe(
      true,
    );
    expect(decisionForms.some((f) => /value="c-d"/.test(f) && /value="denied"/.test(f))).toBe(true);
    expect(decisionForms.some((f) => /value="c-a"/.test(f) && /value="denied"/.test(f))).toBe(
      false,
    );

    const noToken = await s(renderApprovalDetail({ approval: approval(), now }));
    expect(noToken).not.toContain("/decision");

    for (const status of ["approved", "denied", "expired"] as const) {
      const out = await s(
        renderApprovalDetail({
          approval: approval({ status }),
          now,
          decisionCsrf: { approved: "c-a", denied: "c-d" },
        }),
      );
      expect(out, status).not.toContain("/decision");
    }
  });

  it("详情逐项显示系统、工具、发起人、有效期、状态和参数原文", async () => {
    const out = await s(
      renderApprovalDetail({
        approval: approval({
          status: "approved",
          decidedAt: "2026-11-16T07:55:00.000Z",
          approverId: "bob",
        }),
        now,
      }),
    );
    for (const text of [
      "erp-demo",
      "create_order",
      "alice",
      "bob",
      "2026-11-16 09:50:00 UTC",
      "&quot;qty&quot;: 3",
    ]) {
      expect(out).toContain(text);
    }
  });

  it("空态文案固定", async () => {
    expect(await s(renderPendingList({ items: [], logoutCsrf: "c" }))).toContain(
      WEB_TEXT.emptyPending,
    );
    expect(await s(renderFailedList({ items: [], limit: 100, logoutCsrf: "c" }))).toContain(
      WEB_TEXT.emptyFailed,
    );
  });

  it("找不到和服务错误只显示固定消息与 traceId", async () => {
    const out = await s(
      renderMessage({
        title: "找不到",
        message: WEB_TEXT.notFound,
        traceId: "trace-1",
        logoutCsrf: "c",
      }),
    );
    expect(out).toContain(WEB_TEXT.notFound);
    expect(out).toContain("trace-1");
  });
});

describe("03 验收 10: 反向决定并发与审批状态 › 页面文案", () => {
  it("03 验收 10: 已批准未消费但已过期的详情要求重新申请", async () => {
    const out = await s(
      renderApprovalDetail({
        approval: approval({ status: "approved", expiresAt: "2026-11-16T07:59:00.000Z" }),
        now,
      }),
    );
    expect(out).toContain("已批准但已过期，需要重新申请");
    expect(out).not.toContain("等待原发起人重试");
  });

  it("区分等待、拒绝、过期、已批待重试、已批过期和核心已执行", () => {
    expect(approvalStage(approval(), now)).toBe("pending");
    expect(approvalStage(approval({ status: "denied" }), now)).toBe("denied");
    expect(approvalStage(approval({ status: "expired" }), now)).toBe("expired");
    expect(approvalStage(approval({ status: "approved" }), now)).toBe("approved_waiting");
    expect(approvalStage(approval({ status: "approved", expiresAt: now.toISOString() }), now)).toBe(
      "approved_expired",
    );
    expect(
      approvalStage(approval({ status: "approved", consumedAt: "2026-11-16T07:58:00.000Z" }), now),
    ).toBe("executed");
  });

  it("已拒绝即使被消费也显示已拒绝，不能只凭 consumedAt 推断已执行", async () => {
    const a = approval({ status: "denied", consumedAt: "2026-11-16T07:58:00.000Z" });
    expect(approvalStage(a, now)).toBe("denied");
    const out = await s(renderApprovalDetail({ approval: a, now }));
    expect(out).toContain("已拒绝");
    expect(out).not.toContain("核心已执行");
    expect(out).not.toContain("核心执行时间");
    expect(out).toContain("发起人重试时间");
  });

  it("已批准不显示成投递成功", async () => {
    const waiting = await s(
      renderApprovalDetail({ approval: approval({ status: "approved" }), now }),
    );
    expect(waiting).toContain("已批准，等待原发起人重试");
    const executed = await s(
      renderApprovalDetail({
        approval: approval({ status: "approved", consumedAt: "2026-11-16T07:58:00.000Z" }),
        now,
      }),
    );
    expect(executed).toContain("核心已执行，投递结果另查");
    expect(executed).not.toMatch(/投递成功/);
  });
});

describe("03 验收 14: 页面布局与文案 › 模板约束", () => {
  it("登录页不回填令牌、带 CSRF 与 returnTo，且错误提示固定", async () => {
    const out = await s(renderLogin({ csrf: "pre-1", returnTo: "/approvals", error: "invalid" }));
    assertNoScript(out);
    expect(out).toContain('name="csrf" value="pre-1"');
    expect(out).toContain('name="returnTo" value="/approvals"');
    const token = tagWith(out, 'name="actorToken"');
    expect(token).toContain('type="password"');
    expect(token).not.toContain("value=");
    expect(out).toContain(WEB_TEXT.loginInvalid);
    expect(out).not.toContain('action="/logout"');
  });

  it("03 验收 11: 失败写回列表显示五个字段实际值并说明条数上限", async () => {
    const out = await s(
      renderFailedList({
        items: [
          {
            outboxId: "ob-1",
            system: "erp-demo",
            operation: evil,
            attempts: 5,
            createdAt: "2026-11-16T07:00:00.000Z",
          },
        ],
        limit: 100,
        logoutCsrf: "c",
      }),
    );
    assertNoScript(out);
    expect(out).toContain("仅显示最近 100 条");
    expect(out).toContain("创建时间");
    for (const value of [
      '<span class="title">&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;</span>',
      "<dd>erp-demo</dd>",
      "<dd>5</dd>",
      '<time datetime="2026-11-16T07:00:00.000Z">2026-11-16 07:00:00 UTC</time>',
      "<dd><code>ob-1</code></dd>",
    ])
      expect(out).toContain(value);
    expect(out).not.toMatch(/重试<\/button>|重放|取消/);
  });

  it("样式表只含 CSS，不引入外部资源", () => {
    expect(WEB_CSS).not.toMatch(/url\(|@import|<\/?style/i);
  });
});
