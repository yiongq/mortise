import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";
import { parseWorkerArgs, workerHealthy } from "../../packages/server/src/cli/worker.js";
import { assertDatabaseRole } from "../../packages/server/src/database-role.js";
import { createLifecycle } from "../../packages/server/src/lifecycle.js";
import { parseWorkerRuntimeConfig } from "../../packages/server/src/runtime-config.js";
import { assertAuthorities } from "../../packages/server/src/worker.js";

const config = (authorities: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ authorities, ...extra });

describe("02 验收 12、13: worker 启动边界", () => {
  test("文档 pnpm 入口剥离单个前导 --，只接受 run 或 health", () => {
    expect(parseWorkerArgs([])).toBe("run");
    expect(parseWorkerArgs(["--"])).toBe("run");
    expect(parseWorkerArgs(["health"])).toBe("health");
    expect(parseWorkerArgs(["--", "health"])).toBe("health");
    for (const args of [
      ["--", "--", "health"],
      ["health", "extra"],
      ["--", "bad"],
    ])
      expect(() => parseWorkerArgs(args)).toThrow();
  });

  test("本机 worker -- health 进入健康分支，失败只输出固定类别", () => {
    const serverDirectory = fileURLToPath(new URL("../../packages/server/", import.meta.url));
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/cli/worker.ts", "--", "health"],
      { cwd: serverDirectory, encoding: "utf8", env: { PATH: process.env.PATH } },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('"category":"worker_health_failed"');
    expect(result.stdout + result.stderr).not.toContain("WORKER_DATABASE_URL");
  });
  test("拒绝超长、空、重复和 PostgreSQL text 不允许的 authority；间隔默认 1000", () => {
    const good = parseWorkerRuntimeConfig(
      config([{ name: "synthetic", url: "http://127.0.0.1:8080/tsa" }]),
    );
    expect(good.deliveryIntervalMs).toBe(1000);
    expect(good.anchorIntervalMs).toBe(1000);
    expect(good.demoEnabled).toBe(false);
    for (const name of ["", "a".repeat(129), "x\0y", "\ud800"]) {
      expect(() =>
        parseWorkerRuntimeConfig(config([{ name, url: "http://127.0.0.1:8080/tsa" }])),
      ).toThrow();
      expect(() => assertAuthorities([{ name, stamp: vi.fn() }])).toThrow();
    }
    expect(() =>
      parseWorkerRuntimeConfig(
        config([
          { name: "a", url: "http://127.0.0.1:8080/tsa" },
          { name: "a", url: "http://127.0.0.1:8080/tsa" },
        ]),
      ),
    ).toThrow();
    expect(() =>
      parseWorkerRuntimeConfig(
        config([{ name: "a", url: "https://freetsa.org/tsr" }], { deliveryIntervalMs: 0 }),
      ),
    ).toThrow();
  });

  test("实际登录和活动角色均须精确匹配且不具超级/BYPASSRLS 权限", async () => {
    const role = {
      active_role: "mortise_worker",
      login_role: "mortise_worker",
      superuser: false,
      bypass_rls: false,
    };
    const pool = { query: vi.fn(async () => ({ rows: [role] })) };
    await expect(assertDatabaseRole(pool, "mortise_worker")).resolves.toBeUndefined();
    for (const changed of [
      { active_role: "mortise_app" },
      { login_role: "mortise_owner" },
      { superuser: true },
      { bypass_rls: true },
    ]) {
      pool.query.mockResolvedValueOnce({ rows: [{ ...role, ...changed }] });
      await expect(assertDatabaseRole(pool, "mortise_worker")).rejects.toThrow(
        "database role rejected",
      );
    }
  });
});

test("02 验收 14: 停机只启动一次，所有步骤共用一个截止", async () => {
  vi.useFakeTimers();
  try {
    const stopLoops = vi.fn(() => new Promise<void>(() => {}));
    const forceClose = vi.fn(() => new Promise<void>(() => {}));
    const lifecycle = createLifecycle({ stopLoops, forceClose, deadlineMs: 20 });
    const first = lifecycle.stop();
    expect(lifecycle.stopping()).toBe(true);
    const second = lifecycle.stop();
    expect(second).toBe(first);
    await vi.advanceTimersByTimeAsync(20);
    await expect(first).resolves.toBe(false);
    await Promise.resolve();
    expect(stopLoops).toHaveBeenCalledTimes(1);
    expect(forceClose).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

test("02 验收 14: worker health 检查活进程、最近两轮和数据库角色", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mortise-worker-health-"));
  const file = join(dir, "status.json");
  const runtime = parseWorkerRuntimeConfig(
    config([{ name: "synthetic", url: "http://127.0.0.1:8080/tsa" }]),
  );
  const now = Date.now();
  const state = {
    pid: process.pid,
    delivery: { at: now, ok: true },
    anchor: { at: now, ok: true },
    stopping: false,
  };
  const pool = {
    query: vi.fn(async () => ({
      rows: [
        {
          active_role: "mortise_worker",
          login_role: "mortise_worker",
          superuser: false,
          bypass_rls: false,
        },
      ],
    })),
  };
  try {
    await writeFile(file, JSON.stringify(state), { mode: 0o600 });
    await chmod(file, 0o600);
    expect(await workerHealthy(file, runtime, pool as never, now)).toBe(true);
    expect(await workerHealthy(file, runtime, pool as never, now + 5001)).toBe(false);
    await writeFile(file, JSON.stringify({ ...state, pid: 99999999 }));
    expect(await workerHealthy(file, runtime, pool as never, now)).toBe(false);
    await writeFile(file, JSON.stringify(state));
    pool.query.mockResolvedValueOnce({
      rows: [
        {
          active_role: "mortise_app",
          login_role: "mortise_worker",
          superuser: false,
          bypass_rls: false,
        },
      ],
    });
    expect(await workerHealthy(file, runtime, pool as never, now)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
