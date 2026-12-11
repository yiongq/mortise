import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

export interface TimestampAuthority {
  readonly name: string;
  stamp(digest: Uint8Array): Promise<{ response: Uint8Array; genTime: string }>;
}

// Two-int advisory keys occupy a different namespace from migrate.ts's bigint key.
const LOCK_NAMESPACE = 0x62697a61;
const REQUEST_GAP_MS = 1100;
async function waitAfter(end: number | undefined) {
  if (end === undefined) return;
  for (
    let remaining = end + REQUEST_GAP_MS - performance.now();
    remaining > 0;
    remaining = end + REQUEST_GAP_MS - performance.now()
  )
    await new Promise<void>((resolve) => setTimeout(resolve, Math.ceil(remaining)));
}
async function transaction<T>(client: PoolClient, readOnly: boolean, run: () => Promise<T>) {
  await client.query(
    `BEGIN ISOLATION LEVEL READ COMMITTED ${readOnly ? "READ ONLY" : "READ WRITE"}`,
  );
  await client.query("SET LOCAL lock_timeout = '5s'");
  const result = await run();
  await client.query("COMMIT");
  return result;
}
interface Head {
  tenant_id: string;
  seq: string;
  hash: string;
  last_seq: string;
  last_at: Date | null;
}

export function createAnchorer(o: {
  pool: Pool;
  authorities: TimestampAuthority[];
  minIntervalMs?: number;
  maxRecords?: number;
  now?: () => Date;
}): { runOnce(): Promise<{ anchored: number; pending: number }> } {
  const minIntervalMs = o.minIntervalMs ?? 3_600_000;
  const maxRecords = o.maxRecords ?? 1000;
  const now = o.now ?? (() => new Date());
  const authorities = [...o.authorities];
  if (
    !Number.isSafeInteger(minIntervalMs) ||
    minIntervalMs < 0 ||
    !Number.isSafeInteger(maxRecords) ||
    maxRecords < 1
  )
    throw new TypeError("invalid anchor frequency");
  if (
    authorities.some((a) => !a.name) ||
    new Set(authorities.map((a) => a.name)).size !== authorities.length
  )
    throw new TypeError("TSA names must be nonempty and unique");
  return {
    async runOnce() {
      const client = await o.pool.connect();
      let destroy = false;
      let connectionError: Error | undefined;
      // Checked-out pg clients have no pool error listener while waiting on the TSA/timer.
      const onError = (error: Error) => {
        connectionError = error;
        destroy = true;
      };
      client.on("error", onError);
      try {
        const time = now().getTime();
        const heads = await transaction(
          client,
          true,
          async () =>
            (
              await client.query<Head>(
                `SELECT h.tenant_id, h.seq::text, h.hash,
            COALESCE(a.last_seq, 0)::text AS last_seq, a.last_at
           FROM mortise.audit_heads h LEFT JOIN (
             SELECT tenant_id, max(seq) AS last_seq, max(created_at) AS last_at
             FROM mortise.audit_anchors GROUP BY tenant_id
           ) a USING (tenant_id) ORDER BY h.tenant_id`,
              )
            ).rows,
        );
        const due = heads.filter(
          (h) =>
            BigInt(h.seq) > BigInt(h.last_seq) &&
            (h.last_at === null ||
              time - h.last_at.getTime() >= minIntervalMs ||
              BigInt(h.seq) - BigInt(h.last_seq) >= BigInt(maxRecords)),
        );
        const anchored = new Set<string>();
        // Fix this round's candidates before any authority writes, so every service gets a turn.
        for (const authority of authorities) {
          if (!due.length) break;
          const key = createHash("sha256").update(authority.name).digest().readInt32BE(0);
          const {
            rows: [lock],
          } = await client.query<{ locked: boolean }>(
            "SELECT pg_try_advisory_lock($1::integer, $2::integer) AS locked",
            [LOCK_NAMESPACE, key],
          );
          if (!lock?.locked) continue;
          let lastEnd: number | undefined;
          try {
            for (const head of due) {
              await waitAfter(lastEnd);
              if (connectionError) throw connectionError;
              let receipt: Awaited<ReturnType<TimestampAuthority["stamp"]>>;
              try {
                receipt = await authority.stamp(Buffer.from(head.hash, "hex"));
              } catch {
                continue;
              } finally {
                lastEnd = performance.now();
              }
              if (connectionError) throw connectionError;
              await transaction(client, false, () =>
                client.query(
                  `INSERT INTO mortise.audit_anchors
                  (tenant_id, seq, head_hash, authority, response, gen_time, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
                  [
                    head.tenant_id,
                    head.seq,
                    head.hash,
                    authority.name,
                    Buffer.from(receipt.response),
                    receipt.genTime,
                    now(),
                  ],
                ),
              );
              anchored.add(head.tenant_id);
            }
          } finally {
            // Keep the session lock through the final cooldown, including failed requests.
            await waitAfter(lastEnd);
            await client.query("SELECT pg_advisory_unlock($1::integer, $2::integer)", [
              LOCK_NAMESPACE,
              key,
            ]);
          }
        }
        return { anchored: anchored.size, pending: due.length - anchored.size };
      } catch (error) {
        destroy = true;
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        try {
          await client.query("RESET ALL");
        } catch {
          destroy = true;
        }
        client.release(destroy);
        client.removeListener("error", onError);
      }
    },
  };
}
