import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { parse } from "yaml";

// 多一个 skip、少一个 job 就能悄悄关掉一道检查，所以整份钉死；改钩子要同时改这里，lefthook.yml 由 owner 来合。
test("restore-hooks-ci 验收 4: 提交钩子的内容和 spec 写的一份完全相等", async () => {
  expect(parse(await readFile("lefthook.yml", "utf8"))).toEqual({
    "pre-commit": {
      piped: true,
      jobs: [
        { name: "sdd", run: "python3 .sdd/spec-check.py --staged" },
        // deploy-tunnel「对 restore-hooks-ci 的增补」：真实域名不进公开仓库
        { name: "hosts", run: "node packages/server/deploy/check-hosts.mjs" },
        { name: "format", run: "python3 .sdd/spec-check.py --run format:check" },
        { name: "lint", run: "python3 .sdd/spec-check.py --run lint" },
        { name: "typecheck", run: "python3 .sdd/spec-check.py --run typecheck" },
      ],
    },
    "commit-msg": {
      jobs: [{ name: "commitlint", run: "pnpm exec commitlint --edit {1}" }],
    },
  });
});

test("restore-hooks-ci 规矩: 提交钩子里不跑测试", async () => {
  const hook = await readFile("lefthook.yml", "utf8");
  expect(hook).not.toMatch(/--run test/);
  const sdd = JSON.parse(await readFile(".sdd/config.json", "utf8")) as { commit_gates: string[] };
  expect(sdd.commit_gates).toEqual(["format:check", "lint", "typecheck"]);
});
