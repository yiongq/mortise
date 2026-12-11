# 续期、撤销、并发的先后模拟

挑刺评审（2026-12-12）写的小程序，Python 标准库，输出确定。跑法：把下面的代码块存成 `refresh_race_sim.py`，`python3 -I refresh_race_sim.py`。它把续期、并发续期、撤销、Casdoor 停用、去掉角色的全部先后，加上授权码并发换令牌、24 小时清理和点「允许」撞车，按三种实现（无锁整行回写、无锁只改列、每条授权一把行锁）和 Casdoor 轮换开、关都跑一遍。

```python
#!/usr/bin/env python3
"""mcp-consent 续期状态机穷举（挑刺评审用，Python 3 标准库，输出确定）。

跑法：python3 docs/features/mcp-consent/research/refresh_race_sim.py

模型只写 spec 写了的规则，spec 没写的地方分成几种「自然的实现」各跑一遍：
  spec「接口」第 4 节：续期令牌每次续期换新、旧的作废；用了已作废的，这条授权整条撤掉；
                       续期时拿存下的 Casdoor 续期令牌去 Casdoor 换一次，拿最新角色；Casdoor 拒了就撤掉这条授权。
  spec「一直要成立的规矩」：授权码只能用一次；续期令牌用过就作废，再用就撤掉整条授权；
                       撤销以后，这条授权的访问令牌下一次调用就被拒。
  spec 没写：并发怎么串行、写回整行还是只改列、Casdoor 应用开不开续期令牌轮换、
             Casdoor 没拒但人已没有角色时怎么办、一次网页登录能不能给几条授权共用。
Casdoor 一侧照 v4.30.0 源码：object/token_oauth_util.go → RefreshToken
  （默认轮换：发新续期令牌并 DeleteToken 旧的；DisableRefreshRotation 时原样返回旧的；
    getInactiveUserTokenError 拒停用的人；ExtendUserWithRolesAndPermissions 取当前角色）。
"""

import copy
import itertools

# ---------------------------------------------------------------- 世界状态


def new_world(rotation, grants=("g1",), shared_crt=False, codes=()):
    w = {
        "rotation": rotation,
        "cd_tokens": {},  # Casdoor 续期令牌 -> {user, alive}
        "cd_users": {"u": {"active": True, "roles": ["reader"]}},
        "grants": {},  # Mortise 授权 -> {revoked, crt, role, user}
        "rts": {},  # Mortise 续期令牌 -> {grant, used}
        "ats": [],  # 发出的访问令牌 (grant, role, t)
        "codes": {c: {"used": False, "client": "k1"} for c in codes},
        "clients": {"k1": {"authorized": False}},
        "code_grants": [],
        "locks": {},
        "t": 0,
        "marks": {},  # 事件发生的时刻
        "n": 0,
    }
    for i, g in enumerate(grants):
        crt = "c0" if shared_crt else "c%d" % i
        w["cd_tokens"].setdefault(crt, {"user": "u", "alive": True})
        w["grants"][g] = {"revoked": False, "crt": crt, "role": "reader", "user": "u"}
        w["rts"]["r_%s" % g] = {"grant": g, "used": False}
    return w


def fresh(w, prefix):
    w["n"] += 1
    return "%s%d" % (prefix, w["n"])


def casdoor_refresh(w, crt):
    tok = w["cd_tokens"].get(crt)
    if tok is None or not tok["alive"]:
        return ("invalid", None, None)
    user = w["cd_users"][tok["user"]]
    if not user["active"]:
        return ("invalid", None, None)
    role = user["roles"][0] if user["roles"] else None
    if w["rotation"]:
        tok["alive"] = False
        new = fresh(w, "c")
        w["cd_tokens"][new] = {"user": tok["user"], "alive": True}
    else:
        new = crt
    return ("ok", new, role)


# ---------------------------------------------------------------- 线程（每步原子）
# 每个线程是 (名字, [步骤])；步骤是 (步名, 能否执行(w,ctx), 动作(w,ctx) -> 'done' 或 None)

ALWAYS = lambda w, c: True


def lock_free(g):
    return lambda w, c: w["locks"].get(g) in (None, c["id"])


def refresh_thread(tid, rt, impl, lose_casdoor_reply=False):
    """impl: A=无锁·整行回写；B=无锁·只改列；C=每条授权一把行锁，锁住整个续期（含调 Casdoor）。"""
    gid_of = lambda w: w["rts"][rt]["grant"] if rt in w["rts"] else None

    def read(w, c):
        g = gid_of(w)
        if impl == "C" and g:
            w["locks"][g] = c["id"]
        c["g"] = g
        if g is None:
            c["result"] = "未知令牌"
            return "done"
        c["snap"] = copy.deepcopy(w["grants"][g])
        if w["rts"][rt]["used"]:
            w["grants"][g]["revoked"] = True
            w["marks"].setdefault("reuse_revoke", w["t"])
            c["result"] = "重用→撤整条"
            release(w, c)
            return "done"
        if c["snap"]["revoked"]:
            c["result"] = "已撤销"
            release(w, c)
            return "done"
        c["presented_ok"] = True

    def call_casdoor(w, c):
        c["cd"] = casdoor_refresh(w, c["snap"]["crt"])
        c["cd_t"] = w["t"]
        if lose_casdoor_reply:
            c["result"] = "Casdoor 应答丢失→回滚"
            release(w, c)
            return "done"

    def commit(w, c):
        g = c["g"]
        status, new_crt, role = c["cd"]
        if status == "invalid":
            w["grants"][g]["revoked"] = True
            c["result"] = "Casdoor 拒→撤整条"
            release(w, c)
            return "done"
        if impl == "A":
            row = dict(c["snap"])
            row.update(crt=new_crt, role=role)
            w["grants"][g] = row  # 整行回写：快照里的 revoked=False 也写回去了
        else:
            w["grants"][g]["crt"] = new_crt
            w["grants"][g]["role"] = role
        w["rts"][rt]["used"] = True
        nrt = fresh(w, "r")
        w["rts"][nrt] = {"grant": g, "used": False}
        w["ats"].append((g, role, c["cd_t"]))  # 记的是向 Casdoor 问角色的时刻
        c["result"] = "续期成功" + ("（无角色）" if role is None else "")
        release(w, c)
        return "done"

    def release(w, c):
        if impl == "C" and c.get("g"):
            if w["locks"].get(c["g"]) == c["id"]:
                del w["locks"][c["g"]]

    def can(w, c):
        g = gid_of(w)
        return impl != "C" or g is None or w["locks"].get(g) in (None, c["id"])

    return (
        tid,
        [("读", can, read), ("调Casdoor", ALWAYS, call_casdoor), ("提交", ALWAYS, commit)],
    )


def revoke_thread(tid, g, impl):
    def act(w, c):
        w["grants"][g]["revoked"] = True
        w["marks"]["revoke"] = w["t"]
        c["result"] = "撤销"
        return "done"

    return (tid, [("撤销", lock_free(g) if impl == "C" else ALWAYS, act)])


def deactivate_thread(tid):
    def act(w, c):
        w["cd_users"]["u"]["active"] = False
        w["marks"]["deactivate"] = w["t"]
        c["result"] = "Casdoor 停用"
        return "done"

    return (tid, [("Casdoor停用", ALWAYS, act)])


def remove_role_thread(tid):
    def act(w, c):
        w["cd_users"]["u"]["roles"] = []
        w["marks"]["role_removed"] = w["t"]
        c["result"] = "Casdoor 去掉角色"
        return "done"

    return (tid, [("去角色", ALWAYS, act)])


def redeem_code_thread(tid, code, impl):
    """授权码换令牌：A/B=先查后写；C=条件更新（UPDATE ... WHERE used=false）一步完成。"""

    def read(w, c):
        if impl == "C":
            cd = w["codes"][code]
            if cd["used"]:
                c["result"] = "码已用"
                return "done"
            cd["used"] = True
            w["code_grants"].append(c["id"])
            c["result"] = "换到令牌"
            return "done"
        c["ok"] = not w["codes"][code]["used"]

    def commit(w, c):
        if not c["ok"]:
            c["result"] = "码已用"
            return "done"
        w["codes"][code]["used"] = True
        w["code_grants"].append(c["id"])
        c["result"] = "换到令牌"
        return "done"

    return (tid, [("读码", ALWAYS, read), ("写", ALWAYS, commit)])


def consent_thread(tid, impl):
    def read(w, c):
        if impl == "C":  # 同一事务里查客户端在不在并写授权码（外键/锁）
            if "k1" not in w["clients"]:
                c["result"] = "客户端已删→报错"
                return "done"
            w["clients"]["k1"]["authorized"] = True
            w["codes"]["new"] = {"used": False, "client": "k1"}
            c["result"] = "发了授权码"
            return "done"
        c["ok"] = "k1" in w["clients"]

    def write(w, c):
        if not c["ok"]:
            c["result"] = "客户端已删→报错"
            return "done"
        if "k1" in w["clients"]:
            w["clients"]["k1"]["authorized"] = True
        w["codes"]["new"] = {"used": False, "client": "k1"}
        c["result"] = "发了授权码"
        return "done"

    return (tid, [("查客户端", ALWAYS, read), ("写授权码", ALWAYS, write)])


def cleanup_thread(tid):
    def act(w, c):
        cl = w["clients"].get("k1")
        if cl and not cl["authorized"]:
            del w["clients"]["k1"]
            c["result"] = "删了没授权的客户端"
        else:
            c["result"] = "没删"
        return "done"

    return (tid, [("24h清理", ALWAYS, act)])


# ---------------------------------------------------------------- 穷举


def explore(world, threads, sequential=False):
    """返回所有终态 [(world, ctxs, trace)]。sequential=True 时按列出的顺序一个跑完再跑下一个。"""
    ctxs = [{"id": tid, "pc": 0} for tid, _ in threads]
    out = []

    def runnable(w, cs):
        r = []
        for i, (tid, steps) in enumerate(threads):
            c = cs[i]
            if c.get("finished"):
                continue
            if sequential and any(not cs[j].get("finished") for j in range(i)):
                continue
            name, can, _ = steps[c["pc"]]
            if can(w, c):
                r.append(i)
        return r

    def dfs(w, cs, trace):
        r = runnable(w, cs)
        if not r:
            out.append((w, cs, trace))
            return
        for i in r:
            w2, cs2 = copy.deepcopy(w), copy.deepcopy(cs)
            tid, steps = threads[i]
            c = cs2[i]
            name, _, act = steps[c["pc"]]
            w2["t"] += 1
            res = act(w2, c)
            c["pc"] += 1
            if res == "done" or c["pc"] >= len(steps):
                c["finished"] = True
            dfs(w2, cs2, trace + ["%s.%s" % (tid, name)])

    dfs(world, ctxs, [])
    return out


# ---------------------------------------------------------------- 规矩（终态检查）


def live_rts(w, g):
    return [r for r, v in w["rts"].items() if v["grant"] == g and not v["used"]]


def chk_revoke(w, cs):
    if "revoke" in w["marks"] and not w["grants"]["g1"]["revoked"]:
        return "撤销后授权又活了：「撤销以后…下一次调用就被拒」不成立"


def chk_fork(w, cs):
    g = w["grants"]["g1"]
    if not g["revoked"] and len(live_rts(w, "g1")) > 1:
        return "同一条授权有 %d 个能用的续期令牌（分叉），「续期令牌用过就作废」不成立" % len(live_rts(w, "g1"))


def chk_reuse(w, cs):
    presented = sum(1 for c in cs if c.get("presented_ok"))
    succeeded = sum(1 for c in cs if c.get("result", "").startswith("续期成功"))
    if succeeded >= 2:
        return "同一个续期令牌换成功 %d 次，没触发「再用就撤掉整条授权」" % succeeded


def chk_deact(w, cs):
    t = w["marks"].get("deactivate")
    if t is not None and any(at[2] > t for at in w["ats"]):
        return "Casdoor 停用之后再问 Casdoor，仍发出了访问令牌"


def chk_lost_revoke(w, cs):
    if any("撤整条" in (c.get("result") or "") for c in cs) and not w["grants"]["g1"]["revoked"]:
        return "一个请求已把整条授权撤掉，另一个请求后提交的整行回写又把它写活了"


def chk_role(w, cs):
    t = w["marks"].get("role_removed")
    if t is not None:
        after = [at for at in w["ats"] if at[2] > t]
        if any(at[1] is not None for at in after):
            return "去掉角色之后再问 Casdoor，仍按旧角色发令牌"
        if after and not w["grants"]["g1"]["revoked"]:
            return "spec 没定义：Casdoor 没拒但已无角色，续期『成功』发出无角色令牌、授权留着"


def chk_alive(gids):
    def f(w, cs):
        dead = [g for g in gids if w["grants"][g]["revoked"]]
        if dead:
            return "合法客户端的授权被撤掉了：%s（只能重新走登录和确认页）" % ",".join(dead)
        bad = [g for g in gids if not w["cd_tokens"].get(w["grants"][g]["crt"], {}).get("alive")]
        if bad:
            return "授权还在，但存的 Casdoor 续期令牌已失效：%s 下次续期必被撤" % ",".join(bad)

    return f


def chk_code_once(w, cs):
    if len(w["code_grants"]) > 1:
        return "同一个授权码换到 %d 次令牌：「授权码只能用一次」不成立" % len(w["code_grants"])


def chk_orphan(w, cs):
    if "k1" not in w["clients"] and "new" in w["codes"]:
        return "客户端被 24h 清理删了，确认页仍发出授权码（用户点了允许，客户端换令牌会失败或留下孤儿授权）"


# ---------------------------------------------------------------- 场景


IMPLS = {
    "A": "无锁·整行回写",
    "B": "无锁·只改列",
    "C": "每条授权一把行锁（锁住调 Casdoor）",
}


def scenarios():
    S = []
    for impl in "ABC":
        for rot in (True, False):
            tag = "Casdoor 轮换%s" % ("开(默认)" if rot else "关")
            S.append(("S1 同一续期令牌两次并发（客户端重试 / 偷来的令牌和本人抢）", impl, tag,
                      lambda impl=impl, rot=rot: (new_world(rot), [refresh_thread("续A", "r_g1", impl), refresh_thread("续B", "r_g1", impl)], False),
                      [chk_fork, chk_reuse, chk_lost_revoke]))
            S.append(("S2 续期 ∥ 本人在网页上撤销", impl, tag,
                      lambda impl=impl, rot=rot: (new_world(rot), [refresh_thread("续", "r_g1", impl), revoke_thread("撤", "g1", impl)], False),
                      [chk_revoke]))
            S.append(("S3 续期 ∥ 管理员在 Casdoor 停用此人", impl, tag,
                      lambda impl=impl, rot=rot: (new_world(rot), [refresh_thread("续", "r_g1", impl), deactivate_thread("停")], False),
                      [chk_deact]))
            S.append(("S4 续期 ∥ 管理员去掉他的全部角色", impl, tag,
                      lambda impl=impl, rot=rot: (new_world(rot), [refresh_thread("续", "r_g1", impl), remove_role_thread("去")], False),
                      [chk_role]))
            S.append(("S5 Casdoor 已换新、应答没回到 Mortise（超时/Mac 睡眠），客户端再续一次", impl, tag,
                      lambda impl=impl, rot=rot: (new_world(rot), [refresh_thread("续1", "r_g1", impl, lose_casdoor_reply=True), refresh_thread("续2", "r_g1", impl)], True),
                      [chk_alive(["g1"])]))
            S.append(("S6 同一次网页登录先后授权两个客户端，共用一个 Casdoor 续期令牌，各续一次", impl, tag,
                      lambda impl=impl, rot=rot: (new_world(rot, grants=("g1", "g2"), shared_crt=True), [refresh_thread("续g1", "r_g1", impl), refresh_thread("续g2", "r_g2", impl)], True),
                      [chk_alive(["g1", "g2"])]))
        S.append(("S7 Mortise 的应答没回到客户端，客户端拿旧续期令牌再续（顺序，不并发）", impl, "Casdoor 轮换关",
                  lambda impl=impl: (new_world(False), [refresh_thread("续1", "r_g1", impl), refresh_thread("续2", "r_g1", impl)], True),
                  [chk_alive(["g1"])]))
        S.append(("S8 同一个授权码两次并发换令牌", impl, "-",
                  lambda impl=impl: (new_world(False, codes=("code1",)), [redeem_code_thread("换A", "code1", impl), redeem_code_thread("换B", "code1", impl)], False),
                  [chk_code_once]))
        S.append(("S9 确认页点允许 ∥ 24 小时清理没授权的客户端", impl, "-",
                  lambda impl=impl: (new_world(False), [consent_thread("允许", impl), cleanup_thread("清理")], False),
                  [chk_orphan]))
    return S


def main():
    last = None
    for name, impl, tag, build, checks in scenarios():
        if name != last:
            print("\n## " + name)
            last = name
        world, threads, seq = build()
        finals = explore(world, threads, sequential=seq)
        bad = {}
        for w, cs, trace in finals:
            for chk in checks:
                msg = chk(w, cs)
                if msg:
                    bad.setdefault(msg, (trace, [c.get("result") for c in cs]))
        label = IMPLS[impl]
        if impl == "C" and name.startswith(("S8", "S9")):
            label = "条件更新 / 同一事务里查和写"
        elif impl in "AB" and name.startswith(("S8", "S9")):
            label = "先查后写（不带条件）"
        head = "- %s · %s · %d 种先后" % (label, tag, len(finals))
        if not bad:
            print(head + "：全部成立")
            continue
        for msg, (trace, results) in sorted(bad.items()):
            n = sum(1 for w, cs, _ in finals if any(chk(w, cs) == msg for chk in checks))
            print(head + "：%d 种违反 —— %s" % (n, msg))
            print("    例：%s  →  %s" % (" → ".join(trace), " / ".join(r or "?" for r in results)))


if __name__ == "__main__":
    main()
```
