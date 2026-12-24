import type { Server } from "node:http";
import type { Socket } from "node:net";

export const SHUTDOWN_DEADLINE_MS = 20_000;

/**
 * Counts the requests being answered on each connection; the returned function is for after
 * `server.close`. Node's own closeIdleConnections leaves out a connection that has not finished
 * sending a request, and nothing times it out once the server is closing, so one silent client
 * would hold the stop until the deadline. A request is waited for from the end of its headers until
 * its response has been written; a body still being sent therefore holds the stop, as before. Every
 * other connection is cut: idle, silent, half-sent headers, or a refused upload already answered.
 */
export function trackRequests(server: Server): () => void {
  const answering = new Map<Socket, number>();
  let closing = false;
  server.on("connection", (socket) => {
    answering.set(socket, 0);
    socket.once("close", () => answering.delete(socket));
  });
  server.on("request", ({ socket }, response) => {
    answering.set(socket, (answering.get(socket) ?? 0) + 1);
    response.once("close", () => {
      const count = answering.get(socket);
      if (count === undefined) return;
      answering.set(socket, count - 1);
      if (closing && count === 1) socket.destroySoon();
    });
  });
  return () => {
    closing = true;
    for (const [socket, count] of answering) if (count === 0) socket.destroy();
  };
}

/** One deadline covers every shutdown stage, including blocked in-flight work.
 * stopAccepting must initiate listener close without waiting for in-flight requests;
 * waitInFlight performs that drain after loops and idle connections are stopped.
 */
export function createLifecycle(o: {
  stopAccepting?: () => void | Promise<void>;
  stopLoops?: () => void | Promise<void>;
  waitInFlight?: () => void | Promise<void>;
  closeTelemetry?: () => void | Promise<void>;
  closePool?: () => void | Promise<void>;
  forceClose?: () => void | Promise<void>;
  deadlineMs?: number;
}): { stopping(): boolean; stop(): Promise<boolean> } {
  const deadlineMs = o.deadlineMs ?? SHUTDOWN_DEADLINE_MS;
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1) throw new TypeError("invalid deadline");
  let started = false;
  let stopping: Promise<boolean> | undefined;
  return {
    stopping: () => started,
    stop() {
      if (stopping) return stopping;
      started = true;
      stopping = (async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), deadlineMs);
        });
        const orderly = (async () => {
          await Promise.all([o.stopAccepting?.(), o.stopLoops?.()]);
          await o.waitInFlight?.();
          await o.closeTelemetry?.();
          await o.closePool?.();
          return true;
        })();
        try {
          const clean = await Promise.race([orderly, timeout]);
          // Force close is best effort. The caller must be able to exit at the deadline
          // even when a driver ignores cancellation and forceClose itself hangs.
          if (!clean)
            void Promise.resolve()
              .then(() => o.forceClose?.())
              .catch(() => {});
          return clean;
        } catch {
          void Promise.resolve()
            .then(() => o.forceClose?.())
            .catch(() => {});
          return false;
        } finally {
          if (timer) clearTimeout(timer);
        }
      })();
      return stopping;
    },
  };
}
