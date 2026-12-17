import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { packDir, readReport, runScript, SKILL_FETCH_SCRIPT, startFake } from "./support.js";

const personal = "test-personal-fetch-token";
const platform = "test-platform-token";
const actor = "test-actor-token";

test.each([
  ["个人令牌和旧凭证同时存在", personal, platform, actor, personal, undefined],
  ["只有个人令牌", personal, undefined, undefined, personal, undefined],
  ["个人令牌为空", "", platform, actor, platform, actor],
  ["个人令牌缺省", undefined, platform, actor, platform, actor],
] as const)(
  "mcp-consent 验收 14: 取数脚本凭据选择（%s）",
  async (_scenario, personalToken, platformToken, actorToken, bearer, actorHeader) => {
    const fake = await startFake();
    const out = mkdtempSync(join(tmpdir(), "mortise-personal-fetch-"));
    try {
      // 只在本机回环复现 Mortise HTTP 工具接口读到工厂资料时的成功应答。
      fake.responder = (request) =>
        request.method === "POST" && request.url === "/api/v1/tools/feishu_site_profile_search"
          ? {
              body: {
                kind: "ok",
                data: [{ record_id: "recSynthetic", site: "测试工厂", timezone: "Asia/Shanghai" }],
                maskedFields: [],
              },
            }
          : { status: 404, body: { code: "not_found" } };

      const result = await runScript(
        ["--out", out, "--tables", "site_profile"],
        {
          MORTISE_URL: `http://127.0.0.1:${fake.port}`,
          MORTISE_PERSONAL_TOKEN: personalToken,
          MORTISE_PLATFORM_TOKEN: platformToken,
          MORTISE_ACTOR_TOKEN: actorToken,
        },
        { script: SKILL_FETCH_SCRIPT },
      );
      expect(result.code, result.stderr).toBe(0);
      expect(fake.seen).toHaveLength(1);
      const { headers } = fake.seen[0]!;
      expect(headers.authorization).toBe(`Bearer ${bearer}`);
      expect(headers["x-actor-token"]).toBe(actorHeader);
      expect(readReport(out).tables.site_profile).toMatchObject({ status: "ok", rows: 1 });
      expect(readFileSync(join(out, "site_profile.csv"), "utf8")).toContain(
        "测试工厂,Asia/Shanghai",
      );
    } finally {
      await fake.close();
      rmSync(out, { recursive: true, force: true });
    }
  },
);

test("mcp-consent 验收 14: README 说明只填 /mcp 地址并在浏览器授权", () => {
  const readme = readFileSync(join(packDir, "README.md"), "utf8");
  const sections = readme.split(/^## /m);
  expect(
    sections.some(
      (section) =>
        /https:\/\/[^\s`]+\/mcp\b/.test(section) &&
        /只(?:需要?|用|填)[^。\n]*(?:地址|\/mcp)/.test(section) &&
        /(?:首次|第一次|初次)[^。\n]*浏览器[^。\n]*授权/.test(section),
    ),
  ).toBe(true);
});
