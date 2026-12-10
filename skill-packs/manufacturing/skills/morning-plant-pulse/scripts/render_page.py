#!/usr/bin/env python3
"""晨报页面：读计算脚本的输出，写一份自成一体的 HTML 页面。

    python3 -I render_page.py --out <计算脚本的输出目录>

只读 --out 里的 pulse_model.json、figures.csv 和本目录的 page_style.css，只往 --out 里写
一个文件 晨报-<厂>-<生产日>.html。不联网，不读环境变量。只挑选和排版，不做算术：页面上
的每个数都取自 figures.csv 的某一行，所在的元素带 data-fig="<那一行的 id>"。
标准输出是「摘要要点」，一行一句，最后一行是页面文件的绝对路径；回复照它写。

退出码：0 写出了页面；2 自检没过，不写页面；3 输入不对（bad_input）；64 命令行写错；
1 脚本内部错误。只用标准库，Python 3.9 以上。
"""
import argparse
import csv
import html
import io
import json
import os
import re
import sys
import tempfile

MAX_INPUT_BYTES = 5 * 1024 * 1024   # 两个输入文件合计
MAX_PAGE_BYTES = 1024 * 1024
MAX_ROWS = 10                       # 每个列表最多显示几行
MAX_TEXT = 200                      # 单条来自数据的文字最多几个字
NOT_COMPUTABLE = "not computable"
REQUIRED_KEYS = ("context", "freshness", "data_problems", "exceptions", "downtime", "today")

# 表：飞书里的表名、页面上的叫法、计算脚本里覆盖范围和「用了哪个文件」的键。
TABLES = [
    ("site_profile", "厂区档案", None, "site_profile"),
    ("assets", "设备台账", None, "assets"),
    ("parts", "料号主数据", None, "items"),
    ("production_work_orders", "生产工单", "work_orders", "work_orders"),
    ("plan", "生产计划", "plan", "plan"),
    ("production_output", "产量记录", "output", "output"),
    ("downtime_events", "停机记录", "downtime", "downtime"),
    ("maintenance_work_orders", "维修工单", "maintenance", "maintenance"),
]
TABLE_ZH = {t[0]: t[1] for t in TABLES}

# 计算脚本给的英文状态词，换成页面上的中文；表里没有的词原样显示。
WORDS = {
    "requested": "你指定的",
    "set in the plant context": "厂区设置里定的",
    "latest complete production day in the exports (no day requested)": "没指定，取数据齐的最近一天",
    "only part of that day is in": "这一天的数据只到了一部分",
    "proposed, awaiting approval": "待确认",
    "approved": "已确认",
    "comparable": "可比",
    "held out": "没进合计",
    "not comparable, unit conflict": "单位冲突",
    "data incomplete": "数据不全",
    "no plan": "没有计划",
    "plan not available": "看不到计划",
    "output not available": "看不到产量",
    "no output recorded": "没有产量",
    "asset": "设备",
    "part": "料号",
    "production work order": "生产工单",
}
PROBLEM_CLASS = {"1": "对不上的记录", "2": "写法不一致", "3": "丢了前导零", "4": "版本后缀不同",
                 "5": "大小写或空格不同", "6": "单边记录有反证", "8": "重复", "units": "单位冲突"}


class UsageError(Exception):
    pass


class BadInput(Exception):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise UsageError(message)


def esc(text):
    """来自数据的文字：截到 MAX_TEXT 个字，再按 HTML 转义。"""
    s = "" if text is None else str(text)
    if len(s) > MAX_TEXT:
        s = s[:MAX_TEXT] + "…"
    return html.escape(s, quote=True)


def word(text):
    return WORDS.get(text, text)


def local(text):
    """计算脚本的当地时刻 '2026-12-01 08:00 (plant local)'，去掉后面的说明。"""
    return re.sub(r"\s*\(plant local\)$", "", text) if isinstance(text, str) else None


def group(value):
    """整数部分加千位分隔，别的不动。"""
    m = re.fullmatch(r"(-?)(\d+)(\.\d+)?", value)
    if not m:
        return value
    return m.group(1) + "{:,}".format(int(m.group(2))) + (m.group(3) or "")


def safe_name(site):
    """文件名里的厂名：不让它带出目录，也不留控制字符和空白。"""
    parts = ["_" if p.startswith(".") else p for p in re.split(r"[/\\]", str(site or ""))]
    name = re.sub(r"[\x00-\x1f\x7f\s]", "_", "_".join(parts))[:40]
    return name or "未命名"


def as_list(x):
    return x if isinstance(x, list) else []


def as_dict(x):
    return x if isinstance(x, dict) else {}


class Page:
    def __init__(self, model, figures):
        self.m = model
        self.figures = figures
        self.missing = []       # 页面要用、figures.csv 里没有的 id
        self.ctx = as_dict(model["context"])
        self.fresh = as_dict(model["freshness"])
        self.day = self.fresh.get("production_day")
        self.today = as_dict(model["today"])
        self.problems = as_dict(model["data_problems"])
        self.exceptions = as_dict(model["exceptions"])
        self.downtime = as_dict(model["downtime"])
        self.unavailable = [u for u in as_list(self.ctx.get("unavailable")) if isinstance(u, dict)]
        self.down = [x for x in as_list(self.exceptions.get("items")) if as_dict(x).get("kind") == "machine_down"]
        self.problem_rows = 0
        self.claimed = set()    # 「要拍板的事」已经用掉的数据问题编号

    # -- 数 ------------------------------------------------------------------
    def value(self, fid):
        """figures.csv 里这一行的值；没有这一行就记下来，自检会拦。算不出时返回 None。"""
        if fid not in self.figures:
            if fid not in self.missing:
                self.missing.append(fid)
            return None
        v = self.figures[fid]
        return None if v == NOT_COMPUTABLE else v

    def shown(self, fid, suffix="", unknown="算不出"):
        v = self.value(fid)
        return unknown if v is None else group(v) + suffix

    def fig(self, fid, suffix="", unknown="算不出", tag="span"):
        return '<%s class="num" data-fig="%s">%s</%s>' % (tag, esc(fid), esc(self.shown(fid, suffix, unknown)), tag)

    def num(self, fid, suffix="", unknown="算不出"):
        return self.fig(fid, suffix, unknown, tag="td")

    def bar(self, fid):
        """一根条：宽度就是 figures.csv 里那一行的值，超过 100 的画满；算不出时是虚线空条。不做算术。"""
        v = self.value(fid)
        if v is None or not re.fullmatch(r"\d+(\.\d+)?", v):
            return '<div class="bar bar--unknown"></div>'
        return '<div class="bar"><div class="bar-fill" data-bar="%s" style="width:%s%%"></div></div>' % (
            esc(fid), "100" if float(v) > 100 else v)

    def tile(self, label, body, alert=None, fid=None):
        """要点数字的一块；alert 是有事时的语义色，fid 那一行不是 0 才算有事。"""
        tone = alert if alert and fid and self.value(fid) not in (None, "0") else "neutral"
        return '<div class="tile tile--%s"><span class="tile-label">%s</span><span class="tile-figure">%s</span></div>' % (
            tone, label, body)

    def badge(self, fid):
        return ' <span class="badge">%s 条</span>' % self.fig(fid)

    # -- 小零件 ----------------------------------------------------------------
    @staticmethod
    def ident(text):
        return '<td class="id">%s</td>' % esc(text)

    @staticmethod
    def pill(kind, text):
        return '<span class="status status--%s">%s</span>' % (kind, esc(text))

    @staticmethod
    def refs(refs):
        shown = [esc(r) for r in as_list(refs)[:3]]
        return '<div class="refs">涉及的记录：%s</div>' % "、".join(shown) if shown else ""

    @staticmethod
    def table(head, rows, total=None):
        """rows 是已经拼好的 <tr>；total 是没截断前的行数，超过 MAX_ROWS 时在表下注明。"""
        out = ['<div class="table-scroll"><table><thead><tr>%s</tr></thead><tbody>' % "".join(head)]
        out.extend(rows[:MAX_ROWS])
        out.append("</tbody></table></div>")
        if (total if total is not None else len(rows)) > MAX_ROWS:
            out.append('<p class="note">只显示前 10 行</p>')
        return "\n".join(out)

    @staticmethod
    def ul(items, cls="", item="", tag="ul"):
        """items 是已经转义好的 <li> 内容；超过 MAX_ROWS 时在下面注明。"""
        li = '<li class="%s">' % item if item else "<li>"
        out = "<%s%s>%s</%s>" % (tag, ' class="%s"' % cls if cls else "",
                                 "".join(li + x + "</li>" for x in items[:MAX_ROWS]), tag)
        return out + ('\n<p class="note">只显示前 10 行</p>' if len(items) > MAX_ROWS else "")

    def good_total(self, unit):
        """良品合计那一行的 id：按单位的那行；生产日数据不全时计算脚本只给一行不分单位的「算不出」。"""
        by_unit, whole = "out.%s.total.good.%s" % (self.day, unit), "out.%s.total.good" % self.day
        return whole if by_unit not in self.figures and whole in self.figures else by_unit

    @staticmethod
    def panel(title, body, tone=None):
        return '<section class="panel"%s>\n<h2>%s</h2>\n%s\n</section>' % (
            ' data-tone="%s"' % tone if tone else "", title, "\n".join(b for b in body if b))

    @staticmethod
    def th(text, num=False):
        return '<th class="num">%s</th>' % text if num else "<th>%s</th>" % text

    # -- 面板 ------------------------------------------------------------------
    def header(self):
        source = "；".join(word(x) for x in str(self.fresh.get("day_source") or "").split("; ") if x)
        day = self.day
        if self.downtime:
            down = self.fig("dt.window.ongoing") + " 台"
            stops = "%s 分钟 · %s 次" % (self.fig("dt.%s.minutes" % day), self.fig("dt.%s.events" % day)) if self.today else "算不出"
        else:
            down = stops = "看不到"
        tiles = [
            self.tile("还停着", down, "critical", "dt.window.ongoing" if self.downtime else None),
            self.tile("生产日停机", stops),
            self.tile("拖期", self.fig("exc.late") + " 张", "warn", "exc.late"),
            self.tile("要拍板", self.fig("decide.count") + " 条", "warn", "decide.count"),
            self.tile("数据问题", self.fig("problems.count") + " 条"),
        ]
        return "\n".join([
            '<header class="page-header">',
            '<div class="page-head">',
            "<h1>晨报 · %s</h1>" % esc(self.ctx.get("site") or "未命名"),
            '<span class="page-day">生产日 %s</span>' % esc(day),
            '<span class="meta page-times">生成 %s · 数据截至 %s</span>' % (
                esc(local(self.ctx.get("run_time_local")) or "不明"), esc(local(self.fresh.get("data_as_of_local")) or "不明")),
            "</div>",
            '<p class="meta">%s%s</p>' % (
                "%s · " % esc(source) if source else "", esc(self.ctx.get("day_boundary") or "生产日起点不明")),
            '<div class="tiles">', "\n".join(tiles), "</div>",
            "</header>"])

    def still_down(self):
        if not self.down:
            return ""
        rows = []
        for n, x in enumerate(self.down, 1):
            d = as_dict(x.get("detail"))
            fid = "down.%d.minutes" % n
            state = ('<span class="status status--critical" data-fig="%s">还在停</span>' % esc(fid)
                     if self.value(fid) is None else self.fig(fid, " 分钟"))
            rows.append("<tr>%s%s<td>%s</td><td>%s</td></tr>" % (
                self.ident(x.get("ref")), self.ident(local(d.get("down_since")) or "不明"), state,
                esc(" ".join(str(v) for v in (d.get("code"), d.get("text")) if v))))
        head = [self.th("机台"), self.th("从什么时候停"), self.th("状态"), self.th("原因")]
        return self.panel("还停着的机台", [self.table(head, rows)], tone="critical")

    def sources(self):
        coverage = as_dict(self.fresh.get("coverage"))
        used = as_dict(self.ctx.get("files_used"))
        whole = {u.get("table") for u in self.unavailable if u.get("column") is None}
        cols = {}
        for u in self.unavailable:
            if u.get("column") is not None:
                cols.setdefault(u.get("table"), []).append(str(u.get("column")))
        ranked = []
        for i, (name, zh, cov_key, used_key) in enumerate(TABLES):
            cov = as_dict(coverage.get(cov_key)) if cov_key else {}
            covers = "%s 到 %s" % (cov.get("first"), cov.get("last")) if cov.get("first") and cov.get("last") else "—"
            if name in whole:
                order, status, covers = 0, self.pill("critical", "看不到"), "看不到"
            elif used_key not in used:
                order, status, covers = 0, self.pill("critical", "看不到"), "看不到"
            elif name in cols:
                order, status = 1, self.pill("warn", "看不到 %s 列" % "、".join(cols[name]))
            else:
                order, status = 2, self.pill("good", "取到了")
            ranked.append((order, i, '<tr><td>%s <span class="id sub">%s</span></td><td class="num id">%s</td><td>%s</td></tr>' % (
                esc(zh), esc(name), esc(covers), status)))
        body = [self.table([self.th("表"), self.th("覆盖到哪天", True), self.th("状态")], [r[2] for r in sorted(ranked)])]

        gaps = as_list(self.fresh.get("gaps"))
        if gaps:
            body.append("<h3>生产日缺什么</h3>\n" + self.ul([esc(g) for g in gaps]))
        else:
            body.append("<p>生产日 %s 要用的数据都到了。</p>" % esc(self.day))
        short = [d for d in as_list(self.fresh.get("incomplete_days")) if isinstance(d, dict)]
        if short:
            body.append("<h3>数据不全的日子（%s 天）</h3>\n%s" % (
                self.fig("fresh.incomplete_days"),
                self.ul(["%s：%s%s" % (esc(d.get("day")), esc(d.get("gap")), self.refs(d.get("source_refs"))) for d in short])))
        outside = as_list(self.problems.get("class7"))
        if outside:
            body.append("<h3>日期落在各表共有区间之外的行</h3>\n" + self.ul([esc(x) for x in outside]))
        if self.unavailable:
            items = []
            for u in self.unavailable:
                what = TABLE_ZH.get(u.get("table"), str(u.get("table")))
                if u.get("column") is not None:
                    what += "的 %s 列" % u.get("column")
                items.append("%s：%s" % (esc(what), esc("、".join(str(x) for x in as_list(u.get("not_computable"))) or "没有受影响的数")))
            body.append("<h3>因为看不到而算不出的</h3>\n" + self.ul(items))
        body.append('<p class="note">日记录 <span class="id">%s</span>：%s</p>' % (
            esc("%s_%s" % (self.ctx.get("site") or "未命名", self.day)),
            "数据齐" if self.fresh.get("data_complete") else "数据不全"))
        return self.panel("数据来源和缺口", body)

    def numbered(self, cls, key, refs=None):
        """编号的数据问题里类别、键和涉及的记录都对得上的那一条（同一个键可能有几条，靠涉及的记录分开）。"""
        for p in as_list(self.problems.get("numbered")):
            if isinstance(p, dict) and str(p.get("class")) in cls and p.get("key") == key and (
                    refs is None or p.get("source_refs") == refs) and p.get("n") not in self.claimed:
                self.claimed.add(p.get("n"))   # 一条只认领一次：键和涉及的记录都一样时也不会同一条出现两次
                return p
        return None

    def what(self, problem, fallback, tag="td"):
        """数据问题的那句话：有编号时它就是 figures.csv 里 problem.N.what 那一行。"""
        if problem and problem.get("n") is not None:
            fid = "problem.%s.what" % problem["n"]
            return '<%s data-fig="%s">%s</%s>' % (tag, esc(fid), esc(self.value(fid) or problem.get("what")), tag)
        return "<%s>%s</%s>" % (tag, esc(fallback), tag)

    def decisions(self):
        waiting = as_dict(self.problems.get("waiting_on_decision"))
        rows = []
        for e in as_list(waiting.get("normalizations")):
            e = as_dict(e)
            fallback = "%s 里写成 %s，料号主数据里是 %s" % (e.get("source"), e.get("verbatim"), e.get("canonical"))
            rows.append("<tr><td>%s</td>%s<td>确认之前，用到这种写法的那几行的数标「待确认」</td></tr>" % (
                self.pill("warn", word(e.get("status") or "proposed, awaiting approval")),
                self.what(self.numbered(("2", "3", "4", "5"), e.get("verbatim"), e.get("source_refs")), fallback)))
        for part, c in as_dict(waiting.get("unit_conflicts")).items():
            c = as_dict(c)
            fallback = "%s 的单位对不上：%s 对 %s" % (part, "/".join(str(u) for u in as_list(c.get("export_units"))), c.get("item_unit"))
            rows.append("<tr><td>%s</td>%s<td>这个料号不算差额和完成率，等人定换算关系</td></tr>" % (
                self.pill("critical", "单位冲突"), self.what(self.numbered(("units",), part), fallback)))
        for d in as_list(self.problems.get("duplicates")):
            d = as_dict(d)
            fallback = "%s 在 %s %s 有重复的产量行" % (d.get("work_order"), d.get("day"), d.get("shift"))
            rows.append("<tr><td>%s</td>%s<td>这几行不进任何合计，等人说哪一行是真的</td></tr>" % (
                self.pill("warn", "重复的产量行"), self.what(self.numbered(("8",), d.get("work_order"), d.get("source_refs")), fallback)))
        if not rows:
            return self.panel("要拍板的事", ["<p>今天没有要拍板的事</p>"])
        head = [self.th("类别"), self.th("是什么"), self.th("影响哪个数")]
        return self.panel("要拍板的事" + self.badge("decide.count"), [self.table(head, rows)])

    def output(self):
        parts = as_dict(self.today.get("parts"))
        if not parts:
            return self.panel("产量对计划", ["<p>生产日 %s 没有可以对的计划和产量。</p>" % esc(self.day)])
        rows, bars = [], []
        for part, a in parts.items():
            a = as_dict(a)
            base = "out.%s.%s" % (self.day, part)
            status = a.get("status")
            if status == "comparable":
                pill = self.pill("warn", "待确认") if a.get("provisional") else (
                    self.pill("warn", "低于计划") if a.get("under_plan") else self.pill("good", "达到计划"))
            elif status == "not comparable, unit conflict":
                pill = self.pill("critical", "单位冲突")
            else:
                pill = self.pill("warn", word(status) or "不明")
            rows.append("<tr>%s%s<td>%s</td>%s<td>%s</td>%s%s<td>%s</td></tr>" % (
                self.ident(part), self.num(base + ".planned"), esc(a.get("planned_unit") or ""),
                self.num(base + ".good"), esc(a.get("good_unit") or ""),
                self.num(base + ".variance"), self.num(base + ".completion_pct", "%"), pill))
            bars.append('<span class="id">%s</span>%s%s%s' % (
                esc(part), self.bar(base + ".completion_pct"), self.fig(base + ".completion_pct", "%"), pill))
        head = [self.th("料号"), self.th("计划", True), self.th("单位"), self.th("良品", True), self.th("单位"),
                self.th("差额", True), self.th("完成率", True), self.th("状态")]
        body = [self.ul(bars, "bars", "bar-row"), self.table(head, rows)]
        planned, good = as_dict(self.today.get("planned_qty")), as_dict(self.today.get("actual_qty"))
        totals = []
        for unit in list(planned) + [u for u in good if u not in planned]:
            totals.append("<tr><td>合计（%s）</td>%s%s</tr>" % (
                esc(unit),
                self.num("out.%s.total.planned.%s" % (self.day, unit)) if unit in planned else '<td class="num id">—</td>',
                self.num(self.good_total(unit)) if unit in good else '<td class="num id">—</td>'))
        if totals:
            body.append("<h3>合计</h3>")
            body.append(self.table([self.th("按单位"), self.th("计划", True), self.th("良品", True)], totals))
            body.append('<p class="note">合计是按你的权限看得到的部分；单位不同的不相加，合计不算完成率。</p>')
        return self.panel("产量对计划", body)

    def oee(self):
        ids = [("时间稼动率", "availability"), ("性能稼动率", "performance"), ("良率", "quality"), ("综合效率", "oee")]
        if not self.today:
            return self.panel("设备综合效率", ["<p>算不出：生产日没有可算的数据。</p>"])
        values = [self.value("oee.%s.%s" % (self.day, k)) for _, k in ids]
        if all(v is None for v in values):
            body = ["<p>%s</p>" % self.fig("oee.%s.oee" % self.day)]
        else:
            body = [self.table([self.th(zh, True) for zh, _ in ids],
                               ["<tr>%s</tr>" % "".join(self.num("oee.%s.%s" % (self.day, k)) for _, k in ids)])]
        reasons = []
        for r in as_list(self.today.get("oee_by_asset")):
            for why in as_list(as_dict(r).get("why_not")):
                if why not in reasons:
                    reasons.append(why)
        if reasons:
            body.append(self.ul([esc(w) for w in reasons]))
        return self.panel("设备综合效率", body)

    def ranking(self, title, entries, kind, label, rank_key):
        ranked = sorted((e for e in entries if e.get(rank_key) is not None), key=lambda e: e[rank_key])
        if not ranked:
            return ""
        main, sub = (("minutes", "分钟"), ("events", "次")) if rank_key == "rank_minutes" else (("events", "次"), ("minutes", "分钟"))
        rows = []
        for e in ranked:
            base = "dt.%s.%s.%s" % (label, kind, e.get("key"))
            rows.append('<span class="rank-no id">%s</span><span class="id">%s</span>%s'
                        '<span class="rank-main">%s %s</span><span class="rank-sub">%s %s</span>' % (
                            esc(e.get(rank_key)), esc(e.get("key")), self.bar("%s.%s_bar_pct" % (base, main[0])),
                            self.fig("%s.%s" % (base, main[0])), main[1], self.fig("%s.%s" % (base, sub[0])), sub[1]))
        return '<div class="rank-block">\n<h4>%s</h4>\n%s\n</div>' % (title, self.ul(rows, "rank", "rank-row", tag="ol"))

    def stops(self):
        if not self.downtime:
            return self.panel("停机", ["<p>看不到停机记录，停机这一块算不出。</p>"])
        body = []
        stops = [as_dict(s) for s in as_list(self.today.get("stops"))]
        if self.today:
            body.append("<p>生产日 %s：%s 次停机，%s 分钟。</p>" % (
                esc(self.day), self.fig("dt.%s.events" % self.day), self.fig("dt.%s.minutes" % self.day)))
        rows = []
        for n, s in enumerate(stops, 1):
            ongoing = "ongoing" in as_list(s.get("flags"))
            rows.append("<tr>%s%s%s%s<td>%s</td></tr>" % (
                self.ident(s.get("asset")), self.ident(local(s.get("start")) or "不明"),
                self.num("stop.%s.%d.minutes" % (self.day, n), unknown="还在停" if ongoing else "算不出"),
                self.ident(s.get("code") or "没写"), esc(s.get("text") or "")))
        if rows:
            head = [self.th("机台"), self.th("开始"), self.th("分钟", True), self.th("原因代码"), self.th("说明")]
            body.append(self.table(head, rows))
        elif self.today:
            body.append("<p>生产日当天没有停机记录。</p>")

        window = as_list(self.fresh.get("activity_window"))
        scope = "取到的全部数据（%s 到 %s）" % (esc(window[0]), esc(window[1])) if len(window) == 2 else "取到的全部数据"
        if self.value("dt.window.uncoded_events") is None:
            body.append("<p>%s：%s 次停机；没有原因代码这一列，没写原因的有几次算不出。</p>" % (scope, self.fig("dt.window.events")))
        else:
            body.append("<p>%s：%s 次停机里 %s 次没写原因。</p>" % (
                scope, self.fig("dt.window.events"), self.fig("dt.window.uncoded_events")))

        month = as_dict(self.downtime.get("month"))
        label = str(month.get("label") or "")
        if label:
            assets = [as_dict(e) for e in as_list(month.get("by_asset"))]
            codes = [as_dict(e) for e in as_list(month.get("by_code"))]
            blocks = [self.ranking("机台 · 按停机分钟", assets, "asset", label, "rank_minutes"),
                      self.ranking("机台 · 按停机次数", assets, "asset", label, "rank_events"),
                      self.ranking("原因 · 按停机分钟", codes, "code", label, "rank_minutes"),
                      self.ranking("原因 · 按停机次数", codes, "code", label, "rank_events")]
            body.append('<h3>排名 · 当月到生产日 <span class="id sub">%s</span></h3>' % esc(label.replace("..", " 到 ")))
            body.append('<div class="rank-grid">\n%s\n</div>' % "\n".join(b for b in blocks if b))
            body.append('<p class="note">还停着的那次算一次，不算分钟；没写原因的不进按原因的排名。</p>')
        return self.panel("停机", body)

    def loss(self):
        if not self.today:
            return self.panel("损失", ["<p>生产日 %s 的损失算不出。</p>" % esc(self.day)])
        currency = self.ctx.get("currency") or "（币种不明）"
        cost_hidden = any(u.get("table") == "parts" and u.get("column") in (None, "std_cost") for u in self.unavailable)
        total_id = "scrapusd.%s.total" % self.day
        priced = self.value(total_id) is not None
        scrap = [as_dict(s) for s in as_list(self.today.get("scrap"))]
        rows = []
        for s in scrap:
            cells = [self.ident(s.get("part")), self.num("scrap.%s.%s" % (self.day, s.get("part"))), "<td>%s</td>" % esc(s.get("unit") or "")]
            if priced:
                cells.append(self.num("scrapusd.%s.%s" % (self.day, s.get("part"))))
            rows.append("<tr>%s</tr>" % "".join(cells))
        head = [self.th("料号"), self.th("报废数量", True), self.th("单位")]
        if priced:
            head.append(self.th("折成金额（%s）" % esc(currency), True))
        body = [self.table(head, rows)] if rows else []
        if priced:
            body.append("<p>报废折成 %s %s。</p>" % (self.fig(total_id), esc(currency)))
        elif cost_hidden:
            body.append("<p>看不到成本，损失没折成钱。</p>")
        else:
            body.append("<p>报废没折成钱。</p>")
        if self.value("dtusd.%s" % self.day) is not None:
            body.append("<p>停机折成 %s %s。</p>" % (self.fig("dtusd.%s" % self.day), esc(currency)))
        elif self.today.get("rate_source") == "unset":
            body.append("<p>停机没折成钱：没有每小时停机成本。</p>")
        else:
            body.append("<p>停机没折成钱：停机分钟算不出。</p>")
        why = [w for w in as_list(self.today.get("unpriced"))]
        if why:
            body.append(self.ul([esc(w) for w in why], "note"))
        return self.panel("损失", body)

    def late(self):
        late = [as_dict(x) for x in as_list(self.exceptions.get("late_jobs"))]
        if not late:
            body = ["<p>没有拖期的工单</p>"]
        else:
            rows = ["<tr>%s%s%s%s</tr>" % (self.ident(x.get("work_order")), self.ident(x.get("part")), self.ident(x.get("due")),
                                           self.num("exc.late.%s.days_late" % x.get("work_order"))) for x in late]
            body = [self.table([self.th("工单"), self.th("料号"), self.th("交期"), self.th("拖了几天", True)], rows)]
        if as_list(self.exceptions.get("late_undeterminable")):
            body.append('<p class="note">另有 %s 张到期的工单判断不了有没有拖期（单位冲突，或者它的产量行没进合计）。</p>'
                        % self.fig("exc.late_undeterminable"))
        return self.panel("拖期", body)

    def data_problems(self):
        rows = []
        for p in as_list(self.problems.get("numbered")):
            p = as_dict(p)
            cell = self.what(p, p.get("what"), tag="div")
            rows.append('<tr><td class="num id">%s</td><td>%s</td><td>%s%s</td><td>%s</td></tr>' % (
                esc(p.get("n")), esc(PROBLEM_CLASS.get(str(p.get("class")), str(p.get("class")))),
                cell, self.refs(p.get("source_refs")), esc(p.get("fix") or "")))
        self.problem_rows = len(rows)
        body = []
        if rows:   # 编号的表不截断：表头的条数要等于表里的行数
            head = [self.th("编号", True), self.th("类别"), self.th("是什么"), self.th("怎么处理")]
            body.append('<div class="table-scroll"><table><thead><tr>%s</tr></thead><tbody>\n%s\n</tbody></table></div>' % (
                "".join(head), "\n".join(rows)))
        else:
            body.append("<p>没有编号的数据问题。</p>")
        checked = [as_dict(c) for c in as_list(self.problems.get("checked_nothing_wrong"))]
        if checked:
            body.append("<h3>查过，没问题</h3>\n" + self.ul([
                '<span class="id">%s</span>（%s）：%s' % (esc(c.get("record")), esc(word(c.get("type"))), esc(c.get("line")))
                for c in checked]))
        return self.panel("数据问题" + self.badge("problems.count"), body)

    def render(self, style):
        title = "晨报 · %s · %s" % (self.ctx.get("site") or "未命名", self.day)
        blocks = [self.header(), self.still_down(), self.sources(), self.decisions(), self.output(), self.oee(),
                  self.stops(), self.loss(), self.late(), self.data_problems(),
                  '<footer class="page-footer">由晨报技能的计算脚本和渲染脚本生成 · 本页不含趋势：没有存每天的记录</footer>']
        return "\n".join([
            "<!DOCTYPE html>", '<html lang="zh-CN">', "<head>", '<meta charset="utf-8">',
            '<meta name="viewport" content="width=device-width, initial-scale=1">',
            "<title>%s</title>" % esc(title), "<style>", style.strip(), "</style>", "</head>", "<body>",
            '<div class="page">', "\n".join(b for b in blocks if b), "</div>", "</body>", "</html>", ""])

    # -- 摘要要点 --------------------------------------------------------------
    def summary(self):
        day = self.day
        source = "；".join(word(x) for x in str(self.fresh.get("day_source") or "").split("; ") if x)
        lines = ["生产日 %s%s" % (day, "（%s）" % source if source else "")]
        if self.down:
            lines.append("还停着 %s 台：%s" % (self.shown("dt.window.ongoing"), "、".join(str(x.get("ref")) for x in self.down[:MAX_ROWS])))
        else:
            lines.append("没有还停着的机台")
        gaps = [str(g) for g in as_list(self.fresh.get("gaps"))]
        line = "数据缺口：" + "；".join(gaps[:3]) if gaps else "数据齐"
        if as_list(self.fresh.get("incomplete_days")):
            line += "；取到的数据里另有 %s 天不全" % self.shown("fresh.incomplete_days")
        lines.append(line)
        planned, good = as_dict(self.today.get("planned_qty")), as_dict(self.today.get("actual_qty"))
        if planned or good:
            # 几个单位的合计是各算各的；不说清楚，读起来像一个数写了两遍。
            # 只数算得出的：生产日不全时良品退到一行不分单位的「算不出」，那不是单位的事。
            apart = lambda ids: "（单位不同，没相加）" if len([i for i in ids if self.value(i) is not None]) > 1 else ""
            lines.append("计划合计 %s%s；良品合计 %s%s" % (
                "、".join("%s %s" % (self.shown("out.%s.total.planned.%s" % (day, u)), u) for u in planned) or "没有",
                apart(["out.%s.total.planned.%s" % (day, u) for u in planned]),
                "、".join(self.shown(self.good_total(u)) + (" %s" % u if self.value(self.good_total(u)) is not None else "")
                         for u in good) or "没有",
                apart([self.good_total(u) for u in good])))
        else:
            lines.append("计划合计和良品合计：算不出")
        lines.append("设备综合效率：%s" % (self.shown("oee.%s.oee" % day) if self.today else "算不出"))
        if self.downtime and self.today:
            line = "生产日停机 %s 次、%s 分钟" % (self.shown("dt.%s.events" % day), self.shown("dt.%s.minutes" % day))
            top = [as_dict(e) for e in as_list(as_dict(self.downtime.get("day")).get("by_asset")) if as_dict(e).get("rank_minutes") == 1]
            if top:
                line += "；停得最久的是 %s（%s 分钟）" % (top[0].get("key"), self.shown("dt.%s.asset.%s.minutes" % (day, top[0].get("key"))))
            lines.append(line)
        else:
            lines.append("生产日停机：算不出")
        late = [as_dict(x) for x in as_list(self.exceptions.get("late_jobs"))]
        lines.append("拖期 %s 张%s" % (self.shown("exc.late"), "：" + "、".join(str(x.get("work_order")) for x in late[:3]) if late else ""))
        lines.append("要拍板的事 %s 条" % self.shown("decide.count"))
        lines.append("数据问题 %s 条" % self.shown("problems.count"))
        if self.unavailable:
            unseen = []
            for u in self.unavailable[:MAX_ROWS]:
                zh = TABLE_ZH.get(u.get("table"), str(u.get("table")))
                unseen.append("%s（整张表）" % zh if u.get("column") is None else "%s的 %s 列" % (zh, u.get("column")))
            lines.append("看不到：" + "；".join(unseen) + ("；其余见页面" if len(self.unavailable) > MAX_ROWS else ""))
        return [re.sub(r"\s+", " ", l) for l in lines]


def self_check(page, text):
    failed = ["figures.csv 里没有页面要用的这一行：%s" % fid for fid in page.missing]
    count = page.problems.get("count")
    if str(count) != page.figures.get("problems.count") or count != page.problem_rows:
        failed.append("数据问题的条数对不上：表头 %s，表里 %s 行，data_problems.count 是 %s" % (
            page.figures.get("problems.count"), page.problem_rows, count))
    for attr, fid in re.findall(r'(data-fig|data-bar)="([^"]*)"', text):
        if html.unescape(fid) not in page.figures:
            failed.append("页面里的 %s 不在 figures.csv 里：%s" % (attr, html.unescape(fid)))
    low = text.lower()
    for bad in ("<script", "<iframe", "<form", "<link"):
        if bad in low:
            failed.append("页面里出现了 %s" % bad)
    if re.search(r"""=\s*["']\s*(?:https?:|//)""", low):
        failed.append("页面里有指向外部地址的属性值")
    for style in re.findall(r"<style>(.*?)</style>", low, flags=re.S):
        for bad in ("@import", "url("):
            if bad in style:
                failed.append("样式里出现了 %s" % bad)
    if len(text.encode("utf-8")) > MAX_PAGE_BYTES:
        failed.append("页面超过 1 MB")
    return failed


def load(out):
    if not os.path.isdir(out):
        raise BadInput("--out 不是目录")
    model_path, figures_path = os.path.join(out, "pulse_model.json"), os.path.join(out, "figures.csv")
    for path in (model_path, figures_path):
        if not os.path.isfile(path):
            raise BadInput("缺 %s" % os.path.basename(path))
    if os.path.getsize(model_path) + os.path.getsize(figures_path) > MAX_INPUT_BYTES:
        raise BadInput("两个输入文件合计超过 5 MB")
    try:
        with open(model_path, encoding="utf-8") as f:
            model = json.load(f)
        with open(figures_path, encoding="utf-8", newline="") as f:
            rows = list(csv.DictReader(io.StringIO(f.read())))
    except (OSError, ValueError, csv.Error) as e:
        raise BadInput("读不了输入：%s" % type(e).__name__)
    if not isinstance(model, dict) or any(k not in model for k in REQUIRED_KEYS):
        raise BadInput("pulse_model.json 缺顶层键")
    if not isinstance(model["context"], dict) or not isinstance(model["freshness"], dict):
        raise BadInput("pulse_model.json 的 context 或 freshness 不对")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(model["freshness"].get("production_day"))):
        raise BadInput("freshness.production_day 不是日期")
    if any("id" not in r or r.get("value") is None for r in rows):
        raise BadInput("figures.csv 缺 id 或 value 列")
    return model, {r["id"]: r["value"] for r in rows}


def main(argv):
    parser = Parser(prog="render_page.py", description="晨报页面：读计算脚本的输出，写一份 HTML 页面。")
    parser.add_argument("--out", required=True, help="计算脚本的输出目录")
    args = parser.parse_args(argv)
    model, figures = load(args.out)
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "page_style.css"), encoding="utf-8") as f:
        style = f.read()
    page = Page(model, figures)
    text = page.render(style)
    lines = page.summary()
    failed = self_check(page, text)
    if failed:
        sys.stderr.write("自检没过，页面没写：\n" + "\n".join("- " + x for x in failed) + "\n")
        return 2
    name = "晨报-%s-%s.html" % (safe_name(page.ctx.get("site")), page.day)
    target = os.path.join(args.out, name)
    fd, tmp = tempfile.mkstemp(dir=args.out, prefix=".render-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        os.replace(tmp, target)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    sys.stdout.write("\n".join(lines + [os.path.abspath(target)]) + "\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except UsageError as e:
        sys.stderr.write("用法：python3 -I render_page.py --out <计算脚本的输出目录>\n%s\n" % e)
        sys.exit(64)
    except BadInput as e:
        sys.stderr.write("bad_input: %s\n" % e)
        sys.exit(3)
    except Exception as e:   # 不把数据里的文字带进报错
        sys.stderr.write("internal_error: %s\n" % type(e).__name__)
        sys.exit(1)
