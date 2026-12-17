// DNS 桩给出域名的全部解析结果。HTTPS 桩记录 Node 建连参数，按块返回 JSON、重定向或
// 一直不回话。所有地址都是合成输入，测试不做真实解析和连接。
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// 在断言前加载真实模块。旧版本缺少它时，按用例报错，不让导入失败被当成预期的请求失败。
function loadMetadataClient() {
  return vi.importActual<{
    fetchOAuthMetadata(id: string): Promise<unknown>;
  }>("../../packages/server/src/oauth-fetch.js");
}

const { lookup, request } = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup, default: { lookup } }));
vi.mock("node:https", () => ({ request, default: { request } }));

const id = "https://vendor.example/client.json";
const doc = {
  client_id: id,
  client_name: "Desktop",
  redirect_uris: ["https://client.example/back"],
};
const publicIp = { address: "93.184.216.34", family: 4 };
const json = JSON.stringify(doc);

function reply(status: number, body = json) {
  request.mockImplementation((...args: unknown[]) => {
    const req = Object.assign(new EventEmitter(), {
      destroy(error?: Error) {
        if (error) req.emit("error", error);
      },
      end() {
        if (status === 0) return;
        const stream = Readable.from([Buffer.from(body.slice(0, 20)), Buffer.from(body.slice(20))]);
        const response = Object.assign(stream, {
          statusCode: status,
          headers: {
            "content-type": "application/json",
            ...(status === 302 ? { location: id + "?moved" } : {}),
          },
        });
        const callback = args.at(-1);
        if (typeof callback === "function") callback(response);
        else req.emit("response", response);
      },
    });
    return req;
  });
}
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
  lookup.mockReset().mockResolvedValue([publicIp]);
  request.mockReset();
  reply(200);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("mcp-consent 验收 6: 不取非 HTTPS、回环、私网或链路本地，解析结果有一个不允许也不连接", async () => {
  const { fetchOAuthMetadata } = await loadMetadataClient();
  for (const url of [
    "http://vendor.example/client",
    "https://127.0.0.1/client",
    "https://10.0.0.1/client",
    "https://[::1]/client",
  ]) {
    await expect(fetchOAuthMetadata(url)).rejects.toThrow();
  }
  for (const address of [
    "127.0.0.1",
    "192.168.1.1",
    "172.16.0.1",
    "10.0.0.1",
    "169.254.1.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:c0a8:101",
  ]) {
    lookup.mockResolvedValue([publicIp, { address, family: address.includes(":") ? 6 : 4 }]);
    await expect(fetchOAuthMetadata(id), address).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("mcp-consent 验收 6: 实际建连用已核过的 IP，域名解析改变不影响这次连接", async () => {
  const { fetchOAuthMetadata } = await loadMetadataClient();
  await expect(fetchOAuthMetadata(id)).resolves.toMatchObject(doc);
  expect(lookup).toHaveBeenCalledWith("vendor.example", expect.objectContaining({ all: true }));
  expect(request).toHaveBeenCalledTimes(1);
  const args = request.mock.calls[0];
  const options = args[0] instanceof URL || typeof args[0] === "string" ? args[1] : args[0];
  lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
  if (options.lookup) {
    const address = await new Promise<string>((resolve, reject) => {
      options.lookup("vendor.example", { all: false }, (error: Error | null, value: string) =>
        error ? reject(error) : resolve(value),
      );
    });
    expect(address).toBe(publicIp.address);
  } else {
    expect(options.hostname ?? options.host).toBe(publicIp.address);
    expect(options.servername).toBe("vendor.example");
  }
  expect(lookup).toHaveBeenCalledTimes(1);
});

test("mcp-consent 验收 6: 不跟随跳转，分块 JSON 恰好 16 KiB 能取、多一字节拒绝", async () => {
  const { fetchOAuthMetadata } = await loadMetadataClient();
  reply(302);
  await expect(fetchOAuthMetadata(id)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  reply(200, json.padEnd(16384));
  await expect(fetchOAuthMetadata(id)).resolves.toMatchObject(doc);
  reply(200, json.padEnd(16385));
  await expect(fetchOAuthMetadata(id)).rejects.toThrow();
});

test("mcp-consent 验收 6: 说明文件超过五秒不回话就停止等待", async () => {
  const { fetchOAuthMetadata } = await loadMetadataClient();
  vi.useFakeTimers();
  reply(0);
  let result = "pending";
  const pending = fetchOAuthMetadata(id).then(
    () => {
      result = "accepted";
    },
    () => {
      result = "rejected";
    },
  );
  await vi.advanceTimersByTimeAsync(4999);
  expect(result).toBe("pending");
  await vi.advanceTimersByTimeAsync(1);
  expect(result).toBe("rejected");
  await pending;
});
