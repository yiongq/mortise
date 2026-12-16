import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { decodeJsonObject } from "./identity.js";
import { validRedirectUri } from "./oauth-registration.js";

const reserved = new BlockList();
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]) {
  const [address, prefix] = cidr.split("/");
  reserved.addSubnet(address, Number(prefix), isIP(address) === 6 ? "ipv6" : "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

function publicAddress({ address, family }: { address: string; family: number }) {
  if (family !== isIP(address)) return false;
  if (family === 4) return !reserved.check(address);
  return family === 6 && globalV6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}

async function download(url: URL, signal: AbortSignal) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  const addresses = family ? [{ address: host, family }] : await lookup(host, { all: true });
  signal.throwIfAborted();
  if (!addresses.length || !addresses.every(publicAddress)) throw new Error("Invalid address.");
  const pinned = addresses[0];
  // Keep the original HTTPS name for TLS and Host. Never reuse a socket or resolve twice.
  return new Promise<unknown>((resolve, reject) => {
    const req = request(
      url,
      {
        agent: false,
        signal,
        family: pinned.family,
        lookup: (_name, _options, callback) => callback(null, pinned.address, pinned.family),
        headers: { accept: "application/json" },
      },
      (response) => {
        const read = async () => {
          if (response.statusCode !== 200) throw new Error("Invalid response.");
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of response) {
            size += chunk.length;
            if (size > 16384) throw new Error("Response too large.");
            chunks.push(chunk);
          }
          return decodeJsonObject(Buffer.concat(chunks));
        };
        void read()
          .then(resolve, reject)
          .finally(() => response.destroy());
      },
    );
    req.once("error", reject);
    req.end();
  });
}

export async function fetchOAuthMetadata(id: string): Promise<unknown> {
  if (!id.startsWith("https://") || !validRedirectUri(id)) throw new Error("Invalid document URL.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const deadline = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(new Error("Timeout.")), {
        once: true,
      });
    });
    return await Promise.race([deadline, download(new URL(id), controller.signal)]);
  } finally {
    clearTimeout(timer);
  }
}
