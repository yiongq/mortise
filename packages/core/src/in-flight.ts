/**
 * Tool calls in flight in one Governance (one process). Every call holds at most one pool
 * connection at a time, from its first audit or transaction to its last, and may wait on a lock
 * or a network read while holding it (a same-key caller waits on the idempotency claim of the
 * first). Bounding calls, not just connector network reads, keeps a stuck call from taking the
 * whole pool. The defaults stay well below serve's pool of 10.
 */
export const DEFAULT_CALLS_IN_FLIGHT = 6;
export const DEFAULT_CALLS_PER_PRINCIPAL = 3;
export const MAX_CALLS_IN_FLIGHT = 64;

export interface InFlightLimits {
  /** Calls in flight in this Governance, 1..64. */
  global: number;
  /** Calls in flight for one principal (tenant and user), 1..global. */
  perPrincipal: number;
}

export function checkInFlightLimits(o: Partial<InFlightLimits> = {}): InFlightLimits {
  const global = o.global ?? DEFAULT_CALLS_IN_FLIGHT;
  const perPrincipal = o.perPrincipal ?? Math.min(DEFAULT_CALLS_PER_PRINCIPAL, global);
  if (!Number.isSafeInteger(global) || global < 1 || global > MAX_CALLS_IN_FLIGHT)
    throw new TypeError("calls in flight must be an integer from 1 to 64");
  if (!Number.isSafeInteger(perPrincipal) || perPrincipal < 1 || perPrincipal > global)
    throw new TypeError("calls per principal must be an integer from 1 to the global limit");
  return { global, perPrincipal };
}

/**
 * Counts calls in flight. tryAcquire returns undefined when either limit is reached (no queue:
 * a queued call would soon hold a connection anyway); the returned release is idempotent and
 * must run in a finally.
 */
export function createInFlightLimiter(limits: InFlightLimits) {
  let total = 0;
  const byPrincipal = new Map<string, number>();
  return {
    tryAcquire(principal: string): (() => void) | undefined {
      const mine = byPrincipal.get(principal) ?? 0;
      if (total >= limits.global || mine >= limits.perPrincipal) return undefined;
      total++;
      byPrincipal.set(principal, mine + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        total--;
        const left = (byPrincipal.get(principal) ?? 1) - 1;
        if (left > 0) byPrincipal.set(principal, left);
        else byPrincipal.delete(principal);
      };
    },
    inFlight: () => ({ total, principals: byPrincipal.size }),
  };
}
