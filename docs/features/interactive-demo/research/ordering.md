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
```
