"""Model of feishu-approval sync orderings (spec review, 2026-12-06). Run: python3 <this file>
Written against the spec BEFORE commit 3947942; the current spec fixed these orderings,
so the violations printed below are the counter-examples that motivated the fix.

Feishu rule modelled from evidence E3/P2: UPDATE mode applies a push only if its
update_time is strictly larger than the stored one; first push creates the instance.
Mortise rules modelled from the spec: open/notify have no onlyIfUndecided; result uses
send time as update_time; open/expire update_time is NOT specified, so both readings
are tried. Worker delivers a claimed batch concurrently (outbox.ts createOutboxWorker,
Promise.allSettled), default round 1000 ms (server/src/worker.ts).
"""
from itertools import permutations


class Feishu:
    def __init__(self, terminated_is_final=False):
        self.status, self.ut, self.history = None, None, []
        self.terminated_is_final = terminated_is_final

    def push(self, status, ut):
        if self.status is None or ut > self.ut:
            if self.terminated_is_final and self.status == "TERMINATED":
                return
            self.status, self.ut = status, ut
            self.history.append(status)


def run(pushes, **kw):
    f = Feishu(**kw)
    for status, ut in pushes:
        f.push(status, ut)
    return f


bad = 0
print("S1: web approve before first worker round; open+result claimed in one batch")
created, T = 0, 1000  # ms; both messages computed in the same round
for open_ut_name, open_ut in [("send_time", T), ("created_at", created)]:
    for result_ut in [T, T + 1]:  # same ms tick, or result computed 1 ms later
        for order in permutations(["open", "result"]):
            msgs = {"open": ("PENDING", open_ut), "result": ("APPROVED", result_ut)}
            f = run([msgs[m] for m in order])
            ok = f.status == "APPROVED"
            bad += not ok
            print(f"  open.ut={open_ut_name:10} result.ut={result_ut} arrive={order}: final={f.status}"
                  + ("" if ok else "   <-- decided approval left PENDING in Feishu"))

print("S2: open first attempt HTTP 500, retried after backoff; result delivered meanwhile")
for open_ut_name in ["send_time", "created_at"]:
    open_retry_ut = 61_000 if open_ut_name == "send_time" else created
    f = run([("APPROVED", 5_000), ("PENDING", open_retry_ut)])
    ok = f.status == "APPROVED"
    bad += not ok
    print(f"  open.ut={open_ut_name:10}: final={f.status}" + ("" if ok else "   <-- regressed to PENDING"))

print("S3: decide tx reads now<expiresAt, commits after expiresAt (or server clock behind worker)")
E = 86_400_000
for expire_ut_name, expire_ut in [("send_time", E + 50), ("expires_at", E)]:
    for final_rule in [False, True]:
        # worker reads status=pending (decide not committed) -> TERMINATED; decide commits;
        # result row next_at = decide's now (past) -> sent next round with send time.
        f = run([("PENDING", 0), ("TERMINATED", expire_ut), ("APPROVED", E + 1_000)],
                terminated_is_final=final_rule)
        violated = "TERMINATED" in f.history
        bad += violated
        print(f"  expire.ut={expire_ut_name:10} feishu_terminated_final={final_rule!s:5}: "
              f"history={f.history} final={f.status}"
              + ("   <-- approved approval synced as TERMINATED" if violated else ""))

print("S4: notify retried after decision (no onlyIfUndecided on notify)")
print("  decision at t=5s, notify first attempt 500 at t=1s, retry at t=61s -> card with"
      " APPROVE/REJECT sent for an already-approved approval: True")

print(f"\norderings violating spec invariants: {bad}")
