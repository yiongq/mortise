import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { loadRequestConfig, parseRequestConfig } from "../../packages/server/src/config.js";
import { identityFixture } from "./identity-fixture.js";

const fixture = identityFixture();
afterAll(() => rmSync(fixture.dir, { recursive: true, force: true }));
const registry = { registeredTools: ["read"], systems: ["synthetic"], baseDirectory: fixture.dir };
const keyPath = join(fixture.dir, "csrf.key");
function raw() {
  return {
    ...structuredClone(fixture.raw),
    allowedHosts: ["localhost:8000"],
    allowedOrigins: ["http://localhost:8000"],
    approvalBaseUrl: "http://localhost:8000/approvals",
    web: { origin: "http://localhost:8000", csrfKeyFile: "csrf.key" },
  };
}

describe("03 验收 6: web 启动配置", () => {
  test("03 验收 6: 网页配置只接受精确回环或 HTTPS 来源与独立 32 字节密钥", () => {
    writeFileSync(keyPath, Buffer.alloc(32, 7), { mode: 0o600 });
    chmodSync(keyPath, 0o600);
    const loaded = loadRequestConfig(JSON.stringify(raw()), registry);
    expect(loaded.web?.origin).toBe("http://localhost:8000");
    expect(loaded.web?.csrfKey).toEqual(Buffer.alloc(32, 7));
    expect(parseRequestConfig(JSON.stringify(fixture.raw)).web).toBeUndefined();
    expect(fixture.load().web).toBeUndefined();

    const mutations: Array<(value: ReturnType<typeof raw>) => void> = [
      (v) => {
        v.web.origin = "http://192.168.1.2:8000";
        v.allowedOrigins = [v.web.origin];
        v.allowedHosts = ["192.168.1.2:8000"];
        v.approvalBaseUrl = `${v.web.origin}/approvals`;
      },
      (v) => {
        v.web.origin = "http://localhost:8000/path";
      },
      (v) => {
        v.web.origin = "http://LOCALHOST:8000";
      },
      (v) => {
        v.allowedOrigins = [];
      },
      (v) => {
        v.allowedHosts = ["other.test"];
      },
      (v) => {
        v.approvalBaseUrl = "http://localhost:8000/approve";
      },
      (v) => {
        (v.web as any).extra = true;
      },
    ];
    for (const change of mutations) {
      const candidate = raw();
      change(candidate);
      expect(() => loadRequestConfig(JSON.stringify(candidate), registry)).toThrow(
        "Invalid request configuration.",
      );
    }
    writeFileSync(keyPath, Buffer.alloc(31), { mode: 0o600 });
    expect(() => loadRequestConfig(JSON.stringify(raw()), registry)).toThrow();
    writeFileSync(keyPath, Buffer.alloc(32), { mode: 0o644 });
    chmodSync(keyPath, 0o644);
    expect(() => loadRequestConfig(JSON.stringify(raw()), registry)).toThrow();
  });
});
describe("03 验收 6: CSRF 文件不可存放在仓库内", () => {
  test("rejects repository files and symlink aliases", () => {
    const repo = join(fixture.dir, "fake-repo");
    mkdirSync(repo);
    writeFileSync(join(repo, ".git"), "gitdir: synthetic");
    writeFileSync(join(repo, "csrf.key"), Buffer.alloc(32), { mode: 0o600 });
    symlinkSync(repo, join(fixture.dir, "repo-alias"));
    symlinkSync(join(repo, "csrf.key"), join(fixture.dir, "key-alias"));
    for (const path of ["fake-repo/csrf.key", "repo-alias/csrf.key", "key-alias"]) {
      const value = raw();
      value.web.csrfKeyFile = path;
      expect(() => loadRequestConfig(JSON.stringify(value), registry)).toThrow(
        "Invalid request configuration.",
      );
    }
  });
});

describe("03 验收 6: web Origin 正反例和密钥文件", () => {
  test.each([
    "https://example.test",
    "https://example.test:80",
    "https://example.test:8443",
    "http://localhost",
    "http://127.0.0.1:8000",
    "http://[::1]:8000",
  ])("accepts canonical allowed origin %s", (origin) => {
    const value = raw();
    value.web.origin = origin;
    value.allowedOrigins = [origin];
    value.allowedHosts = [new URL(origin).host];
    value.approvalBaseUrl = `${origin}/approvals`;
    expect(parseRequestConfig(JSON.stringify(value)).web?.origin).toBe(origin);
  });
  test.each([
    "https://user:pass@example.test",
    "https://example.test/",
    "https://example.test?x=1",
    "https://example.test#frag",
    "http://example.test",
    "http://127.0.0.2",
    "http://localhost.evil.test",
    "https://EXAMPLE.test",
    "https://example.test:443",
  ])("rejects forbidden/noncanonical origin %s", (origin) => {
    const value = raw();
    value.web.origin = origin;
    value.allowedOrigins = [new URL(origin).origin];
    value.allowedHosts = [new URL(origin).host];
    value.approvalBaseUrl = `${origin}/approvals`;
    expect(() => parseRequestConfig(JSON.stringify(value))).toThrow(
      "Invalid request configuration.",
    );
  });
  test("missing, directory and non-32-byte key files fail closed", () => {
    const value = raw();
    for (const path of ["missing.key", "."]) {
      value.web.csrfKeyFile = path;
      expect(() => loadRequestConfig(JSON.stringify(value), registry)).toThrow(
        "Invalid request configuration.",
      );
    }
    value.web.csrfKeyFile = "length.key";
    for (const bytes of [0, 31, 33]) {
      writeFileSync(join(fixture.dir, "length.key"), Buffer.alloc(bytes), { mode: 0o600 });
      expect(() => loadRequestConfig(JSON.stringify(value), registry)).toThrow(
        "Invalid request configuration.",
      );
    }
  });
});
