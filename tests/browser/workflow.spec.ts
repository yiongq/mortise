import { test, expect } from "./fixture.js";
import { formAt, login, pending, submit } from "./helpers.js";

test.describe("03 验收 12: 真浏览器真库三次 HTTP 调用与 replayed 快照", () => {
  test("发起人待批、审批人批准、原人重试只执行一次且审计离线验过", async ({ page, harness }) => {
    const before = await harness.counts();
    const item = await pending(page, harness);
    expect((await harness.counts()).business).toBe(before.business);
    await login(page, harness, item.path);
    await expect(page.locator("body")).toContainText("等待审批");
    const decision = await submit(
      page,
      formAt(page, `${item.path}/decision`, "approved"),
      `${item.path}/decision`,
    );
    expect(decision.status()).toBe(303);
    expect(decision.headers()["location"]).toBe(item.path);
    await expect(page.locator("body")).toContainText("已批准，等待原发起人重试");
    expect(await harness.approvalStatus(item.id)).toBe("approved");
    expect((await harness.counts()).business).toBe(before.business);
    const second = await page.request.post(`${harness.origin}/api/v1/tools/demo_write`, {
      headers: harness.headers(item.actor),
      data: item.args,
    });
    expect(second.status()).toBe(200);
    const executed = await second.json();
    expect(executed).toMatchObject({
      kind: "ok",
      data: { id: item.args.id, value: item.args.value },
      maskedFields: ["secret"],
    });
    expect(executed.writes).toHaveLength(1);
    // 核心提交后会立即尝试一次内联投递（01 §后台进程）：合成系统在线时为 delivered，超时则仍为 queued。
    // 本验收只要求核心执行一次，不把投递完成当作执行的条件。
    expect(executed.writes[0]).toMatchObject({ system: "demo" });
    expect(["queued", "delivered"]).toContain(executed.writes[0].status);
    const third = await page.request.post(`${harness.origin}/api/v1/tools/demo_write`, {
      headers: harness.headers(item.actor),
      data: item.args,
    });
    expect(third.status()).toBe(200);
    const replayed = await third.json();
    expect(replayed.kind).toBe("replayed");
    expect(replayed.data).toEqual(executed.data);
    expect(replayed.writes).toEqual(executed.writes);
    expect(Number.isNaN(Date.parse(replayed.firstSeenAt))).toBe(false);
    expect(JSON.stringify([executed, replayed])).not.toContain("synthetic-demo-secret");
    const after = await harness.counts();
    for (const key of ["business", "approvals", "idempotency", "outbox"])
      expect(after[key] - before[key]).toBe(1);
    await page.reload();
    await expect(page.locator("body")).toContainText("核心已执行，投递结果另查");
    const verification = await harness.verifyAudit();
    expect(verification).toMatchObject({ ok: true, baselineChecked: true });
    expect(verification.records).toBeGreaterThan(0);
  });
});

test.describe("03 验收 13: 关闭网页配置保持 API 可用", () => {
  test("已迁移真库去掉 web 后全部网页路由关闭，HTTP 和 OpenAPI 仍工作", async ({
    page,
    harness,
  }) => {
    const item = await pending(page, harness);
    await login(page, harness, item.path);
    const service = await harness.startServer(false);
    try {
      for (const path of ["/login", "/approvals", item.path, "/deliveries/failed"]) {
        const response = await page.goto(`${service.origin}${path}`);
        expect(response!.status()).toBe(404);
      }
      for (const path of ["/login", "/logout", `${item.path}/decision`]) {
        const response = await page.request.post(`${service.origin}${path}`, {
          headers: { origin: service.origin },
          form: { csrf: "synthetic", decision: "approved" },
          maxRedirects: 0,
        });
        expect(response.status()).toBe(404);
      }
      for (const path of ["/api/openapi-3.1.json", "/api/openapi-3.0.json"])
        expect(
          (
            await page.request.get(`${service.origin}${path}`, {
              headers: harness.headers(item.actor),
            })
          ).status(),
        ).toBe(200);
      const response = await page.request.post(`${service.origin}/api/v1/tools/demo_write`, {
        headers: harness.headers(item.actor),
        data: item.args,
      });
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({ kind: "pending", approvalId: item.id });
      expect(await harness.approvalStatus(item.id)).toBe("pending");
    } finally {
      await service.stop();
    }
  });
});
