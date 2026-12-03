export const SHUTDOWN_DEADLINE_MS = 20_000;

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
