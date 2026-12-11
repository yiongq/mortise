import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { runAuditExport } from "../../packages/server/src/cli/audit-export.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mortise-audit-export-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function fakePool() {
  return {
    on: vi.fn(),
    end: vi.fn(async () => {}),
    query: vi.fn(async () => ({
      rows: [
        {
          active_role: "mortise_app",
          login_role: "mortise_app",
          superuser: false,
          bypass_rls: false,
        },
      ],
    })),
  };
}

test("02 验收 16: 指定租户导出到排他0600文件且不输出正文", async () => {
  const pool = fakePool();
  const file = join(dir, "tenant.jsonl");
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await runAuditExport(
      ["--tenant", "synthetic-tenant", "--output", file],
      { DATABASE_URL: "synthetic-url" },
      () => pool as never,
      async (_pool, tenant, out) => {
        expect(tenant).toBe("synthetic-tenant");
        out.write('{"format":"mortise-audit/1","secret":"synthetic-secret"}\n');
        return { records: 0, anchors: 0 };
      },
    );
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf8")).toContain("synthetic-secret");
    expect(JSON.stringify(stdout.mock.calls)).not.toContain("synthetic-secret");
    expect(pool.end).toHaveBeenCalledOnce();
    await runAuditExport(
      ["--tenant", "synthetic-tenant", "--output", file],
      { DATABASE_URL: "synthetic-url" },
      () => fakePool() as never,
      async () => {
        throw new Error("must not overwrite");
      },
    );
    expect(await readFile(file, "utf8")).toContain("synthetic-secret");
  } finally {
    stdout.mockRestore();
    process.exitCode = 0;
  }
});

test("02 验收 16: 导出失败清理本次半文件且错误不带正文", async () => {
  const file = join(dir, "partial.jsonl");
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await runAuditExport(
      ["--tenant", "synthetic-tenant", "--output", file],
      { DATABASE_URL: "synthetic-url" },
      () => fakePool() as never,
      async (_pool, _tenant, out) => {
        out.write("synthetic-secret");
        throw new Error("synthetic-secret");
      },
    );
    await expect(readFile(file)).rejects.toThrow();
    expect(JSON.stringify(stderr.mock.calls)).not.toContain("synthetic-secret");
  } finally {
    stderr.mockRestore();
    process.exitCode = 0;
  }
});
