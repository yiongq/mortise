#!/usr/bin/env python3
"""Compute the facts a breakdown diagnosis cites, from a fetch directory.

Usage:
  python3 -I scripts/facts.py --exports <dir> --asset <asset_id> --term <word> [--term <word> ...]

Reads only the CSV files and fetch_report.json in --exports (the format written
by scripts/mortise_fetch.py, same as demo-data/factory/). No network, no
environment variables. Prints one JSON object; on error prints nothing to
stdout, one reason word to stderr, and exits non-zero.
"""

import csv
import json
import os
import re
import sys
from datetime import datetime

try:
    from zoneinfo import ZoneInfo
except ImportError:  # Python < 3.9
    ZoneInfo = None

TABLES = ["site_profile", "assets", "downtime_events", "maintenance_work_orders", "pm_plans"]
COLUMNS = {
    "site_profile": ["site", "timezone", "day_start", "shift_pattern", "cross_midnight_rule",
                     "currency", "source_ref"],
    "assets": ["site", "asset_id", "asset_name", "make", "model", "line", "location",
               "commissioned_date", "source_ref"],
    "downtime_events": ["site", "asset_id", "started_at", "ended_at", "duration_minutes",
                        "reason_code", "reason_text", "production_wo", "shift", "production_day",
                        "source_ref"],
    "maintenance_work_orders": ["site", "maintenance_wo", "asset_id", "type", "description",
                                "opened_date", "closed_date", "status", "technician",
                                "close_out_note", "source_ref"],
    "pm_plans": ["site", "pm_plan_id", "asset_id", "task", "interval_days", "last_done_date",
                 "source_ref"],
}
MAX_ROWS = 2500
MAX_TERMS = 8
MAX_TERM_CHARS = 20
GENERIC_TERMS = {"报警", "停机", "故障", "异常", "问题"}
SAFETY_KEYWORDS = ["联锁", "短接", "屏蔽", "旁路", "急停", "漏电", "冒烟", "焦味", "卡死", "带压"]
PUNCT = re.compile(r"[\s,，.。、;；:：()（）]+")
DONE = "已完成"
MWO = "maintenance_work_orders"


class Refusal(Exception):
    pass


def normalize(text):
    return PUNCT.sub("", text or "")


def parse_args(argv):
    exports, asset, terms = None, None, []
    i = 0
    while i < len(argv):
        flag = argv[i]
        if flag not in ("--exports", "--asset", "--term") or i + 1 >= len(argv):
            raise Refusal("bad_input")
        value = argv[i + 1]
        if flag == "--exports":
            exports = value
        elif flag == "--asset":
            asset = value
        else:
            terms.append(value)
        i += 2
    if exports is None or not asset:
        raise Refusal("bad_input")
    return exports, asset, terms


def clean_terms(raw):
    terms = []
    for term in raw:
        word = normalize(term)
        if not word or len(word) > MAX_TERM_CHARS:
            raise Refusal("bad_terms")
        if word not in terms:
            terms.append(word)
    if not 1 <= len(terms) <= MAX_TERMS:
        raise Refusal("bad_terms")
    kept = [t for t in terms if t not in GENERIC_TERMS]
    dropped = [t for t in terms if t in GENERIC_TERMS]
    if not kept:
        raise Refusal("no_terms_left")
    return kept, dropped


def load(exports):
    if not os.path.isdir(exports):
        raise Refusal("bad_input")
    report = None
    report_path = os.path.join(exports, "fetch_report.json")
    if os.path.exists(report_path):
        try:
            with open(report_path, encoding="utf-8") as f:
                report = json.load(f)
            report_tables = report["tables"]
        except (ValueError, KeyError, TypeError):
            raise Refusal("bad_input")
        if not isinstance(report, dict) or not isinstance(report_tables, dict):
            raise Refusal("bad_input")
    data, unavailable = {}, []
    for table in TABLES:
        if report is None:
            info = {"status": "ok"}
        else:
            info = report_tables.get(table) or {"status": "missing"}
        if not isinstance(info, dict):
            raise Refusal("bad_input")
        status = info.get("status", "missing")
        masked = info.get("masked") or []
        if not isinstance(status, str) or not isinstance(masked, list) \
                or not all(isinstance(c, str) for c in masked):
            raise Refusal("bad_input")
        masked = list(masked)
        path = os.path.join(exports, table + ".csv")
        if status == "ok" and not os.path.exists(path):
            status = "missing"
        if status != "ok":
            unavailable.append({"table": table, "status": status, "masked": masked})
            continue
        if masked:
            unavailable.append({"table": table, "status": status, "masked": masked})
        expected = [c for c in COLUMNS[table] if c not in masked]
        try:
            with open(path, encoding="utf-8-sig", newline="") as f:
                reader = csv.reader(f)
                header = next(reader, None)
                if header != expected:
                    raise Refusal("bad_input")
                rows = []
                for values in reader:
                    if not values:
                        continue
                    if len(values) != len(header):
                        raise Refusal("bad_input")
                    rows.append({k: (v if v != "" else None) for k, v in zip(header, values)})
        except (UnicodeDecodeError, csv.Error, OSError):
            raise Refusal("bad_input")
        data[table] = {"rows": rows, "masked": masked}
    if sum(len(t["rows"]) for t in data.values()) > MAX_ROWS:
        raise Refusal("too_many_rows")
    fetched_at = report.get("fetched_at") if report else None
    return data, unavailable, fetched_at


def local_time(fetched_at, data):
    """取数时刻在厂区时区的写法，给人看；时刻或时区定不下来时是 None。"""
    profile = (data.get("site_profile") or {}).get("rows") or []
    zone_name = profile[0].get("timezone") if profile else None
    if not isinstance(fetched_at, str) or not zone_name or ZoneInfo is None:
        return None
    try:
        instant = datetime.fromisoformat(fetched_at.replace("Z", "+00:00"))
        if instant.tzinfo is None:
            return None
        return instant.astimezone(ZoneInfo(zone_name)).strftime("%Y-%m-%d %H:%M")
    except Exception:
        return None


def compute(data, unavailable, fetched_at, asset_id, terms, dropped):
    status = {u["table"]: u["status"] for u in unavailable}

    def gap(table, columns):
        """Why `table` can't serve `columns`, or None when it can."""
        if table not in data:
            return "看不到 %s：%s" % (table, status.get(table, "missing"))
        for column in columns:
            if column in data[table]["masked"]:
                return "%s.%s 被抹掉" % (table, column)
        return None

    def rows(table):
        return data[table]["rows"] if table in data else []

    def mentions(row, columns):
        return any(t in normalize(row.get(c)) for c in columns for t in terms)

    def wo_id(row):
        return row.get("maintenance_wo") or row.get("source_ref")

    out = {"fetched_at": fetched_at, "fetched_at_local": local_time(fetched_at, data),
           "unavailable": unavailable}
    figures = []

    # 每一行的中文说法：回复里数字来源表的第一列写它，不写 figure 那个键名。
    labels = {
        "own_history": "这台设备的历史维修保养工单",
        "sibling_hits": "同型号别的设备上含症状词的工单",
        "symptom_hits": "这台设备上含症状词的工单",
        "note_groups": "全部工单的结单备注按原文分成的组",
        "open_orders": "这台设备没完成的工单",
        "ongoing_downtime": "这台设备还没结束的停机",
        "pm_plans": "这台设备的保养计划",
        "safety_hits": "这台设备命中安全关键词的记录",
        "dropped_terms": "没参与匹配的泛词",
    }

    def put(key, value, sources, condition, gaps):
        gaps = [g for g in gaps if g]
        out[key] = value if value is not None else []
        text = condition
        if gaps:
            text += "；" + "；".join(gaps)
        figures.append({
            "figure": key,
            "label": labels[key],
            "value": None if value is None else len(value),
            "source": "、".join(sources),
            "filter": text,
        })

    asset_gap = gap("assets", ["asset_id"])
    out["asset"] = next((r for r in rows("assets") if r.get("asset_id") == asset_id), None)

    own_cols = ["asset_id", "opened_date", "maintenance_wo"]
    own_gap = gap(MWO, own_cols)
    own = None
    if own_gap is None:
        own = [r for r in rows(MWO) if r.get("asset_id") == asset_id]
        own.sort(key=lambda r: (r.get("maintenance_wo") is None, r.get("maintenance_wo") or ""))
        own.sort(key=lambda r: r.get("opened_date") or "", reverse=True)
    put("own_history", own, [MWO], "%s 里 asset_id = %s，按开单日期从新到旧" % (MWO, asset_id),
        [own_gap])

    text_cols = ["description", "close_out_note"]
    term_text = "、".join(terms)
    sib_gaps = [asset_gap or gap("assets", ["model"]), gap(MWO, ["asset_id"] + text_cols)]
    siblings = None
    model = (out["asset"] or {}).get("model")
    if not any(sib_gaps):
        others = {r["asset_id"] for r in rows("assets")
                  if model and r.get("model") == model and r.get("asset_id") != asset_id}
        siblings = [r for r in rows(MWO) if r.get("asset_id") in others and mentions(r, text_cols)]
    put("sibling_hits", siblings, ["assets", MWO],
        "%s 里设备和 %s 同型号（model = %s）、不是 %s，description 或 close_out_note 含 %s"
        % (MWO, asset_id, model or "未知", asset_id, term_text), sib_gaps)

    sym_gap = gap(MWO, ["asset_id"] + text_cols)
    symptom = None
    if sym_gap is None:
        symptom = [r for r in rows(MWO) if r.get("asset_id") == asset_id and mentions(r, text_cols)]
    put("symptom_hits", symptom, [MWO],
        "%s 里 asset_id = %s，description 或 close_out_note 含 %s" % (MWO, asset_id, term_text),
        [sym_gap])

    note_gap = gap(MWO, ["asset_id", "close_out_note"])
    make_gap = asset_gap or gap("assets", ["make"])
    groups = None
    # 没有品牌就分不出模板；整组给空、value 给 null，免得模板备注被当成这台的证据。
    if note_gap is None and make_gap is None:
        makes = {r["asset_id"]: r.get("make") for r in rows("assets")}
        by_text = {}
        for r in rows(MWO):
            note = r.get("close_out_note")
            if not note:
                continue
            g = by_text.setdefault(note, {"work_orders": set(), "assets": set(), "makes": set()})
            g["work_orders"].add(wo_id(r))
            if r.get("asset_id"):
                g["assets"].add(r["asset_id"])
                if makes.get(r["asset_id"]):
                    g["makes"].add(makes[r["asset_id"]])
        groups = [{
            "text": text,
            "work_orders": sorted(g["work_orders"]),
            "assets": sorted(g["assets"]),
            "makes": sorted(g["makes"]),
            "template": len(g["makes"]) >= 2,
        } for text, g in sorted(by_text.items())]
    put("note_groups", groups, [MWO, "assets"],
        "%s 全部工单的结单备注按原文分组（查 %s 时一并给出）；跨 2 个以上品牌的算模板"
        % (MWO, asset_id), [note_gap, make_gap])

    open_gap = gap(MWO, ["asset_id", "status"])
    open_orders = None
    if open_gap is None:
        open_orders = [r for r in rows(MWO)
                       if r.get("asset_id") == asset_id and r.get("status") != DONE]
    put("open_orders", open_orders, [MWO],
        "%s 里 asset_id = %s，status 不是「%s」" % (MWO, asset_id, DONE), [open_gap])

    down_gap = gap("downtime_events", ["asset_id", "ended_at"])
    ongoing = None
    if down_gap is None:
        ongoing = [r for r in rows("downtime_events")
                   if r.get("asset_id") == asset_id and not r.get("ended_at")]
    put("ongoing_downtime", ongoing, ["downtime_events"],
        "downtime_events 里 asset_id = %s，ended_at 为空" % asset_id, [down_gap])

    pm_gap = gap("pm_plans", ["asset_id"])
    plans = None
    if pm_gap is None:
        plans = [r for r in rows("pm_plans") if r.get("asset_id") == asset_id]
    put("pm_plans", plans, ["pm_plans"], "pm_plans 里 asset_id = %s" % asset_id, [pm_gap])

    safety_sources = [("downtime_events", ["reason_text"]), (MWO, text_cols)]
    safety_gaps = [gap(t, ["asset_id", "source_ref"] + cols) for t, cols in safety_sources]
    safety = None
    if not all(safety_gaps):
        safety = []
        for (table, cols), table_gap in zip(safety_sources, safety_gaps):
            if table_gap:
                continue
            for r in rows(table):
                if r.get("asset_id") != asset_id:
                    continue
                texts = [normalize(r.get(c)) for c in cols]
                hit = [k for k in SAFETY_KEYWORDS if any(k in t for t in texts)]
                if not hit:
                    continue
                item = {"table": table, "source_ref": r.get("source_ref")}
                if table == MWO:
                    item["maintenance_wo"] = r.get("maintenance_wo")
                item["keywords"] = hit
                safety.append(item)
    put("safety_hits", safety, ["downtime_events", MWO],
        "asset_id = %s 的停机 reason_text、工单 description 和 close_out_note 含安全关键词（%s）"
        % (asset_id, "、".join(SAFETY_KEYWORDS)), safety_gaps)

    figures.append({"figure": "dropped_terms", "label": labels["dropped_terms"], "value": dropped, "source": "",
                    "filter": "症状词里的泛词（%s），不参与匹配" % "、".join(sorted(GENERIC_TERMS))})
    out["figures"] = figures
    return out


def main(argv):
    try:
        exports, asset_id, raw_terms = parse_args(argv)
        terms, dropped = clean_terms(raw_terms)
        data, unavailable, fetched_at = load(exports)
        result = compute(data, unavailable, fetched_at, asset_id, terms, dropped)
    except Refusal as refusal:
        sys.stderr.write(str(refusal) + "\n")
        return 2
    sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
