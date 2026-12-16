import {
  createAnchorer,
  createOutboxWorker,
  type AuditSigner,
  type OperationDeliver,
  type SystemBinding,
  type TimestampAuthority,
} from "@mortise/core";
import type { Pool } from "pg";
import { cleanupOAuthClients } from "./oauth-registration.js";
import { assertDatabaseRole } from "./database-role.js";

export type WorkerLoop = "delivery" | "anchor";
export interface WorkerStatus {
  pid: number;
  delivery: { at: number; ok: boolean } | null;
  anchor: { at: number; ok: boolean } | null;
  stopping: boolean;
}
export interface WorkerOptions {
  pool: Pool;
  systems: SystemBinding[];
  signer: AuditSigner;
  authorities: TimestampAuthority[];
  deliveryIntervalMs?: number;
  anchorIntervalMs?: number;
  onRound?: (status: WorkerStatus) => void | Promise<void>;
  onFailure?: (loop: WorkerLoop) => void;
  /** Who delivers each `approval_sync.` operation (feishu-approval); none when not configured. */
  operations?: Record<string, OperationDeliver>;
}

function validInterval(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError("invalid worker interval");
  return value;
}

export function assertAuthorities(authorities: readonly TimestampAuthority[]): void {
  const names = new Set<string>();
  for (const authority of authorities) {
    const name = authority.name;
    if (typeof name !== "string" || !name || name.includes("\0") || Buffer.byteLength(name) > 128)
      throw new TypeError("invalid authority name");
    for (const point of name) {
      const code = point.codePointAt(0)!;
      if (code >= 0xd800 && code <= 0xdfff) throw new TypeError("invalid authority name");
    }
    if (names.has(name)) throw new TypeError("duplicate authority name");
    names.add(name);
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Two independent serial loops. Core owns leases, advisory locks and anchor frequency. */
export async function startWorker(o: WorkerOptions): Promise<{
  status(): WorkerStatus;
  stop(): Promise<void>;
}> {
  const deliveryIntervalMs = validInterval(o.deliveryIntervalMs ?? 1000);
  const anchorIntervalMs = validInterval(o.anchorIntervalMs ?? 1000);
  assertAuthorities(o.authorities);
  await assertDatabaseRole(o.pool, "mortise_worker");
  const delivery = createOutboxWorker({
    pool: o.pool,
    systems: o.systems,
    signer: o.signer,
    ...(o.operations ? { operations: o.operations } : {}),
  });
  const anchor = createAnchorer({ pool: o.pool, authorities: o.authorities });
  let nextCleanup = 0;
  return startWorkerLoops({
    delivery: async () => {
      await delivery.runOnce();
      if (Date.now() >= nextCleanup) {
        await cleanupOAuthClients(o.pool);
        nextCleanup = Date.now() + 60_000;
      }
    },
    anchor: () => anchor.runOnce(),
    deliveryIntervalMs,
    anchorIntervalMs,
    onRound: o.onRound,
    onFailure: o.onFailure,
  });
}

/** Scheduler seam for deterministic tests; production always supplies core runOnce methods. */
export function startWorkerLoops(o: {
  delivery: () => Promise<unknown>;
  anchor: () => Promise<unknown>;
  deliveryIntervalMs?: number;
  anchorIntervalMs?: number;
  onRound?: WorkerOptions["onRound"];
  onFailure?: WorkerOptions["onFailure"];
}): { status(): WorkerStatus; stop(): Promise<void> } {
  const deliveryIntervalMs = validInterval(o.deliveryIntervalMs ?? 1000);
  const anchorIntervalMs = validInterval(o.anchorIntervalMs ?? 1000);
  const controller = new AbortController();
  const status: WorkerStatus = { pid: process.pid, delivery: null, anchor: null, stopping: false };
  const snapshot = (): WorkerStatus => ({
    pid: status.pid,
    delivery: status.delivery && { ...status.delivery },
    anchor: status.anchor && { ...status.anchor },
    stopping: status.stopping,
  });
  async function loop(name: WorkerLoop, runOnce: () => Promise<unknown>, intervalMs: number) {
    while (!controller.signal.aborted) {
      let ok = true;
      try {
        await runOnce();
      } catch {
        ok = false;
        o.onFailure?.(name);
      }
      status[name] = { at: Date.now(), ok };
      try {
        await o.onRound?.(snapshot());
      } catch {
        o.onFailure?.(name);
      }
      await wait(intervalMs, controller.signal);
    }
  }
  const tasks = [
    loop("delivery", o.delivery, deliveryIntervalMs),
    loop("anchor", o.anchor, anchorIntervalMs),
  ];
  let stopped: Promise<void> | undefined;
  return {
    status: snapshot,
    stop() {
      if (!stopped) {
        status.stopping = true;
        controller.abort();
        stopped = Promise.all(tasks).then(() => {});
      }
      return stopped;
    },
  };
}
