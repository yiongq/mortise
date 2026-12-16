# 同单决定与写入的先后顺序

从仓库根目录运行下一行，枚举同意、拒绝、重复同意、到期、尝试执行和刷新。这里只核对规格的状态推演，未访问服务。实际的锁与落库由验收 6 的真库测试覆盖。

`sed -n '/^```python$/,/^```$/p' docs/features/interactive-demo/research/ordering.md | sed '1d;$d' | python3`

```python
from itertools import permutations
from collections import Counter

cases = Counter()
for actions in permutations(("approve", "approve2", "deny", "expire", "execute", "refresh")):
    decision = None
    expired = False
    queued = writes = 0
    for action in actions:
        if action == "expire":
            expired = True
        if action in ("approve", "approve2", "deny") and not decision and not expired:
            decision = "approved" if action.startswith("approve") else "denied"
            queued += int(decision == "approved")
        if action == "execute" and queued and not expired:
            writes += queued
            queued = 0
        assert writes <= 1 and (not writes or decision == "approved")
    if decision == "approved" and actions.index("execute") < min(actions.index("approve"), actions.index("approve2")):
        continue  # 决定后才会有执行动作
    first = next(a for a in actions if a not in ("execute", "refresh"))
    assert decision == {"expire": None, "deny": "denied"}.get(first, "approved")
    assert writes == int(decision == "approved" and actions.index("execute") < actions.index("expire"))
    cases[decision, writes] += 1
print(sum(cases.values()), cases)

# 在调用开始和消费之间再插入到期，模拟核心重新起单后的处理。
for expiry in ("before_call", "during_call", "after_commit"):
    samples = ("original", "other")
    calls = int(expiry != "before_call")
    writes = int(expiry == "after_commit")
    pending = {"other"}
    if expiry == "during_call":
        pending.add("replacement")
    for order in permutations(("refresh", "approve_replacement", "refresh_again")):
        visible = pending.copy()
        followups = 0
        for action in order:
            if action == "approve_replacement" and "replacement" in visible:
                visible.remove("replacement")
                followups += int("replacement" in samples)
            assert samples == ("original", "other")
        assert followups == 0 and visible == {"other"}
        assert (calls, writes) == {"before_call": (0, 0), "during_call": (1, 0), "after_commit": (1, 1)}[expiry]
print("expiry and replacement: 18 passed")
```
