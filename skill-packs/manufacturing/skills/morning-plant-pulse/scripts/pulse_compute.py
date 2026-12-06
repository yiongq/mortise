#!/usr/bin/env python3
# 改编自 anthropics/claude-plugins-official · plugins/claude-for-manufacturing/skills/morning-plant-pulse/scripts/pulse_compute.py · 提交 0222014 · Apache-2.0 · 本仓库改过
"""Morning plant pulse: every figure the Operations pages print, computed in one place.

    python3 -I pulse_compute.py --exports exports/ --out pulse-output/ \
        [--day YYYY-MM-DD] [--profile FILE] [--rates FILE] [--diagnoses DIR] \
        [--manifest manifest.json] [--run-time ISO-8601] [--tz Area/City]

Standard library only, so it runs wherever Python 3.9+ does. It reads the
export folder (one CSV per table, as mortise_fetch.py writes them, or XLSX with
one table per sheet), recognises each table by its file name (the file name
without .csv is the table name), and writes three files to --out:

    figures.csv        the figures tab: one row per printed number, with its
                       filter, period and source. A number the pages print
                       and this file does not hold is a defect.
    pulse_model.json   everything the pages are built from, already computed.
                       The page code selects and formats; it does no arithmetic.
                       Every finding carries source_refs: the source_ref values
                       of the data rows behind it.
    day_records.json   one pulse day record per production day the exports
                       cover, per the upstream plugin's shared/contracts/pulse-day-record.md.

The export folder may also hold fetch_report.json (written by mortise_fetch.py).
It says which tables could not be read for this caller and which columns were
masked; those are listed in context.unavailable and every number that rests on
them is null in the JSON and "not computable" in figures.csv, never 0. Without
the file every table is taken to be readable and nothing masked.

It then checks itself (subtotals reconcile, no absent value stored as 0). If a
check fails it exits 2, lists the failures and leaves no output files. A wrong
command line exits 64. Nothing is written to any system of record. Rules it
applies, by file:

    reference/mismatch-classes.md     classes 1-8 (this skill's folder)
    reference/absent-is-not-zero.md   absent is never 0 (this skill's folder)
    upstream data-consolidate/reference/join-keys.md and
    daily-production-report/reference/oee.md (Claude for Manufacturing,
    not copied here): the normalization ladder, integrity flags, OEE traps
"""
import argparse
import csv
import io
import json
import os
import re
import sys
import zipfile
from collections import Counter, OrderedDict, defaultdict
from datetime import date, datetime, timedelta, timezone
from xml.etree import ElementTree

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover - Python < 3.9
    ZoneInfo = None

ENGINE_VERSION = "1"
DEFAULT_TZ = "Asia/Shanghai"
LOOKBACK_DAYS = 180
EXIT_SELF_CHECK = 2
EXIT_USAGE = 64
OUTPUT_FILES = ("figures.csv", "pulse_model.json", "day_records.json")
TERSE_NOTES = {"fixed", "fixed.", "done", "done.", "ok", "ok.", "repaired", "repaired.", "n/a", ""}
SEIZURE_WORDS = ("seiz", "seized", "seizure", "locked up", "crash", "卡死", "抱死")
# Values as the plants write them. English first (upstream), then the Chinese spellings.
DONE_STATUSES = {"closed", "complete", "completed", "已关闭", "已完工", "已完成"}
CLOSED_STATUSES = DONE_STATUSES | {"cancelled", "canceled", "已取消"}
CORRECTIVE_TYPES = {"corrective", "breakdown", "故障维修"}
UNCODED_REASONS = {"", "other", "qt", "其他"}   # QT is the plant's code for "Other"


# --------------------------------------------------------------------------
# Reading files
# --------------------------------------------------------------------------

def fold(name):
    """Header comparison form: case-folded, punctuation collapsed to _."""
    return re.sub(r"[^a-z0-9]+", "_", str(name).strip().lower()).strip("_")


def read_csv(path):
    try:
        with open(path, newline="", encoding="utf-8-sig") as f:
            text = f.read()
    except UnicodeDecodeError:  # a spreadsheet's "CSV" is often Windows-1252, not UTF-8
        with open(path, newline="", encoding="cp1252", errors="replace") as f:
            text = f.read()
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    rows = list(csv.reader(io.StringIO(text)))
    return rows


def read_xlsx(path):
    """Every sheet of an XLSX, as {sheet_name: rows}, with the standard library."""
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
          "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}
    out = OrderedDict()
    with zipfile.ZipFile(path) as z:
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ElementTree.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("m:si", ns):
                shared.append("".join(t.text or "" for t in si.iter("{%s}t" % ns["m"])))
        wb = ElementTree.fromstring(z.read("xl/workbook.xml"))
        rels = ElementTree.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        target = {r.get("Id"): r.get("Target") for r in rels}
        for sh in wb.find("m:sheets", ns):
            rid = sh.get("{%s}id" % ns["r"])
            t = target[rid].lstrip("/")
            t = t if t.startswith("xl/") else "xl/" + t
            root = ElementTree.fromstring(z.read(t))
            rows = []
            for row in root.iter("{%s}row" % ns["m"]):
                cells = {}
                for c in row.findall("m:c", ns):
                    ref = re.match(r"([A-Z]+)", c.get("r", "A")).group(1)
                    col = 0
                    for ch in ref:
                        col = col * 26 + ord(ch) - 64
                    v = c.find("m:v", ns)
                    if c.get("t") == "s" and v is not None:
                        val = shared[int(v.text)]
                    elif c.get("t") == "inlineStr":
                        val = "".join(x.text or "" for x in c.iter("{%s}t" % ns["m"]))
                    else:
                        val = v.text if v is not None else ""
                    cells[col - 1] = val
                if cells:
                    rows.append([cells.get(i, "") for i in range(max(cells) + 1)])
            out[sh.get("name")] = rows
    return out


def read_flat_yaml(path):
    """One contract record per file: flat `key: value` lines, as breakdown-diagnosis emits."""
    rec = OrderedDict()
    for line in open(path, encoding="utf-8"):
        if not line.strip() or line.lstrip().startswith("#") or line.startswith((" ", "\t", "-")):
            continue
        k, _, v = line.partition(":")
        v = v.strip()
        if v.startswith(("'", '"')) and v.endswith(v[0]) and len(v) >= 2:
            v = v[1:-1]
        elif v in ("null", "~", ""):
            v = None
        elif v in ("true", "false"):
            v = v == "true"
        elif v.startswith("[") and v.endswith("]"):
            v = [x.strip().strip("'\"") for x in v[1:-1].split(",") if x.strip()]
        rec[k.strip()] = v
    return rec


# --------------------------------------------------------------------------
# Recognising each export by its header signature
# --------------------------------------------------------------------------

# Canonical column name -> accepted folded spellings. A plant whose headers
# differ passes a manifest; this list only spares the common cases.
ALIASES = {
    "part_number": ["part_number", "part", "part_no", "item", "item_number", "item_id", "pn"],
    "work_order": ["work_order", "production_work_order", "production_wo", "wo", "wo_number", "job", "job_number"],
    "qty_good": ["qty_good", "good", "good_qty", "quantity_good", "qty_complete_good"],
    "qty_scrap": ["qty_scrap", "scrap", "scrap_qty", "quantity_scrap"],
    "qty_rework": ["qty_rework", "rework", "rework_qty"],
    "qty_ordered": ["qty_ordered", "order_qty", "quantity_ordered", "qty"],
    "uom": ["uom", "unit", "unit_of_measure", "units"],
    "shift": ["shift", "shift_start"],
    "production_day": ["production_day", "prod_day", "production_date"],
    "lot_number": ["lot_number", "lot", "batch", "lot_no", "heat"],
    "asset_id": ["asset_id", "asset", "machine", "machine_id", "equipment_id"],
    "cell": ["cell", "line"],
    "due_date": ["due_date", "due"],
    "status": ["status"],
    "site": ["site", "location_site", "subsidiary_site"],
    "planned_qty": ["planned_qty", "plan_qty", "qty_planned", "planned_quantity"],
    "plan_date": ["plan_date", "date", "scheduled_date"],
    "planned_hours": ["planned_hours", "scheduled_hours"],
    "work_center": ["work_center", "workcenter", "resource"],
    "started_at": ["started_at", "start", "start_time", "down_start"],
    "ended_at": ["ended_at", "end", "end_time", "down_end"],
    "duration_minutes": ["duration_minutes", "minutes", "duration_min", "duration"],
    "reason_code": ["reason_code", "reason", "code"],
    "reason_text": ["reason_text", "reason_description", "comment", "description"],
    "maintenance_wo": ["maintenance_wo", "maintenance_work_order", "mwo", "ticket"],
    "opened_date": ["opened_date", "opened", "open_date", "created"],
    "closed_date": ["closed_date", "closed", "close_date"],
    "type": ["type", "wo_type", "maintenance_type"],
    "close_out_note": ["close_out_note", "closeout_note", "notes", "note", "resolution"],
    "ncr_id": ["ncr_id", "ncr", "ncr_number"],
    "found_at": ["found_at", "found", "date_found", "created_at"],
    "customer": ["customer", "customer_name"],
    "description": ["description", "desc"],
    "std_cost": ["std_cost", "standard_cost", "unit_cost"],
    "measured": ["measured", "measurement", "value"],
    "nominal": ["nominal", "spec", "target"],
    "characteristic": ["characteristic", "feature"],
    "sales_order": ["sales_order", "so", "so_number"],
    "promised_date": ["promised_date", "promise_date", "ship_date"],
    "customer_id": ["customer_id"],
    "op_seq": ["op_seq", "operation", "oper_no", "op"],
    "run_min_per_unit": ["run_min_per_unit"],
    "run_hours_per_unit": ["run_hours_per_unit", "run_hrs_per_unit"],
    "setup_hours": ["setup_hours", "setup_hrs"],
    "recorded_at": ["recorded_at", "timestamp", "ts"],
    "asset_name": ["asset_name", "name"],
    "location": ["location"],
    "found_by": ["found_by"],
    "source_file": ["source_file", "file"],
    "generated_at": ["generated_at", "generated", "exported_at"],
    "covers_from": ["covers_from"],
    "covers_to": ["covers_to"],
    "source_ref": ["source_ref"],
    "currency": ["currency"],
}

# A table is told by its file name: the name without .csv is the table name
# mortise_fetch.py wrote it under. The header is never used to guess what a file is.
# table name -> role. The first eight are the tables the morning pulse reads from Mortise;
# the rest keep the upstream roles for a folder that carries them under those names.
FILE_ROLES = OrderedDict([
    ("site_profile", "site_profile"), ("assets", "assets"), ("parts", "items"),
    ("production_work_orders", "work_orders"), ("plan", "plan"), ("production_output", "output"),
    ("downtime_events", "downtime"), ("maintenance_work_orders", "maintenance"),
    ("ncrs", "ncrs"), ("inspection", "inspection"), ("routings", "routings"), ("historian", "historian"),
    ("sales_orders", "sales_orders"), ("customers", "customers"), ("drop_manifest", "drop_manifest"),
])
# Tables the pulse expects to find. A table not in the folder is reported, never read as empty.
EXPECTED_TABLES = ("site_profile", "assets", "parts", "production_work_orders", "plan",
                   "production_output", "downtime_events", "maintenance_work_orders")
# Files named like a table but not read by the pulse.
UNUSED_TABLES = {"pm_plans": "recognised (preventive maintenance plans); the pulse does not read it"}

# role -> columns the engine cannot work without. A table lacking one (not exported, or masked)
# is not used and is listed in context.unavailable.
REQUIRED_COLUMNS = {
    "drop_manifest": ["source_file", "generated_at"], "ncrs": ["ncr_id"], "downtime": ["asset_id", "started_at"],
    "maintenance": ["maintenance_wo", "asset_id"], "historian": ["asset_id", "recorded_at"],
    "output": ["work_order", "qty_good"], "inspection": ["measured", "nominal"],
    "routings": ["part_number", "op_seq"], "plan": ["part_number", "planned_qty"],
    "work_orders": ["work_order", "part_number", "qty_ordered", "status"],
    "sales_orders": ["sales_order", "part_number"], "customers": ["customer_id", "customer"],
    "items": ["part_number"], "assets": ["asset_id"], "site_profile": [],
}

# What goes unknown when a table, or one column of it, cannot be read. Written into
# context.unavailable so the page can say what it could not compute.
NOT_COMPUTABLE_TABLE = {
    "site_profile": ["厂名", "时区和生产日起点（改用假定值）", "币种"],
    "assets": ["机台所在的车间和位置"],
    "parts": ["料号和单位的基准（料号主数据）", "对照料号主数据的单位冲突", "报废折成的金额"],
    "production_work_orders": ["拖期的工单", "工单系统里没有的产量行"],
    "plan": ["产量对计划", "日记录里的计划数"],
    "production_output": ["产量对计划", "报废数量和折成的金额", "产量行上的数据问题"],
    "downtime_events": ["停机排名", "没写原因的占比", "还停着的机台"],
    "maintenance_work_orders": ["各机台的维修历史", "维修记录的条数"],
}
NOT_COMPUTABLE_COLUMN = {
    ("parts", "std_cost"): ["报废折成的金额（当天、各料号、各时段和日记录里的）"],
    ("parts", "uom"): ["单位冲突只能对照多数产量行用的单位来判，这个单位没人确认过"],
    ("production_output", "qty_scrap"): ["报废数量、报废折成的金额和良率"],
    ("production_output", "uom"): ["产量记录这一侧的单位冲突"],
    ("downtime_events", "reason_code"): ["按原因的停机排名", "没写原因的占比"],
    ("plan", "uom"): ["生产计划这一侧的单位冲突"],
}
# 写给人看的句子里，表和来源的叫法。
ROLE_ZH = {"plan": "生产计划", "output": "产量记录", "downtime": "停机记录"}
UNIT_SOURCE_ZH = {"MES output": "产量记录", "plan": "生产计划", "ERP work orders": "生产工单"}


def resolve_columns(header, overrides=None):
    folded = {fold(h): h for h in header}
    cols = {}
    for canon, spellings in ALIASES.items():
        for s in spellings:
            if s in folded:
                cols[canon] = folded[s]
                break
    for canon, actual in (overrides or {}).items():
        if actual in header:
            cols[canon] = actual
    return cols


class Table:
    def __init__(self, name, role, header, rows, cols):
        self.name, self.role, self.header, self.cols = name, role, header, cols
        self.rows = []
        for r in rows:
            if not any(str(v).strip() for v in r):
                continue
            rec = {h: (r[i] if i < len(r) else "") for i, h in enumerate(header)}
            self.rows.append(rec)

    def get(self, row, canon, default=""):
        c = self.cols.get(canon)
        return row.get(c, default) if c else default

    def has(self, canon):
        return canon in self.cols


def die_usage(message):
    print("pulse_compute.py: error: %s" % message, file=sys.stderr)
    sys.exit(EXIT_USAGE)


def ref_of(tb, row):
    """The source_ref of a data row (the row's own pointer back to the source system), or None."""
    if tb is None or not tb.has("source_ref"):
        return None
    return tb.get(row, "source_ref").strip() or None


def refs_of(tb, rows):
    return [r for r in (ref_of(tb, row) for row in rows) if r]


def load_fetch_report(folder):
    """fetch_report.json from mortise_fetch.py, or None when there is none: then every
    table is taken to be readable and no column masked."""
    path = os.path.join(folder, "fetch_report.json")
    if not os.path.isfile(path):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            report = json.load(f)
    except (OSError, ValueError) as e:
        die_usage("fetch_report.json could not be read: %s" % e)
    if not isinstance(report, dict) or not isinstance(report.get("tables"), dict):
        die_usage("fetch_report.json has no \"tables\" object")
    return report


def unavailable_entry(table, column, status, reason=None, trace_id=None):
    if column is None:
        todo = NOT_COMPUTABLE_TABLE.get(table, [])
    else:
        todo = NOT_COMPUTABLE_COLUMN.get((table, column), ["用到 %s.%s 的数" % (table, column)])
    return OrderedDict([("table", table), ("column", column), ("status", status), ("reason", reason),
                        ("trace_id", trace_id), ("not_computable", list(todo))])


def load_exports(folder, manifest, report):
    """The tables of the export folder by role, the files left unread, and what is unavailable.

    A table is told by its file name. fetch_report.json, when there is one, says which tables
    could not be read and which columns were masked; those are not used and are listed."""
    tables, skipped, unavailable = {}, [], OrderedDict()
    role_override = (manifest or {}).get("roles", {})
    col_override = (manifest or {}).get("columns", {})
    reported = (report or {}).get("tables", {})
    masked = {}
    for tname in sorted(reported):
        entry = reported[tname] if isinstance(reported[tname], dict) else {}
        if entry.get("status") != "ok":
            unavailable[(tname, None)] = unavailable_entry(tname, None, str(entry.get("status") or "unknown"),
                                                           entry.get("reason"), entry.get("trace_id"))
        else:
            masked[tname] = set(entry.get("masked") or [])
            for col in sorted(masked[tname]):
                unavailable[(tname, col)] = unavailable_entry(tname, col, "masked")
    seen = set()
    for fn in sorted(os.listdir(folder)):
        path = os.path.join(folder, fn)
        if not os.path.isfile(path) or fn.startswith(".") or fn == "fetch_report.json":
            continue
        low = fn.lower()
        if low.endswith(".csv"):
            sheets = [(fn[:-4], fn, read_csv(path))]
        elif low.endswith(".xlsx"):
            try:
                sheets = [(k, "%s[%s]" % (fn, k), v) for k, v in read_xlsx(path).items()]
            except Exception as e:  # noqa: BLE001 - report, never crash on one file
                skipped.append({"file": fn, "why": "could not read XLSX: %s" % e})
                continue
        else:
            skipped.append({"file": fn, "why": "not CSV or XLSX"})
            continue
        for tname, name, rows in sheets:
            seen.add(tname)
            if (tname, None) in unavailable:
                skipped.append({"file": name, "why": "fetch_report.json says %s is %s; not read" % (
                    tname, unavailable[(tname, None)]["status"])})
                continue
            role = role_override.get(name) or role_override.get(fn) or FILE_ROLES.get(tname)
            if role is None:
                skipped.append({"file": name, "why": UNUSED_TABLES.get(tname, "not a table the pulse reads")})
                continue
            if not rows:
                skipped.append({"file": name, "why": "empty"})
                continue
            header = [h.strip() for h in rows[0]]
            cols = resolve_columns(header, col_override.get(role))
            for canon in [c for c, actual in cols.items() if actual in masked.get(tname, ())]:
                del cols[canon]   # masked for this caller: as if the column were not there
            lacking = [c for c in REQUIRED_COLUMNS.get(role, []) if c not in cols]
            if lacking:
                skipped.append({"file": name, "why": "required column missing or masked: " + ", ".join(lacking)})
                for c in lacking:   # the table cannot be used, so everything that rests on it is unknown
                    if not any(fold(k[1] or "") in ALIASES[c] for k in unavailable if k[0] == tname):
                        entry = unavailable_entry(tname, None, "missing_column")
                        entry["column"] = ALIASES[c][0]
                        unavailable[(tname, ALIASES[c][0])] = entry
                continue
            if role in tables:
                skipped.append({"file": name, "why": "second %s file; %s used" % (role, tables[role].name)})
                continue
            tables[role] = Table(name, role, header, rows[1:], cols)
    for tname in EXPECTED_TABLES:
        if tname not in seen and (tname, None) not in unavailable:
            unavailable[(tname, None)] = unavailable_entry(tname, None, "missing", "no file for this table")
    return tables, skipped, [unavailable[k] for k in sorted(unavailable, key=lambda k: (k[0], k[1] or ""))]


# --------------------------------------------------------------------------
# The plant profile (## Plant context)
# --------------------------------------------------------------------------

def parse_rates(path):
    """The downtime rate from the plant's rates file (## Plant rates, at
    plant_setup.py's rates_path). {downtime_rate, downtime_rate_kind} or {}."""
    if not path or not os.path.exists(path):
        return {}
    text = open(path, encoding="utf-8").read()
    if not re.search(r"^##\s*Plant rates\s*$", text, re.M):
        return {}
    dc = re.search(r"[Dd]owntime cost per hour[:*| \t]*(?:[A-Za-z]+[ \t]+)?[$~]?[ \t]*(\d[\d,]*(?:\.\d+)?)", text)
    if not dc or "not set" in dc.group(0):
        return {}
    return {"downtime_rate": float(dc.group(1).replace(",", "")),
            "downtime_rate_kind": "profile_placeholder" if "placeholder" in dc.group(0).lower() else "profile_confirmed"}


def parse_profile(path):
    if not path or not os.path.exists(path):
        return None
    text = open(path, encoding="utf-8").read()
    m = re.search(r"^##\s*Plant context\s*$(.*?)(?=^##\s(?!#)|\Z)", text, re.M | re.S)
    if not m:
        return None
    body = m.group(1)
    p = {"source": path}

    def field(label):
        mm = re.search(r"\*\*%s:\*\*\s*(.+)" % re.escape(label), body)
        return mm.group(1).strip() if mm else None

    p["company"] = field("Company")
    sites = field("Sites")
    if sites:
        names = [x for x in re.split(r"\s+-\s+|,", sites) if x.strip()] or [sites]
        p["site"] = re.sub(r"\s*\(default\)", "", next((x for x in names if "(default)" in x), names[0])).strip()
    tz = field("Time zone") or field("Timezone")
    if tz:
        p["tz"] = tz.split()[0]
    ds = field("Production day")
    if ds and re.match(r"^\d{4}-\d{2}-\d{2}$", ds):
        p["production_day"] = ds
        ds = None
    if ds:
        mm = re.search(r"starts\s+(\d{1,2}:\d{2})", ds)
        if mm:
            p["day_start"] = mm.group(1)
        p["day_boundary_text"] = ds
    mm = re.match(r"\d{1,2}:\d{2}", field("Production day starts") or "")
    if mm:
        p.setdefault("day_start", mm.group(0))
    ppt = field("Planned production time")
    if ppt:
        mm = re.search(r"([\d.]+)\s*hours?\s*per\s*shift", ppt)
        if mm:
            p["planned_hours_per_shift"] = float(mm.group(1))
        p["planned_production_time_text"] = ppt
    shifts = field("Shifts")
    if shifts:
        p["shifts"] = re.findall(r"(\d{1,2}:\d{2})\s*-\s*\d{1,2}:\d{2}", shifts)
    elif field("Shift pattern"):
        p["shifts"] = re.findall(r"\d{1,2}:\d{2}", field("Shift pattern"))
    rates = field("Rates") or ""
    dc = re.search(r"[Dd]owntime cost per hour[:*| \t]*(?:[A-Za-z]+[ \t]+)?[$~]?[ \t]*(\d[\d,]*(?:\.\d+)?)", body)
    if dc and "not set" not in dc.group(0):
        p["downtime_rate"] = float(dc.group(1).replace(",", ""))
        p["downtime_rate_kind"] = "profile_placeholder" if "placeholder" in dc.group(0).lower() else "profile_confirmed"
    p["rates_text"] = rates
    # Approved normalizations: lines like - `4471B` -> `PN-4471-B`
    ap = re.search(r"^###\s*Approved normalizations\s*$(.*?)(?=^###|\Z)", body, re.M | re.S)
    p["approved"] = {}
    if ap:
        for a, b in re.findall(r"`([^`]+)`\s*(?:->|→|=>)\s*`([^`]+)`", ap.group(1)):
            p["approved"][a] = b
        for line in ap.group(1).splitlines():
            ticks = re.findall(r"`([^`]*)`", line)
            if line.strip().startswith("|") and len(ticks) >= 2:
                p["approved"][ticks[0]] = ticks[1]
    # Reason codes table
    rc = re.search(r"^###\s*Reason codes\s*$(.*?)(?=^###|\Z)", body, re.M | re.S)
    p["reason_codes"] = {}
    if rc:
        for code, meaning in re.findall(r"^\|\s*([^|\s][^|]*?)\s*\|\s*([^|]+?)\s*\|\s*$", rc.group(1), re.M):
            if code.lower() not in ("code", "---", "-") and not set(code) <= set("-: "):
                p["reason_codes"][code] = meaning
    # Machine classes: work centers -> cell
    p["cells"] = {}
    mc = re.search(r"Machine classes:(.*?)(?=^###|\Z)", body, re.M | re.S)
    if mc:
        for line in mc.group(1).splitlines():
            parts = [x.strip() for x in line.strip().strip("|").split("|")]
            if len(parts) >= 3 and parts[0] and not set(parts[0]) <= set("-: ") and parts[0] != "Machine class":
                for wc in parts[1].split(","):
                    p["cells"][wc.strip()] = parts[2].split(",")[0].strip()
    return p


def profile_from_table(tb):
    """The plant context from the site_profile table: one row with site, timezone,
    day_start, shift_pattern, cross_midnight_rule and currency."""
    if tb is None or not tb.rows:
        return None
    row = tb.rows[0]

    def field(name):
        return (row.get(name) or "").strip() or None

    p = {"source": "site_profile", "site": field("site"), "tz": field("timezone"), "currency": field("currency"),
         "approved": {}, "reason_codes": {}, "cells": {}}
    ds, rule = field("day_start"), field("cross_midnight_rule")
    if ds and re.match(r"^\d{1,2}:\d{2}$", ds):
        p["day_start"] = ds
        p["day_boundary_text"] = "生产日从 %s 起%s" % (ds, "；" + rule if rule else "")
    pattern = field("shift_pattern")
    if pattern:
        p["shift_pattern"] = pattern
        # "白班 08:00-20:00；夜班 20:00-次日08:00": a shift name is the word in front of its start time
        p["shift_names"] = re.findall(r"(?:^|[;；,，\s])([^\s;；,，:：0-9-]+)\s*\d{1,2}:\d{2}", pattern)
    return p


# --------------------------------------------------------------------------
# Figures
# --------------------------------------------------------------------------

class Figures:
    def __init__(self):
        self.rows = []
        self.ids = set()

    def add(self, fid, label, value, source, filt, period="window", unit=""):
        if fid in self.ids:
            raise ValueError("duplicate figure id " + fid)
        self.ids.add(fid)
        self.rows.append({"id": fid, "figure": label, "value": value, "unit": unit,
                          "period": period, "source": source, "filter": filt})
        return value

    def render(self):
        """figures.csv as text. A value that is None is written as 'not computable', never as 0."""
        buf = io.StringIO()
        w = csv.DictWriter(buf, fieldnames=["id", "figure", "value", "unit", "period", "source", "filter"],
                           lineterminator="\n")
        w.writeheader()
        for r in self.rows:
            v = r["value"]
            if v is None:
                v = "not computable"
            elif isinstance(v, float):
                v = ("%.4f" % v).rstrip("0").rstrip(".")
            w.writerow(dict(r, value=v))
        return buf.getvalue()


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------

def num(s):
    s = str(s).strip().replace(",", "")
    if s == "":
        return None
    try:
        return float(s)
    except ValueError:
        return None


def intish(x):
    return int(x) if x is not None and float(x).is_integer() else x


def excel_serial(s):
    """A date cell read from XLSX arrives as its serial number (days since 1899-12-30)."""
    if re.match(r"^\d{5}(\.\d+)?$", s):
        return datetime(1899, 12, 30) + timedelta(seconds=round(float(s) * 86400))
    return None


def parse_ts(s, tz):
    s = str(s).strip()
    if not s:
        return None
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        d = excel_serial(s)
        if d is None:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=tz)
    return d.astimezone(tz)


def parse_day(s):
    s = str(s).strip()
    try:
        return date.fromisoformat(s[:10])
    except ValueError:
        d = excel_serial(s)
        return d.date() if d else None


def hm(s):
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def local_str(d):
    return d.strftime("%Y-%m-%d %H:%M") + " (plant local)" if d else None


def comp_rank(items, key):
    """Competition ranking: 1, 2, 2, 4. items sorted by key descending."""
    ranks, prev, r = [], object(), 0
    for i, it in enumerate(items):
        k = key(it)
        if k != prev:
            r = i + 1
            prev = k
        ranks.append(r)
    return ranks


def week_of(d):
    start = d - timedelta(days=d.weekday())
    return start, start + timedelta(days=6)


# --------------------------------------------------------------------------
# The normalization ladder, toward the item master
# --------------------------------------------------------------------------

REV_RE = re.compile(r"\s*(?:rev\.?|revision|r)\s*[-.]?\s*([A-Za-z0-9]+)\s*$", re.I)


def punct(s):
    return re.sub(r"[^A-Z0-9]", "", s.upper())


class Ladder:
    """Rungs 1-5 of join-keys.md. Returns (canonical, class, rule, revision)."""

    def __init__(self, master, approved):
        self.master = list(master)
        self.set = set(self.master)
        self.approved = approved or {}
        self.cache = {}

    def match(self, raw):
        if raw in self.cache:
            return self.cache[raw]
        res = self._match(raw)
        self.cache[raw] = res
        return res

    def _match(self, raw):
        if raw in self.set:
            return raw, None, None, None
        if raw in self.approved and self.approved[raw] in self.set:
            return self.approved[raw], "approved", "approved normalization", None
        t = raw.strip()
        if t in self.set:
            return t, 5, "trim whitespace", None
        for m in self.master:
            if t.lower() == m.lower():
                return m, 5, "trim whitespace and fold case" if t != raw else "fold case", None
        key = punct(t)
        hits = [m for m in self.master if punct(m) == key]
        if len(hits) == 1:
            return hits[0], 2, "normalize punctuation", None
        prefixed = [m for m in self.master if re.match(r"^[A-Za-z]+[-_ ]", m)
                    and punct(re.sub(r"^[A-Za-z]+[-_ ]", "", m)) == key]
        if len(prefixed) == 1:
            pre = re.match(r"^([A-Za-z]+)[-_ ]", prefixed[0]).group(1)
            return prefixed[0], 2, "normalize punctuation; prefix %s- restored" % pre, None
        if len(prefixed) > 1:
            return None, 1, "ambiguous: " + ", ".join(prefixed), None
        if t.isdigit():
            pad = [m for m in self.master if m.isdigit() and len(m) > len(t) and m.lstrip("0") == t.lstrip("0")]
            if len(pad) == 1:
                return pad[0], 3, "restore leading zeros to width %d" % len(pad[0]), None
        rv = REV_RE.search(t)
        if rv:
            base = t[:rv.start()].strip()
            sub = self._match(base) if base != t else (None, None, None, None)
            if sub[0]:
                return sub[0], 4, "strip revision suffix (Rev %s kept in its own column)" % rv.group(1), rv.group(1)
        return None, 1, "no rung matches the item master", None


# --------------------------------------------------------------------------
# The engine
# --------------------------------------------------------------------------

class Pulse:
    def __init__(self, args):
        self.args = args
        self.F = Figures()
        self.manifest = json.load(open(args.manifest)) if args.manifest else {}
        self.report = load_fetch_report(args.exports)
        self.T, self.skipped, self.unavailable = load_exports(args.exports, self.manifest, self.report)
        # The plant context is the site_profile table; an explicit --profile file, if given, wins over it.
        self.profile = profile_from_table(self.T.get("site_profile"))
        explicit = parse_profile(args.profile)
        if explicit:
            self.profile = dict(self.profile or {}, **{k: v for k, v in explicit.items() if v not in (None, {}, [])})
        rates = parse_rates(getattr(args, "rates", None))
        if rates:   # the rates file wins over a value left in an older profile
            self.profile = dict(self.profile or {}, **rates)
        p = self.profile or {}
        self.assumptions = []
        tzname = args.tz or p.get("tz")
        if not tzname:
            tzname = DEFAULT_TZ
            self.assumptions.append("Times are plant local, assumed %s; %s." % (
                tzname, "the site profile sets no time zone" if self.profile else "no site profile"))
        self.tzname = tzname
        if ZoneInfo is None:
            die_usage("Python 3.9 or newer (zoneinfo) is needed")
        try:
            self.tz = ZoneInfo(tzname)
        except Exception:  # noqa: BLE001 - unknown name, or no tz database on this machine
            die_usage("time zone %r is not known to this Python" % tzname)
        self.run_time = parse_ts(args.run_time, self.tz) if args.run_time else datetime.now(self.tz)
        if self.run_time is None:
            die_usage("--run-time %r is not an ISO-8601 time" % args.run_time)
        # When the data was fetched: the report's own clock, never the files' modification times,
        # so the same folder gives the same output wherever it sits.
        self.fetched_at = parse_ts((self.report or {}).get("fetched_at") or "", self.tz)
        self.model = OrderedDict()
        self.checks = []

    # -- small accessors -------------------------------------------------
    def t(self, role):
        return self.T.get(role)

    def check(self, ok, what):
        self.checks.append({"check": what, "ok": bool(ok)})

    # -- context -----------------------------------------------------------
    def context(self):
        p = self.profile or {}
        out = self.t("output")
        site = p.get("site")
        if not site:
            for role in ("output", "work_orders", "plan", "items"):
                tb = self.t(role)
                if tb and tb.has("site"):
                    vals = {tb.get(r, "site") for r in tb.rows if tb.get(r, "site")}
                    if len(vals) == 1:
                        site = vals.pop()
                        break
        self.site = site or "Plant"
        # One run reports one site: other sites' rows in a shared export are left out, and the run says so.
        seen = sorted({tb.get(r, "site").strip() for tb in self.T.values() if tb.has("site") for r in tb.rows} - {""})
        if len(seen) > 1 and self.site.lower() in [s.lower() for s in seen]:
            for tb in self.T.values():
                if tb.has("site"):
                    tb.rows = [r for r in tb.rows if tb.get(r, "site").strip().lower() in ("", self.site.lower())]
            self.assumptions.append("The exports carry more than one site (%s); only %s rows are used." % (", ".join(seen), self.site))
        elif len(seen) > 1:
            self.assumptions.append("The exports carry more than one site (%s) and none is %s; their rows are pooled." % (
                ", ".join(seen), self.site))
        elif seen and seen[0].lower() != self.site.lower():
            self.assumptions.append("The exports are marked site %s, not %s, the site this run reports under; check which "
                                    "site the export is for." % (seen[0], self.site))
        # Day start: the profile's, else the earliest shift label in the MES.
        if p.get("day_start"):
            self.day_start = p["day_start"]
            self.day_rule = p.get("day_boundary_text") or "生产日从 %s 起" % self.day_start
        else:
            why = "厂区档案没写生产日起点" if self.profile else "没有厂区档案"
            shifts = sorted({out.get(r, "shift") for r in out.rows if re.match(r"^\d{1,2}:\d{2}$", out.get(r, "shift"))},
                            key=hm) if out and out.has("shift") else []
            self.day_start = shifts[0] if shifts else "00:00"
            self.day_rule = ("生产日从 %s 起（取产量记录里最早的班次；班次算在它开始的那个生产日；假定，%s）"
                             % (self.day_start, why)) if shifts else \
                ("按自然日，厂区当地时间（假定，%s，产量记录里也没有班次时刻）" % why)
            self.assumptions.append("生产日的算法：" + self.day_rule + "。")
        # Money is in the site's currency, never assumed to be USD.
        self.currency = p.get("currency")
        items = self.t("items")
        if not self.currency and items and items.has("currency"):
            cur = {items.get(r, "currency").strip() for r in items.rows} - {""}
            self.currency = cur.pop() if len(cur) == 1 else None
        if not self.currency:
            self.assumptions.append("No currency in the site profile or the item master; amounts carry no currency label.")
        self.shift_names = p.get("shift_names") or []
        self.model["context"] = OrderedDict([
            ("engine_version", ENGINE_VERSION), ("site", self.site),
            ("company", p.get("company")), ("profile", bool(self.profile)),
            ("profile_source", p.get("source")), ("time_zone", self.tzname),
            ("time_zone_assumed", not (self.args.tz or p.get("tz"))),
            ("day_start", self.day_start), ("day_boundary", self.day_rule),
            ("shifts", p.get("shift_pattern")), ("currency", self.currency),
            ("run_time", self.run_time.isoformat()), ("run_time_local", local_str(self.run_time)),
            ("fetch_report", self.report is not None),
            ("fetched_at", self.fetched_at.isoformat() if self.fetched_at else None),
            ("assumptions", self.assumptions),
            ("files_used", {r: tb.name for r, tb in self.T.items()}),
            ("files_not_used", self.skipped),
            ("unavailable", self.unavailable),
        ])

    def prod_day_of(self, ts):
        """Production day for a plant-local timestamp under the day-start rule."""
        return (ts - timedelta(minutes=hm(self.day_start))).date()

    # -- normalization -------------------------------------------------------
    def normalize(self):
        items = self.t("items")
        self.master = OrderedDict()
        self.master_source = None
        if items:
            for r in items.rows:
                self.master[items.get(r, "part_number").strip()] = r
            self.master_source = items.name + " (item master)"
        else:
            # No item master: the ERP work orders, then the plan, stand in, and the page says so.
            for role in ("work_orders", "plan"):
                tb = self.t(role)
                if tb and tb.has("part_number"):
                    for r in tb.rows:
                        self.master.setdefault(tb.get(r, "part_number").strip(), {})
                    self.master_source = "%s part numbers (no item master in the drop)" % tb.name
                    break
        approved = (self.profile or {}).get("approved", {})
        approved.update(self.manifest.get("approved_normalizations", {}))
        self.ladder = Ladder(self.master.keys(), approved)
        self.norm_log = OrderedDict()
        self.unmatched_parts = OrderedDict()
        for role in ("plan", "output", "work_orders", "inspection", "ncrs", "sales_orders", "routings"):
            tb = self.t(role)
            if not tb or not tb.has("part_number"):
                continue
            for r in tb.rows:
                raw = tb.get(r, "part_number")
                canon, cls, rule, rev = self.ladder.match(raw) if self.master else (raw, None, None, None)
                r["_part"] = canon
                r["_part_class"] = cls
                r["_part_verbatim"] = raw
                r["_provisional"] = cls in (2, 3, 4, 5)
                if rev:
                    r["_revision_stripped"] = rev
                if cls in (2, 3, 4, 5, "approved"):
                    k = (tb.name, raw)
                    e = self.norm_log.setdefault(k, OrderedDict([
                        ("source", tb.name), ("role", role), ("verbatim", raw), ("canonical", canon),
                        ("class", cls), ("rule", rule), ("status", "approved" if cls == "approved" else
                                                          "proposed, awaiting approval"), ("rows", 0),
                        ("source_refs", [])]))
                    e["rows"] += 1
                    e["source_refs"] += refs_of(tb, [r])
                elif cls == 1 and role in ("plan", "output", "inspection", "ncrs", "sales_orders"):
                    k = (tb.name, raw)
                    e = self.unmatched_parts.setdefault(k, {"source": tb.name, "verbatim": raw, "why": rule, "rows": 0,
                                                            "source_refs": []})
                    e["rows"] += 1
                    e["source_refs"] += refs_of(tb, [r])
        for n, e in enumerate(self.norm_log.values()):
            self.F.add("norm.%d.rows" % n, "Rows resting on %s normalization %r -> %s (%s)" % (
                e["status"].split(",")[0], e["verbatim"], e["canonical"], e["rule"]), e["rows"], e["source"],
                "part_number == %r" % e["verbatim"])
        self.model["normalizations"] = list(self.norm_log.values())
        self.model["context"]["part_reference"] = self.master_source

    # -- freshness and coverage -------------------------------------------------
    def freshness(self):
        req = self.args.day or (self.profile or {}).get("production_day")
        cov = OrderedDict()
        spec = [("plan", "plan_date", "date"), ("output", "production_day", "date"),
                ("downtime", "started_at", "ts"), ("inspection", "production_day", "date"),
                ("ncrs", "found_at", "ts"), ("maintenance", "opened_date", "date"),
                ("work_orders", "due_date", "date"), ("sales_orders", "promised_date", "date"),
                ("historian", "recorded_at", "ts")]
        newest_ts = None
        landed_dt = {}
        future = []
        unread = {}
        for role, col, kind in spec:
            tb = self.t(role)
            if not tb or not tb.has(col):
                continue
            days = []
            for r in tb.rows:
                v = tb.get(r, col)
                if str(v).strip() and (parse_ts(v, self.tz) if kind == "ts" else parse_day(v)) is None:
                    unread.setdefault(role, []).append(str(v).strip())
                if kind == "ts":
                    d = parse_ts(v, self.tz)
                    if d is None:
                        continue
                    if role in ("downtime", "historian", "ncrs"):
                        newest_ts = d if newest_ts is None or d > newest_ts else newest_ts
                        if d > self.run_time:
                            future.append({"source": tb.name, "value": v})
                    days.append(self.prod_day_of(d) if role == "downtime" else d.date())
                else:
                    d = parse_day(v)
                    if d:
                        days.append(d)
            if days:
                landed_dt[role] = self.fetched_at   # None without a fetch report: file times are not used
                cov[role] = OrderedDict([("file", tb.name), ("first", str(min(days))), ("last", str(max(days))),
                                         ("rows", len(tb.rows)), ("landed", local_str(self.fetched_at)),
                                         ("activity", role in ("plan", "output", "downtime", "inspection"))])
        man = self.t("drop_manifest")
        if man:
            for r in man.rows:
                fn = man.get(r, "source_file").strip()
                for c in cov.values():
                    if c["file"] == fn:
                        g = parse_ts(man.get(r, "generated_at"), self.tz)
                        c["landed"] = local_str(g)
                        c["landed_source"] = "drop manifest generated_at"
                        for role_, c_ in cov.items():
                            if c_ is c and g:
                                landed_dt[role_] = g
                        if g:
                            c["landed_days_before_run"] = (self.run_time.date() - g.date()).days
        for role, c in cov.items():
            self.F.add("cov.%s" % role, "Coverage, %s" % c["file"], "%s to %s" % (c["first"], c["last"]), c["file"],
                       "min/max of the date column")
        act = [c for c in cov.values() if c["activity"]]
        # A plan looks forward, so output and downtime date the data; the plan only when neither landed, never past the run date.
        run_day = self.run_time.date()
        newest_day = max((min(date.fromisoformat(cov[r]["last"]), run_day) for r in ("output", "downtime") if r in cov),
                         default=min(date.fromisoformat(cov["plan"]["last"]), run_day) if "plan" in cov else None)
        day = date.fromisoformat(req) if req else None
        need = ("plan", "output", "downtime")
        if day is None:
            # Latest production day every needed export covers; else the newest any covers.
            ends = [date.fromisoformat(cov[r]["last"]) for r in need if r in cov]
            day = min(ends) if len(ends) == len(need) else newest_day
            self.day_source = "latest complete production day in the exports (no day requested)"
        else:
            self.day_source = "requested" if self.args.day else "set in the plant context"
        self.day = day
        missing = [r for r in need if r not in self.T]
        not_cover = [r for r in need if r in cov and not (cov[r]["first"] <= str(day) <= cov[r]["last"])]
        gaps = []
        names = ROLE_ZH
        for r in missing:
            gaps.append("%s没取到" % names[r])
        for r in not_cover:
            gaps.append("%s里没有 %s 的行（覆盖 %s 到 %s）" % (names[r], day, cov[r]["first"], cov[r]["last"]))
        for r in need:
            if unread.get(r):   # rows whose date cannot be read are in no day: a gap, never silence
                gaps.append("%s有 %d 行的日期读不出来（第一个是 %r）；日期要写成 YYYY-MM-DD" % (
                    names[r], len(unread[r]), unread[r][0]))
        for r in need:   # recognised, has rows, but no date column resolved (or it is blank): its rows are in no day
            if self.t(r) and self.t(r).rows and r not in cov and not unread.get(r):
                gaps.append("%s没有读得出的日期列，它的行排不进任何生产日" % names[r])
        self.data_complete = not gaps
        # Activity window intersection (class 7 reference)
        inter = None
        if act:
            lo = max(c["first"] for c in act)
            hi = min(c["last"] for c in act)
            inter = (lo, hi) if lo <= hi else None
        age = (self.run_time.date() - newest_day).days if newest_day else None
        # The newest refresh the figures rest on: when the activity exports landed (drop manifest, else the fetch report).
        landed = [landed_dt[r] for r in ("plan", "output", "downtime") if landed_dt.get(r)]
        as_of = max(landed) if landed else newest_ts
        as_of_basis = "when the plan, output and downtime exports landed (drop manifest, else fetch report)" if landed \
            else ("newest event timestamp in the exports" if newest_ts else "no source could be dated")
        self.model["freshness"] = OrderedDict([
            ("production_day", str(day) if day else None), ("day_source", self.day_source),
            ("newest_production_day", str(newest_day) if newest_day else None),
            ("days_old", age), ("data_as_of", as_of.isoformat() if as_of else None),
            ("data_as_of_local", local_str(as_of)), ("data_as_of_basis", as_of_basis),
            ("newest_event", local_str(newest_ts)), ("data_complete", self.data_complete), ("gaps", gaps),
            ("coverage", cov), ("activity_window", list(inter) if inter else None),
            ("future_timestamps", future),
            ("sources_disagree", len({(c["first"], c["last"]) for c in act}) > 1),
        ])
        self.F.add("fresh.days_old", "Days between the newest production day and the run date", age,
                   "run clock vs exports", "run date - newest production day")
        self.F.add("fresh.future", "Records timestamped after the run time (future_timestamp)", len(future),
                   "downtime, historian, NCR exports", "timestamp > run time; due and promised dates excluded")
        if day:
            self.F.add("fresh.day", "Production day reported", str(day), "exports", self.day_source)
        self.window = (date.fromisoformat(inter[0]), date.fromisoformat(inter[1])) if inter else None

    # -- production output and the work order join --------------------------
    def output(self):
        out, wos = self.t("output"), self.t("work_orders")
        self.WO = OrderedDict()
        if wos:
            for r in wos.rows:
                self.WO[wos.get(r, "work_order").strip()] = r
        self.out_rows = []
        self.dup_list = []
        self.unit_conflicts = OrderedDict()
        self.shared_lots = {}
        self.unit_ref, self.unit_ref_short = None, "item master"
        self.dominant_unit = None
        problems, integrity = [], defaultdict(list)
        if not out:
            self.model["output_rows"] = None
            self.problems, self.integrity = problems, integrity
            return
        items = self.t("items")
        self.unit_ref = "item master" if items and items.has("uom") else None
        dominant = None
        if not self.unit_ref and out.has("uom"):
            c = Counter(out.get(r, "uom").strip() for r in out.rows if out.get(r, "uom").strip())
            if c:
                dominant = c.most_common(1)[0][0]
                self.dominant_unit = dominant
                self.unit_ref = "the unit most MES rows carry (%s); %s, so unconfirmed" % (
                    dominant, "the item master carries no unit" if items else "no item master in the drop")
        self.model["context"]["unit_reference"] = self.unit_ref
        self.unit_ref_short = "item master" if self.unit_ref == "item master" else (
            "rest of the MES (the item master carries no unit)" if items else "rest of the MES (no item master)")
        grain = defaultdict(list)
        for i, r in enumerate(out.rows):
            wo = out.get(r, "work_order").strip()
            day = parse_day(out.get(r, "production_day"))
            good = num(out.get(r, "qty_good"))
            scrap_raw = out.get(r, "qty_scrap") if out.has("qty_scrap") else None
            scrap = num(scrap_raw) if scrap_raw is not None else None
            unit = out.get(r, "uom").strip() if out.has("uom") else None
            part = r.get("_part")
            item_unit = self.unit_of(part) if part else self.dominant_unit
            rec = OrderedDict([
                ("i", i), ("ref", ref_of(out, r)), ("work_order", wo), ("part", part_key(r)), ("part_verbatim", r.get("_part_verbatim")),
                ("part_class", r.get("_part_class")), ("provisional", r.get("_provisional", False)),
                ("good", good), ("scrap", scrap), ("scrap_recorded", scrap is not None),
                ("scrap_column", out.has("qty_scrap")), ("rework", num(out.get(r, "qty_rework")) if out.has("qty_rework") else None),
                ("unit", unit), ("item_unit", item_unit),
                ("unit_conflict", bool(unit and item_unit and unit.strip().lower() != str(item_unit).strip().lower())),
                ("shift", out.get(r, "shift")), ("day", str(day) if day else None),
                ("lot", out.get(r, "lot_number").strip() if out.has("lot_number") else None),
                ("asset", out.get(r, "asset_id").strip() if out.has("asset_id") else None),
                ("cell", out.get(r, "cell").strip() if out.has("cell") else None),
                ("in_erp", wo in self.WO), ("held_out", None if good is not None else "no readable good quantity")])
            self.out_rows.append(rec)
            grain[(wo, rec["shift"], rec["day"])].append(rec)
        # Class 8 at the tab's grain: work order, shift, production day.
        dups = []
        for (wo, sh, d), rs in grain.items():
            if len(rs) > 1:
                for x in rs:
                    x["held_out"] = "duplicate key"
                allrows = [x for x in self.out_rows if x["work_order"] == wo]
                dups.append(OrderedDict([
                    ("work_order", wo), ("shift", sh), ("day", d), ("rows_for_key", len(allrows)),
                    ("rows_colliding", len(rs)), ("good_values", [intish(x["good"]) for x in rs]),
                    ("other_rows", [OrderedDict([("shift", x["shift"]), ("day", x["day"]), ("good", intish(x["good"]))])
                                    for x in allrows if x not in rs]),
                    ("source_refs", [x["ref"] for x in rs if x["ref"]])]))
        for n, d in enumerate(dups):
            same_day = [o for o in d["other_rows"] if o["day"] == d["day"]]   # the neighbouring shifts, not the whole order
            allvals = [intish(x["good"]) for x in self.out_rows if x["work_order"] == d["work_order"]]
            d["all_good_values"] = allvals
            self.F.add("dup.%d.values" % n, "Good on every row of %s" % d["work_order"], " / ".join(str(v) for v in allvals),
                       out.name, "work_order == %r; none picked or summed" % d["work_order"])
            self.F.add("dup.%d.rows" % n, "Class 8: rows for %s (all shifts)" % d["work_order"], d["rows_for_key"],
                       out.name, "work_order == %r" % d["work_order"])
            self.F.add("dup.%d.colliding" % n, "Class 8: rows colliding at %s %s %s" % (d["work_order"], d["day"], d["shift"]),
                       d["rows_colliding"], out.name, "work_order, shift and production_day equal; good " +
                       " / ".join(str(g) for g in d["good_values"]))
            problems.append(OrderedDict([
                ("class", 8), ("name", "Duplicate key"), ("key", d["work_order"]),
                ("what", "%s 有 %d 行产量记录，其中 %d 行撞在 %s %s（良品 %s，哪一行都没取，也没相加）%s" % (
                    d["work_order"], d["rows_for_key"], d["rows_colliding"], d["day"], d["shift"],
                    " / ".join(str(g) for g in d["good_values"]),
                    "；" + "；".join("%s的 %s 是另一班自己的数" % (o["shift"], o["good"]) for o in same_day)
                    if same_day else "")),
                ("rows", d["rows_colliding"]), ("source_refs", d["source_refs"]),
                ("fix", "不自动处理。这几行都不进任何合计，等人说哪一行是真的。")]))
        self.dup_list = dups
        # Lot on two different parts: class 8. Same lot across work orders of one part is traceability, not a duplicate.
        lot_parts = defaultdict(set)
        lot_wos = defaultdict(set)
        for x in self.out_rows:
            if x["lot"]:
                lot_parts[x["lot"]].add(x["part"])
                lot_wos[x["lot"]].add(x["work_order"])
        for lot, parts in lot_parts.items():
            if len(parts) > 1:
                problems.append(OrderedDict([("class", 8), ("name", "Duplicate key"), ("key", lot),
                                             ("what", "批号 %s 出现在 %d 个不同的料号上：%s" % (lot, len(parts), "、".join(sorted(map(str, parts))))),
                                             ("rows", sum(1 for x in self.out_rows if x["lot"] == lot)),
                                             ("source_refs", [x["ref"] for x in self.out_rows if x["lot"] == lot and x["ref"]]),
                                             ("fix", "不自动处理。由工厂说这个批号属于哪个料号。")]))
        self.shared_lots = {l: sorted(w) for l, w in lot_wos.items() if len(w) > 1 and len(lot_parts[l]) == 1}
        # Class 1: output against a work order the ERP does not hold.
        if wos:
            orphans = [x for x in self.out_rows if not x["in_erp"]]
            self.F.add("orphan.count", "Class 1: MES rows whose production work order is not in the ERP", len(orphans),
                       out.name + " vs " + wos.name, "work_order not in ERP")
            for x in orphans:
                x["held_out"] = x["held_out"] or "orphan"
                problems.append(OrderedDict([
                    ("class", 1), ("name", "Orphan record"), ("key", x["work_order"]),
                    ("what", "产量记录里的 %s（%s，良品 %s，%s，%s）在工单系统里找不到" % (
                        x["work_order"], x["part_verbatim"], fmtq(x["good"]), x["day"], x["shift"])),
                    ("rows", 1), ("source_refs", [x["ref"]] if x["ref"] else []),
                    ("fix", "不自动处理：可能是没下单就做的活、被删掉的工单，或者号写错了。要问当班的人。")]))
            # Part on the MES row disagrees with the ERP work order's part.
            for x in self.out_rows:
                if x["in_erp"] and x["part_verbatim"] and x["part_class"] != 1:
                    erp_part = self.WO[x["work_order"]].get("_part")
                    if erp_part and erp_part != x["part"]:
                        integrity["mes_part_differs"].append(x)
        # Absent scrap. (Unit conflicts are found in scan_units, which also reads the plan and the work orders.)
        blank_scrap = [x for x in self.out_rows if not x["scrap_recorded"]]
        self.F.add("scrap.absent_rows", "MES rows with no scrap recorded (absent, not zero)", len(blank_scrap), out.name,
                   "qty_scrap blank or column missing")
        missing_lot = [x for x in self.out_rows if out.has("lot_number") and not x["lot"]]
        for x in missing_lot:
            integrity["blank_lot"].append(x)
        self.problems, self.integrity = problems, integrity

    def unit_of(self, part):
        """The unit the item master gives a part; without one (no item master, or no unit column), the unit most MES rows carry."""
        items = self.t("items")
        if items and items.has("uom"):
            return self.master.get(part, {}).get(items_col(items, "uom")) if part else None
        return self.dominant_unit

    def scan_units(self):
        """Unit conflicts, wherever the other unit comes from: the MES output, the plan or the ERP work
        orders against the item master. A unit is never converted. A part in conflict is not comparable
        until someone says how many of one unit are in the other."""
        hits = OrderedDict()

        def hit(part, unit, source, ref):
            h = hits.setdefault(part, OrderedDict([("units", set()), ("rows", 0), ("sources", OrderedDict()), ("refs", [])]))
            h["units"].add(unit)
            h["rows"] += 1
            h["sources"][source] = h["sources"].get(source, 0) + 1
            if ref:
                h["refs"].append(ref)

        for x in self.out_rows:
            if x["unit_conflict"]:
                hit(x["part"], x["unit"], "MES output", x["ref"])
        for role, label in (("plan", "plan"), ("work_orders", "ERP work orders")):
            tb = self.t(role)
            if not tb or not tb.has("uom") or not tb.has("part_number"):
                continue
            for r in tb.rows:
                part, unit = r.get("_part"), tb.get(r, "uom").strip()
                item_unit = self.unit_of(part) if part else None
                if unit and item_unit and unit.lower() != str(item_unit).strip().lower():
                    hit(part, unit, label, ref_of(tb, r))
        self.unit_conflicts = OrderedDict()
        for part, h in hits.items():
            us, item_unit = sorted(h["units"]), self.unit_of(part)
            where = " and ".join(h["sources"])
            where_zh = "和".join(UNIT_SOURCE_ZH.get(x, x) for x in h["sources"])
            ref_zh = "料号主数据" if self.unit_ref_short == "item master" else "多数产量行"
            self.unit_conflicts[part] = OrderedDict([("export_units", us), ("item_unit", item_unit), ("rows", h["rows"]),
                                                     ("sources", h["sources"]), ("source_refs", h["refs"])])
            self.F.add("unit.%s" % part, "units_conflict rows: %s, %s %s vs %s %s" % (part, where, "/".join(us), self.unit_ref_short, item_unit),
                       h["rows"], where + " vs " + self.unit_ref_short, "part == %r and uom != %r" % (part, item_unit))
            self.problems.append(OrderedDict([
                ("class", "units"), ("name", "Unit conflict"), ("key", part),
                ("what", "%s 在%s里按 %s 计，%s里是 %s；没有换算关系" % (
                    part, where_zh, "/".join(us), ref_zh, item_unit)),
                ("rows", h["rows"]), ("source_refs", h["refs"]),
                ("fix", "等人定：每 %s 合多少 %s。定之前不算差额和完成率%s。" % (
                    "/".join(us), item_unit, "，也不折钱" if "MES output" in h["sources"] else ""))]))

    # -- downtime ----------------------------------------------------------
    def downtime(self):
        dt = self.t("downtime")
        self.events = []
        self.reason_known = bool(dt) and dt.has("reason_code")   # no reason code column: no ranking by code, no uncoded share
        if not dt:
            self.load_diagnoses()
            return
        for i, r in enumerate(dt.rows):
            s = parse_ts(dt.get(r, "started_at"), self.tz)
            e = parse_ts(dt.get(r, "ended_at"), self.tz) if dt.has("ended_at") else None
            stated = num(dt.get(r, "duration_minutes")) if dt.has("duration_minutes") else None
            code_raw = dt.get(r, "reason_code").strip() if dt.has("reason_code") else ""
            flags = []
            minutes = None
            if s is None:
                flags.append("no_start")
            elif e is None and not stated:
                flags.append("ongoing")
            elif e is None:
                minutes = stated   # a start and a stated length: finished, with no end time written
            else:
                span = (e.astimezone(timezone.utc) - s.astimezone(timezone.utc)).total_seconds() / 60.0
                if span < 0:
                    flags.append("end_before_start")
                elif stated is not None and abs(stated - span) > 1:
                    flags.append("duration_mismatch")
                else:
                    minutes = stated if stated is not None else span
            uncoded = self.reason_known and code_raw.lower() in UNCODED_REASONS
            self.events.append(OrderedDict([
                ("i", i), ("ref", ref_of(dt, r)), ("asset", dt.get(r, "asset_id").strip()), ("start", s), ("end", e),
                ("start_local", local_str(s)), ("end_local", local_str(e)),
                ("day", str(self.prod_day_of(s)) if s else None), ("stated_minutes", stated),
                ("minutes", minutes), ("flags", flags), ("code", (code_raw or "(blank)") if self.reason_known else None),
                ("uncoded", uncoded), ("text", dt.get(r, "reason_text") if dt.has("reason_text") else ""),
                ("blocked", None)]))
        # breakdown-diagnosis contract records, when handed in
        self.load_diagnoses()

    def load_diagnoses(self):
        self.diagnoses = []
        folder = self.args.diagnoses or os.path.join(self.args.exports, "diagnoses")
        if not os.path.isdir(folder):
            return
        for fn in sorted(os.listdir(folder)):
            path = os.path.join(folder, fn)
            try:
                if fn.endswith(".json"):
                    d = json.load(open(path))
                    recs = d if isinstance(d, list) else [d]
                elif fn.endswith((".yaml", ".yml")):
                    recs = [read_flat_yaml(path)]
                else:
                    continue
            except ValueError:
                self.skipped.append({"file": fn, "why": "diagnosis record could not be read"})
                continue
            for rec in recs:
                rec["_file"] = fn
                self.diagnoses.append(rec)

    def rank_events(self, evs, label, period):
        """Both rankings, by asset and by named reason code, for a set of events.

        source_refs on a ranking entry are the rows whose minutes the entry sums. An ongoing stop has
        no minutes: it is an event (ongoing_refs), never 0 minutes, and an entry with no minutes at all
        is unknown (minutes null) and unranked by minutes."""
        ranked = [e for e in evs if not e["blocked"]]

        def refs(es):
            return [e["ref"] for e in es if e["ref"]]

        def total(es):
            """Minutes over rows with minutes; null when there are events but none has minutes."""
            known = [e["minutes"] for e in es if e["minutes"] is not None]
            return intish(sum(known)) if known or not es else None

        def agg(key, pool):
            g = OrderedDict()
            for e in pool:
                k = key(e)
                a = g.setdefault(k, OrderedDict([("key", k), ("events", 0), ("minutes", 0.0), ("ongoing", 0),
                                                 ("held_out", 0), ("source_refs", []), ("ongoing_refs", []),
                                                 ("held_out_refs", [])]))
                a["events"] += 1
                if "ongoing" in e["flags"]:
                    a["ongoing"] += 1
                    a["ongoing_refs"] += refs([e])
                elif e["minutes"] is None:
                    a["held_out"] += 1
                    a["held_out_refs"] += refs([e])
                else:
                    a["minutes"] += e["minutes"]
                    a["source_refs"] += refs([e])
            rows = list(g.values())
            for a in rows:
                a["minutes"] = intish(a["minutes"]) if a["events"] > a["ongoing"] + a["held_out"] else None
            known = [a for a in rows if a["minutes"] is not None]
            by_min = sorted(known, key=lambda a: (-a["minutes"], -a["events"], str(a["key"])))
            rm = comp_rank(by_min, lambda a: a["minutes"])
            by_ev = sorted(rows, key=lambda a: (-a["events"], -(a["minutes"] or 0), str(a["key"])))
            re_ = comp_rank(by_ev, lambda a: a["events"])
            rank_m = {a["key"]: r for a, r in zip(by_min, rm)}
            rank_e = {a["key"]: r for a, r in zip(by_ev, re_)}
            for a in rows:
                a["rank_minutes"] = rank_m.get(a["key"])
                a["rank_events"] = rank_e[a["key"]]
            return by_min + sorted((a for a in rows if a["minutes"] is None), key=lambda a: (-a["events"], str(a["key"])))
        assets = agg(lambda e: e["asset"], ranked)
        known_codes = self.reason_known
        codes = agg(lambda e: e["code"], [e for e in ranked if not e["uncoded"]]) if known_codes else []
        other = [e for e in ranked if e["uncoded"]]
        out = OrderedDict([
            ("label", label), ("events", len(ranked)),
            ("minutes", total(ranked)),
            ("ongoing", sum(1 for e in ranked if "ongoing" in e["flags"])),
            ("held_out", [OrderedDict([("asset", e["asset"]), ("start", e["start_local"]), ("end", e["end_local"]),
                                       ("stated_minutes", intish(e["stated_minutes"])), ("flags", e["flags"]),
                                       ("source_ref", e["ref"])])
                          for e in ranked if e["minutes"] is None and "ongoing" not in e["flags"]]),
            ("uncoded_events", len(other) if known_codes else None),
            ("uncoded_minutes", total(other) if known_codes else None),
            # The Other / blank reason codes as a finding of their own, never a row of by_code.
            ("uncoded", OrderedDict([("events", len(other) if known_codes else None), ("of_events", len(ranked)),
                                     ("minutes", total(other) if known_codes else None), ("of_minutes", total(ranked)),
                                     ("share_pct", round(100.0 * len(other) / len(ranked)) if ranked and known_codes else None),
                                     ("source_refs", refs(other))])),
            ("by_asset", assets), ("by_code", codes),
        ])
        f = self.F
        p = "dt.%s" % label
        f.add(p + ".events", "Downtime events [%s]" % label, out["events"], "downtime export", period, period=label)
        f.add(p + ".minutes", "Downtime minutes, trusted rows only [%s]" % label, out["minutes"], "downtime export",
              period + "; minutes held out for end_before_start, duration_mismatch and ongoing", period=label)
        f.add(p + ".ongoing", "Ongoing events, length unknown [%s]" % label, out["ongoing"], "downtime export",
              period + "; no end time", period=label)
        f.add(p + ".held", "Events with untrusted minutes [%s]" % label, len(out["held_out"]), "downtime export",
              period + "; end_before_start or duration_mismatch", period=label)
        f.add(p + ".uncoded_events", "Events coded Other or blank [%s]" % label, out["uncoded_events"], "downtime export",
              period + "; reason_code blank, Other or QT", period=label)
        f.add(p + ".uncoded_minutes", "Minutes coded Other or blank [%s]" % label, out["uncoded_minutes"], "downtime export",
              period + "; reason_code blank, Other or QT; trusted rows", period=label)
        if out["events"]:
            f.add(p + ".uncoded_pct", "Share of events coded Other or blank [%s]" % label,
                  round(100.0 * out["uncoded_events"] / out["events"]) if known_codes else None, "downtime export",
                  "uncoded / events; not computable without a reason code column", period=label, unit="%")
        f.add(p + ".uncoded_min_pct", "Share of minutes coded Other or blank [%s]" % label,
              round(100.0 * out["uncoded_minutes"] / out["minutes"]) if out["minutes"] and out["uncoded_minutes"] is not None else None,
              "downtime export", "uncoded minutes / minutes; not computable with no recorded minutes", period=label, unit="%")
        for kind, rows in (("asset", assets), ("code", codes)):
            # Bar widths for the page: each entry as a share of the largest entry in its ranking.
            top_min = max([a["minutes"] for a in rows if a["minutes"] is not None] or [0])
            top_ev = max([a["events"] for a in rows] or [0])
            for a in rows:
                mins = "%s min" % a["minutes"] if a["minutes"] is not None else "minutes not known"
                rank = "rank %s by minutes" % a["rank_minutes"] if a["rank_minutes"] is not None else "not ranked by minutes"
                what = "asset_id" if kind == "asset" else "reason_code"
                f.add("%s.%s.%s" % (p, kind, a["key"]),
                      "Downtime on %s [%s]" % (a["key"], label) if kind == "asset" else "Reason code %s [%s]" % (a["key"], label),
                      "%s events, %s%s%s; %s, %s by events" % (
                          a["events"], mins, ", %d ongoing" % a["ongoing"] if a["ongoing"] else "",
                          ", %d held out" % a["held_out"] if a["held_out"] else "", rank, a["rank_events"]),
                      "downtime export", period + "; %s == %r" % (what, a["key"]), period=label)
                f.add("%s.%s.%s.minutes" % (p, kind, a["key"]), "Minutes, %s %s [%s]" % (kind, a["key"], label), a["minutes"],
                      "downtime export", period + "; %s == %r; trusted rows" % (what, a["key"]), period=label)
                f.add("%s.%s.%s.events" % (p, kind, a["key"]), "Events, %s %s [%s]" % (kind, a["key"], label), a["events"],
                      "downtime export", period + "; %s == %r" % (what, a["key"]), period=label)
                f.add("%s.%s.%s.minutes_bar_pct" % (p, kind, a["key"]),
                      "Bar width: minutes of %s %s as %% of the top %s [%s]" % (kind, a["key"], kind, label),
                      "%.1f" % (100.0 * a["minutes"] / top_min) if a["minutes"] is not None and top_min else None,
                      "downtime export", "minutes / largest minutes in this ranking", period=label, unit="%")
                f.add("%s.%s.%s.events_bar_pct" % (p, kind, a["key"]),
                      "Bar width: events of %s %s as %% of the top %s [%s]" % (kind, a["key"], kind, label),
                      "%.1f" % (100.0 * a["events"] / top_ev) if top_ev else None,
                      "downtime export", "events / largest events in this ranking", period=label, unit="%")
        # Reconcile: per-asset events and minutes sum to the totals; coded plus uncoded equal the total.
        total_min = out["minutes"] or 0
        self.check(sum(a["events"] for a in assets) == out["events"], "%s: asset events sum to the total" % label)
        self.check(abs(sum(a["minutes"] or 0 for a in assets) - total_min) < 1e-6, "%s: asset minutes sum to the total" % label)
        if known_codes:
            self.check(sum(a["events"] for a in codes) + out["uncoded_events"] == out["events"],
                       "%s: coded + uncoded events equal the total" % label)
            self.check(abs(sum(a["minutes"] or 0 for a in codes) + (out["uncoded_minutes"] or 0) - total_min) < 1e-6,
                       "%s: coded + uncoded minutes equal the total" % label)
        return out

    # -- per-day computation ---------------------------------------------------
    def days(self):
        plan, rout = self.t("plan"), self.t("routings")
        self.plan_rows = []
        if plan:
            for r in plan.rows:
                d = parse_day(plan.get(r, "plan_date"))
                self.plan_rows.append(OrderedDict([
                    ("part", part_key(r)), ("part_verbatim", r.get("_part_verbatim")), ("provisional", r.get("_provisional")),
                    ("qty", num(plan.get(r, "planned_qty"))), ("day", str(d) if d else None),
                    ("unit", plan.get(r, "uom").strip() if plan.has("uom") else None), ("ref", ref_of(plan, r)),
                    ("asset", plan.get(r, "asset_id").strip() if plan.has("asset_id") else None),
                    ("cell", plan.get(r, "cell").strip() if plan.has("cell") else None),
                    ("work_center", plan.get(r, "work_center").strip() if plan.has("work_center") else None),
                    ("planned_hours", num(plan.get(r, "planned_hours")) if plan.has("planned_hours") else None)]))
        # Ideal cycle minutes per unit, per part and work center, from the routing.
        self.ideal = {}
        if rout:
            unit_col = None
            if rout.has("run_min_per_unit"):
                unit_col, factor = "run_min_per_unit", 1.0
            elif rout.has("run_hours_per_unit"):
                unit_col, factor = "run_hours_per_unit", 60.0
            if unit_col:
                for r in rout.rows:
                    v = num(rout.get(r, unit_col))
                    if v is not None and r.get("_part"):
                        key = (r["_part"], rout.get(r, "work_center").strip() if rout.has("work_center") else None)
                        self.ideal[key] = self.ideal.get(key, 0.0) + v * factor
        rate, rate_source = self.downtime_rate()
        all_days = sorted({x["day"] for x in self.out_rows if x["day"]} | {x["day"] for x in self.plan_rows if x["day"]} |
                          {e["day"] for e in self.events if e["day"]})
        self.perday = OrderedDict()
        for d in all_days:
            self.perday[d] = self.one_day(d, rate, rate_source)

    def downtime_rate(self):
        env = os.environ.get("MFG_DOWNTIME_COST_PER_HOUR")
        if env and num(env) is not None:
            return num(env), "env_variable"
        p = self.profile or {}
        if p.get("downtime_rate") is not None:
            return p["downtime_rate"], p.get("downtime_rate_kind", "profile_confirmed")
        return None, "unset"

    def one_day(self, d, rate, rate_source):
        p = self.profile or {}
        outs = [x for x in self.out_rows if x["day"] == d]
        plans = [x for x in self.plan_rows if x["day"] == d]
        evs = [e for e in self.events if e["day"] == d]
        incomplete = d in self.partial_shifts   # a shift is missing from the MES output that day
        # Output against plan, by part.
        parts = OrderedDict()
        for x in plans:
            a = parts.setdefault(x["part"], new_part(x["part"]))
            a["planned"] = (a["planned"] or 0) + (x["qty"] or 0)
            a["planned_by_unit"][x["unit"]] = a["planned_by_unit"].get(x["unit"], 0) + (x["qty"] or 0)
            a["plan_units"].add(x["unit"])
            a["plan_spellings"].add(x["part_verbatim"])
            a["provisional"] = a["provisional"] or bool(x["provisional"])
        for part in {x["part"] for x in plans if x["qty"] is None}:   # a plan quantity that cannot be read is not 0
            parts[part]["planned"] = None
        for x in outs:
            a = parts.setdefault(x["part"], new_part(x["part"]))
            a["mes_spellings"].add(x["part_verbatim"])
            a["provisional"] = a["provisional"] or bool(x["provisional"])
            a["units"].add(x["unit"])
            if x["held_out"]:
                a["held_out_rows"].append(OrderedDict([("work_order", x["work_order"]), ("good", intish(x["good"])),
                                                       ("shift", x["shift"]), ("why", x["held_out"]),
                                                       ("source_ref", x["ref"])]))
                continue
            a["good"] = (a["good"] or 0) + (x["good"] or 0)
            a["rows_counted"] += 1
        for part, a in parts.items():
            iu = self.unit_of(part)
            a["item_unit"] = iu
            # A unit that differs from the item master's, on either side, is a conflict; nothing is converted.
            a["unit_conflict"] = any(u and iu and u.strip().lower() != str(iu).strip().lower() for u in a["units"] | a["plan_units"])
            dup_day = any(h["why"] == "duplicate key" for h in a["held_out_rows"])
            if incomplete:
                a["good"] = None   # the day is missing a shift: its total is unknown, not what was recorded
            if a["planned"] is not None and a["held_out_rows"] and (a["rows_counted"] == 0 or dup_day):
                # Unresolved output for the day: plan "not counted", good "held out", day out of period totals.
                a["status"] = "held out"
            elif a["unit_conflict"]:
                a["status"] = "not comparable, unit conflict"
            elif incomplete:
                a["status"] = "data incomplete"
            elif a["planned"] is None:
                a["status"] = "no plan" if self.t("plan") is not None else "plan not available"
            elif self.t("output") is None:
                a["status"] = "output not available"
            elif a["rows_counted"] == 0:
                a["status"] = "no output recorded"
            else:
                a["status"] = "comparable"
                a["variance"] = intish(a["good"] - a["planned"])
                a["variance_pct"] = round(100.0 * (a["good"] - a["planned"]) / a["planned"], 1) if a["planned"] else None
                a["completion_pct"] = round(100.0 * a["good"] / a["planned"], 1) if a["planned"] else None
                a["under_plan"] = a["good"] < a["planned"]
            a["plan_spellings"] = sorted(s for s in a["plan_spellings"] if s)
            a["mes_spellings"] = sorted(s for s in a["mes_spellings"] if s)
            a["units"] = sorted(u for u in a["units"] if u)
            a["plan_units"] = sorted(u for u in a["plan_units"] if u)
            a["planned"] = intish(a["planned"]) if a["planned"] is not None else None
            a["good"] = intish(a["good"]) if a["good"] is not None else None
        planned_qty = defaultdict(float)
        actual_qty = defaultdict(float)
        for part, a in parts.items():
            plan_by, good_by = defaultdict(float), defaultdict(float)
            if a["planned"] is not None and a["status"] != "held out":
                for u, q in a["planned_by_unit"].items():   # a plan in another unit stays in that unit
                    plan_by[(u if a["unit_conflict"] else a["item_unit"]) or u or "unit"] += q
            del a["planned_by_unit"]
            for x in outs:
                if x["part"] == part and not x["held_out"]:
                    good_by[(x["unit"] if a["unit_conflict"] else a["item_unit"]) or x["unit"] or "unit"] += x["good"] or 0
            for u, q in plan_by.items():
                planned_qty[u] += q
            for u, q in good_by.items():
                actual_qty[u] += q
            # The unit each figure of the part is in: the key its quantity is totalled under.
            a["planned_unit"] = "/".join(sorted(plan_by)) or a["item_unit"] or ""
            a["good_unit"] = "/".join(sorted(good_by)) or a["item_unit"] or ""
            a["good_by_unit"] = OrderedDict((u, intish(q)) for u, q in sorted(good_by.items()))
        # OEE per asset.
        assets = OrderedDict()
        for x in plans:
            if not x["asset"]:
                continue
            a = assets.setdefault(x["asset"], OrderedDict([
                ("asset", x["asset"]), ("cell", x["cell"]), ("work_center", x["work_center"]),
                ("planned_minutes", 0.0), ("parts", set())]))
            if x["planned_hours"] is not None:
                if a["planned_minutes"] is not None:
                    a["planned_minutes"] += x["planned_hours"] * 60
            elif p.get("planned_hours_per_shift"):
                a["planned_minutes"] = None
            a["parts"].add(x["part"])
        oee_rows = []
        for asset, a in assets.items():
            ev = [e for e in evs if e["asset"] == asset and not e["blocked"]]
            mine = [x for x in outs if x["asset"] == asset]
            held = [e for e in ev if e["minutes"] is None]
            down = sum(e["minutes"] for e in ev if e["minutes"] is not None)
            pm = a["planned_minutes"] or None
            row = OrderedDict([("asset", asset), ("cell", a["cell"]), ("planned_minutes", intish(pm) if pm else None),
                               ("downtime_minutes", intish(down) if self.t("downtime") else None), ("availability", None), ("performance", None),
                               ("quality", None), ("oee", None), ("why_not", [])])
            if not mine:
                row["why_not"].append("这台没有产量记录")
            if self.t("downtime") is None:
                row["why_not"].append("没有停机记录，时间稼动率不算")
            elif pm is None:
                row["why_not"].append("没有计划生产时间")
            elif held:
                row["why_not"].append("停机分钟不可信或还没结束（%s）" % "、".join(
                    "%s %s" % (e["start_local"], "/".join(e["flags"])) for e in held))
            elif down > pm:
                row["why_not"].append("算在这一天的停机（%s 分钟）超过了计划生产时间（%s 分钟）："
                                      "有一次停机跨过了这一天，时间稼动率不算" % (intish(down), intish(pm)))
            else:
                row["availability"] = round((pm - down) / pm, 4)
            counted = [x for x in mine if not x["held_out"]]
            if mine and len(counted) < len(mine):
                row["why_not"].append("重复、对不上工单或数量读不出的行没进合计")
            if incomplete and mine:
                row["why_not"].append("产量记录缺一个班：良率和性能稼动率不算")
            elif counted and all(x["scrap_recorded"] for x in counted) and not any(x["held_out"] for x in mine):
                g = sum(x["good"] or 0 for x in counted)
                s = sum(x["scrap"] or 0 for x in counted)
                rw = sum(x["rework"] or 0 for x in counted) if any(x["rework"] is not None for x in counted) else 0
                if g + s + rw:
                    row["quality"] = round(g / (g + s + rw), 4)
            elif counted and not all(x["scrap_recorded"] for x in counted):
                row["why_not"].append("报废没记（是没记，不是 0）")
            if row["availability"] is not None and counted and not any(x["held_out"] for x in mine) and not incomplete:
                ideal = 0.0
                ok = True
                for x in counted:
                    k = (x["part"], a["work_center"])
                    if k not in self.ideal or x["unit_conflict"]:
                        ok = False
                        break
                    ideal += self.ideal[k] * ((x["good"] or 0) + (x["scrap"] or 0))
                run = pm - down
                if ok and run > 0:
                    row["performance"] = round(ideal / run, 4)
                elif not ok:
                    row["why_not"].append("性能稼动率算不出：" + (
                        "没有工艺路线，也就没有标准节拍" if not self.ideal else
                        "这个料号和工作中心没有标准节拍，或者单位冲突"))
            if None not in (row["availability"], row["performance"], row["quality"]):
                row["oee"] = round(row["availability"] * row["performance"] * row["quality"], 4)
            oee_rows.append(row)
        # Site roll-up: time-weighted availability, ideal/run performance, pooled quality, over assets with each.
        reported = {x["asset"] for x in outs}   # oee.md: an asset with no output is unreported, and out of the average
        av = [r for r in oee_rows if r["availability"] is not None and r["asset"] in reported]
        site_av = round(sum(r["planned_minutes"] - r["downtime_minutes"] for r in av) / sum(r["planned_minutes"] for r in av), 4) if av else None
        pf = [r for r in oee_rows if r["performance"] is not None]
        site_pf = round(sum(r["performance"] * (r["planned_minutes"] - r["downtime_minutes"]) for r in pf) /
                        sum(r["planned_minutes"] - r["downtime_minutes"] for r in pf), 4) if pf else None
        q = [r for r in oee_rows if r["quality"] is not None]
        site_q = None
        if q:
            gs = ts = 0.0
            for r in q:
                mine = [x for x in outs if x["asset"] == r["asset"] and not x["held_out"]]
                gs += sum(x["good"] or 0 for x in mine)
                ts += sum((x["good"] or 0) + (x["scrap"] or 0) + (x["rework"] or 0) for x in mine)
            site_q = round(gs / ts, 4) if ts else None
        same = [r["asset"] for r in av] == [r["asset"] for r in pf] == [r["asset"] for r in q]
        site_oee = round(site_av * site_pf * site_q, 4) if same and None not in (site_av, site_pf, site_q) else None
        excluded = ["%s (%s)" % (r["asset"], "; ".join(r["why_not"])) for r in oee_rows if r["why_not"]]
        if not same and None not in (site_av, site_pf, site_q):
            excluded.append("site composite (the three components rest on different assets)")
        # Scrap and cost.
        scrap_parts = OrderedDict()
        unpriced = []
        for x in outs:
            if x["held_out"]:
                continue
            s = scrap_parts.setdefault(x["part"], OrderedDict([("part", x["part"]), ("scrap", 0.0), ("unit", x["unit"]),
                                                               ("recorded", True), ("unit_conflict", False), ("scrap_usd", None)]))
            if not x["scrap_recorded"]:
                s["recorded"] = False
                continue
            s["scrap"] += x["scrap"] or 0
            s["unit_conflict"] = s["unit_conflict"] or x["unit_conflict"]
        priced_total = 0.0
        cost_col = items_col(self.t("items"), "std_cost")
        for part, s in scrap_parts.items():
            cost = num(self.master.get(part, {}).get(cost_col, "")) if cost_col and part else None
            s["scrap"] = intish(s["scrap"]) if s["recorded"] else None
            if incomplete:   # a shift is missing: the day's scrap is unknown, not what the rows seen add up to
                s["scrap"] = None
                unpriced.append("%s 的报废：这一天数据不全（产量记录缺一个班）" % part)
            elif not s["recorded"]:
                unpriced.append("%s 的报废：产量记录里没记（是没记，不是 0）" % part)
            elif s["unit_conflict"]:
                unpriced.append("%s 的报废：单位冲突，产量记录按 %s，基准按 %s" % (part, s["unit"], self.unit_of(part)))
            elif cost_col is None:
                unpriced.append("%s 的报废：看不到标准成本这一列（对你隐藏，或者没导出）" % part)
            elif cost is None:
                unpriced.append("%s 的报废：没有登记标准成本" % part)
            else:
                s["scrap_usd"] = round(s["scrap"] * cost, 2)
                priced_total += s["scrap_usd"]
        any_priced = any(s["scrap_usd"] is not None for s in scrap_parts.values())
        for s in scrap_parts.values():
            s["share_of_priced"] = round(100.0 * s["scrap_usd"] / priced_total, 1) if s["scrap_usd"] is not None and priced_total else None
        held_out_scrap = [x for x in outs if x["held_out"]]
        if held_out_scrap:
            unpriced.append("没进合计的行（%s）：重复、对不上工单或数量读不出，都没算" % "、".join(
                sorted({x["work_order"] for x in held_out_scrap})))
        trusted = [e for e in evs if e["minutes"] is not None and not e["blocked"]]
        untrusted = [e for e in evs if e["minutes"] is None and not e["blocked"]]
        # Only ongoing or held-out stops that day: no minutes to add up, so the total is unknown, not 0.
        down_total = sum(e["minutes"] for e in trusted) if trusted or not untrusted else None
        down_usd = round(down_total / 60.0 * rate, 2) if rate is not None and down_total is not None else None
        if rate is None:
            unpriced.insert(0, "全部停机：没有每小时停机成本（没设 MFG_DOWNTIME_COST_PER_HOUR，工厂的费率文件里也没有）")
        rework_col = self.t("output") is not None and self.t("output").has("qty_rework")
        return OrderedDict([
            ("day", d), ("parts", parts), ("planned_qty", {k: intish(v) for k, v in planned_qty.items()}),
            ("actual_qty", {k: intish(v) for k, v in actual_qty.items()}),
            ("output_provisional", any(a["provisional"] for a in parts.values())),
            ("oee_by_asset", oee_rows), ("availability", site_av), ("performance", site_pf), ("quality", site_q),
            ("oee", site_oee), ("oee_excluded", excluded),
            ("quality_convention", "good ÷ (good + scrap + rework), first-pass yield" if rework_col else
             "good ÷ (good + scrap); no rework column, so first-pass yield could not be applied"),
            ("scrap", list(scrap_parts.values())), ("scrap_priced_usd", round(priced_total, 2) if any_priced else None),
            ("downtime_usd", down_usd), ("rate_source", rate_source), ("unpriced", unpriced),
            ("downtime_minutes", intish(down_total) if self.t("downtime") and down_total is not None else None),
            ("events", len([e for e in evs if not e["blocked"]]) if self.t("downtime") else None),
            ("open_outages", sum(1 for e in evs if "ongoing" in e["flags"])),
            ("stops", [OrderedDict([("asset", e["asset"]), ("cell", self.cell_of(e["asset"])), ("start", e["start_local"]),
                                    ("minutes", intish(e["minutes"])), ("stated_minutes", intish(e["stated_minutes"])),
                                    ("code", e["code"]), ("text", e["text"]), ("flags", e["flags"]),
                                    ("source_ref", e["ref"])]) for e in
                       sorted(evs, key=lambda e: e["start"] or self.run_time)]),
        ])

    def cell_of(self, asset):
        assets = self.t("assets")
        if assets and assets.has("location"):
            for r in assets.rows:
                if assets.get(r, "asset_id").strip() == asset:
                    return assets.get(r, "location").strip()
        for x in self.plan_rows:
            if x["asset"] == asset and x["cell"]:
                return x["cell"]
        return None

    # -- class 6, class 7 and the remaining integrity flags ------------------------
    def classes(self):
        out, wos = self.t("output"), self.t("work_orders")
        problems = self.problems
        checked = []
        produced = {x["part"] for x in self.out_rows}
        planned = {x["part"] for x in self.plan_rows}
        for part in self.master:
            if part not in produced and part not in planned:
                checked.append(OrderedDict([("record", part), ("type", "part"),
                                            ("line", "在料号主数据里，这段时间没排计划也没生产"),
                                            ("source_refs", refs_of(self.t("items"), [self.master[part]]) if self.t("items") else [])]))
        assets = self.t("assets")
        active_assets = {x["asset"] for x in self.out_rows if x["asset"]} | {x["asset"] for x in self.plan_rows if x["asset"]}
        if assets:
            for r in assets.rows:
                a = assets.get(r, "asset_id").strip()
                if a not in active_assets:
                    checked.append(OrderedDict([("record", a), ("type", "asset"),
                                                ("line", "在设备台账里，计划和产量记录里都没有它"),
                                                ("source_refs", refs_of(assets, [r]))]))
        # Closed work orders with no output: one-sided, unless another source contradicts it.
        self.contradicted = []
        if wos and out:
            produced_wos = {x["work_order"] for x in self.out_rows}
            evidence = defaultdict(list)
            for role in ("ncrs", "inspection"):
                tb = self.t(role)
                if tb and tb.has("work_order"):
                    for r in tb.rows:
                        ref = tb.get(r, "ncr_id") if role == "ncrs" else "inspection rows"
                        evidence[tb.get(r, "work_order").strip()].append("%s %s" % (tb.name, ref))
            for wo, r in self.WO.items():
                st = wos.get(r, "status").strip().lower()
                if wo in produced_wos or st not in DONE_STATUSES:
                    continue
                ev = sorted(set(evidence.get(wo, [])))
                if ev:
                    c = OrderedDict([("record", wo), ("type", "production work order"), ("contradicted_by", ev),
                                     ("line", "已结单但没有产量记录，%s 里却有它" % "、".join(ev)),
                                     ("source_refs", refs_of(wos, [r]))])
                    self.contradicted.append(c)
                    problems.append(OrderedDict([("class", 6), ("name", "One-sided, contradicted"), ("key", wo),
                                                 ("what", "%s 已结单、没有产量记录，但 %s 里有它" % (wo, "、".join(ev))),
                                                 ("rows", 1), ("contradicted_by", ev), ("source_refs", c["source_refs"]),
                                                 ("fix", "不自动处理：这张工单做过，把它的产量找出来。")]))
                else:
                    checked.append(OrderedDict([("record", wo), ("type", "production work order"),
                                                ("line", "工单系统里已结单，这段时间没有产量记录"),
                                                ("source_refs", refs_of(wos, [r]))]))
        # Class 2-5 rows for the numbered table, one block per verbatim spelling.
        names = {2: "Format drift", 3: "Leading-zero loss", 4: "Revision suffix", 5: "Case and whitespace"}
        for e in self.norm_log.values():
            if e["class"] in names:
                problems.append(OrderedDict([("class", e["class"]), ("name", names[e["class"]]), ("key", e["verbatim"]),
                                             ("what", "%s 里写成 %r，料号主数据里是 %s" % (e["source"], e["verbatim"], e["canonical"])),
                                             ("verbatim", e["verbatim"]), ("canonical", e["canonical"]), ("status", e["status"]),
                                             ("rows", e["rows"]), ("source_refs", e["source_refs"]),
                                             ("fix", "待确认：把 %r 读成 %s。确认之前这几行的数先标待确认。" % (
                                                 e["verbatim"], e["canonical"]))]))
        for e in self.unmatched_parts.values():
            problems.append(OrderedDict([("class", 1), ("name", "Orphan record"), ("key", e["verbatim"]),
                                         ("what", "%s 里的料号 %r 在料号主数据里对不上（%s）" % (e["source"], e["verbatim"], e["why"])),
                                         ("rows", e["rows"]), ("source_refs", e["source_refs"]), ("fix", "不自动处理。")]))
        # Class 7: activity rows outside the overlapping window.
        c7 = []
        if self.window:
            lo, hi = self.window
            for role, col in (("output", "day"), ("plan", "day")):
                rows = self.out_rows if role == "output" else self.plan_rows
                n = sum(1 for x in rows if x[col] and not (str(lo) <= x[col] <= str(hi)))
                if n:
                    c7.append("%s有一些行的日期在 %s 到 %s 之外" % (ROLE_ZH[role], lo, hi))
            n = sum(1 for e in self.events if e["day"] and not (str(lo) <= e["day"] <= str(hi)))
            if n:
                c7.append("停机记录有一些行的日期在 %s 到 %s 之外" % (lo, hi))
        # NCR integrity.
        ncrs = self.t("ncrs")
        first_out = {}
        for x in self.out_rows:
            if x["day"]:
                first_out[x["work_order"]] = min(first_out.get(x["work_order"], x["day"]), x["day"])
        self.ncr_flags = []
        if ncrs:
            for r in ncrs.rows:
                wo = ncrs.get(r, "work_order").strip()
                erp = self.WO.get(wo)
                flags = []
                if erp and r.get("_part") and erp.get("_part") and r["_part"] != erp["_part"]:
                    flags.append("ncr_part_differs: NCR says %s, the ERP holds %s for %s" % (r["_part_verbatim"], erp["_part"], wo))
                fd = parse_ts(ncrs.get(r, "found_at"), self.tz)
                if fd and wo in first_out and str(fd.date()) < first_out[wo]:
                    flags.append("ncr_dated_before_wo: found %s, before %s's first output on %s" % (fd.date(), wo, first_out[wo]))
                if flags:
                    self.ncr_flags.append(OrderedDict([("ncr", ncrs.get(r, "ncr_id")), ("work_order", wo), ("flags", flags),
                                                       ("source_refs", refs_of(ncrs, [r]))]))
        # Terse maintenance close-out notes.
        maint = self.t("maintenance")
        terse = []
        if maint and maint.has("close_out_note"):
            for r in maint.rows:
                if maint.get(r, "close_out_note").strip().lower() in TERSE_NOTES:
                    terse.append(OrderedDict([("maintenance_wo", maint.get(r, "maintenance_wo")), ("asset", maint.get(r, "asset_id")),
                                              ("note", maint.get(r, "close_out_note")), ("source_refs", refs_of(maint, [r]))]))
        dt_flags = [OrderedDict([("asset", e["asset"]), ("start", e["start_local"]), ("end", e["end_local"]),
                                 ("stated_minutes", intish(e["stated_minutes"])), ("flags", e["flags"]),
                                 ("source_refs", [e["ref"]] if e.get("ref") else [])])
                    for e in self.events if set(e["flags"]) & {"end_before_start", "duration_mismatch"}]
        # Number the table: classes 1-5 and 8, contradicted one-sided records, and unit conflicts, which the
        # Operations page has always listed among its problems.
        order = {1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 8: 8, 6: 6, "units": 9}
        numbered = [x for x in problems if x["class"] in order]
        numbered.sort(key=lambda x: (order[x["class"]], str(x["key"])))
        for n, x in enumerate(numbered, 1):
            x["n"] = n
            self.F.add("problem.%d.what" % n, "Data problem %d, as described" % n, x["what"], "this run", "class %s %s" % (x["class"], x["key"]))
        self.F.add("problems.count", "Data problems (classes 1-5, 8, contradicted one-sided and unit conflicts), numbered table count",
                   len(numbered), "this run", "; ".join("class %s %s" % (x["class"], x["key"]) for x in numbered))
        self.F.add("checked.count", "Checked, nothing wrong (class 6), outside the count", len(checked), "this run",
                   "; ".join(c["record"] for c in checked))
        mismatched = [x for x in numbered if x["class"] in (1, 2, 3, 4, 5, 8)]
        self.F.add("mismatched.count", "Mismatched records: classes 1-5 and 8", len(mismatched), "this run",
                   "; ".join("class %s %s" % (x["class"], x["key"]) for x in mismatched))
        by_class = Counter(x["class"] for x in numbered)
        for c, n in sorted(by_class.items(), key=lambda kv: str(kv[0])):
            self.F.add("problems.class%s" % c, "Data problems, class %s" % c, n, "this run", "class == %s" % c)
        self.check(sum(by_class.values()) == len(numbered), "data problems by class sum to the table count")
        self.F.add("integrity.dt_flags", "Downtime rows held out for end_before_start or duration_mismatch", len(dt_flags),
                   "downtime export", "; ".join("%s %s" % (x["asset"], x["start"]) for x in dt_flags))
        self.F.add("integrity.ncr", "NCRs whose part or date disagrees with their work order", len(self.ncr_flags),
                   "NCR export vs ERP and MES", "; ".join(x["ncr"] for x in self.ncr_flags))
        self.F.add("integrity.terse", "Maintenance close-out notes that say nothing", len(terse), "maintenance export",
                   "close_out_note in ('Fixed.', 'Done', ...)")
        self.F.add("integrity.blank_lot", "MES rows with a blank lot number", len(self.integrity["blank_lot"]), "MES export",
                   "lot_number == ''")
        pending = [e for e in self.norm_log.values() if e["status"] != "approved"]
        self.F.add("decide.count", "Decisions waiting on someone (pending normalizations, unit conflicts, duplicate output rows)",
                   len(pending) + len(self.unit_conflicts) + len(self.dup_list), "this run",
                   "%d pending normalizations + %d unit conflicts + %d duplicate keys" % (
                       len(pending), len(self.unit_conflicts), len(self.dup_list)))
        self.model["data_problems"] = OrderedDict([
            ("numbered", numbered), ("count", len(numbered)),
            ("mismatched", [x for x in numbered if x["class"] in (1, 2, 3, 4, 5, 8)]), ("duplicates", self.dup_list),
            ("waiting_on_decision", OrderedDict([
                ("unit_conflicts", self.unit_conflicts),
                ("normalizations", [e for e in self.norm_log.values() if e["status"] != "approved"]),
                ("provisional_rows", sum(e["rows"] for e in self.norm_log.values() if e["status"] != "approved")),
                ("ncr_keys", self.ncr_flags)])),
            ("class7", c7), ("checked_nothing_wrong", checked), ("contradicted", self.contradicted),
            ("integrity", OrderedDict([
                ("downtime_duration_conflicts", dt_flags),
                ("blank_lots", [OrderedDict([("work_order", x["work_order"]), ("day", x["day"]), ("source_refs", [x["ref"]] if x["ref"] else [])])
                                for x in self.integrity["blank_lot"]]),
                ("mes_part_differs", [OrderedDict([("work_order", x["work_order"]), ("mes_part", x["part_verbatim"]),
                                                   ("source_refs", [x["ref"]] if x["ref"] else [])])
                                      for x in self.integrity["mes_part_differs"]]),
                ("terse_close_out_notes", terse), ("shared_lots", self.shared_lots)])),
        ])

    # -- exceptions -------------------------------------------------------------
    def exceptions(self):
        wos, ncrs, maint = self.t("work_orders"), self.t("ncrs"), self.t("maintenance")
        d = str(self.day) if self.day else None
        exc = []
        so_link = wos is not None and wos.has("sales_order")
        good_by_wo = defaultdict(float)
        unclear = set()
        for x in self.out_rows:
            if x["held_out"]:
                unclear.add(x["work_order"])
                continue
            if x["unit_conflict"]:
                unclear.add(x["work_order"])
            good_by_wo[x["work_order"]] += x["good"] or 0
        late, cannot = [], []
        if wos and d:
            for wo, r in self.WO.items():
                if wos.get(r, "status").strip().lower() in CLOSED_STATUSES:
                    continue
                due = parse_day(wos.get(r, "due_date"))
                if not due or str(due) > d:
                    continue
                # The order is counted in another unit than the item master's: output cannot be set against it.
                wo_unit = wos.get(r, "uom").strip() if wos.has("uom") else ""
                item_unit = self.unit_of(r.get("_part"))
                if wo in unclear or (wo_unit and item_unit and wo_unit.lower() != str(item_unit).strip().lower()):
                    cannot.append(OrderedDict([("work_order", wo), ("source_refs", refs_of(wos, [r]))]))
                    continue
                g = good_by_wo.get(wo, 0.0)
                q = num(wos.get(r, "qty_ordered")) or 0
                if g < q:
                    late.append(OrderedDict([("work_order", wo), ("part", r.get("_part")), ("ordered", intish(q)),
                                             ("good", intish(g)), ("due", str(due)), ("source_refs", refs_of(wos, [r]))]))
        for x in late:
            self.F.add("exc.late.%s" % x["work_order"], "Good / ordered, %s" % x["work_order"], "%s / %s" % (x["good"], x["ordered"]),
                       "ERP vs MES", "due %s" % x["due"])
            self.F.add("exc.late.%s.days_late" % x["work_order"], "Days late, %s" % x["work_order"],
                       (date.fromisoformat(d) - date.fromisoformat(x["due"])).days, "ERP",
                       "production day %s minus due date %s" % (d, x["due"]), unit="days")
            exc.append(OrderedDict([("kind", "late_job"), ("ref", x["work_order"]), ("detail", x), ("source_refs", x["source_refs"]),
                                    ("commitment_impact", None if so_link else "not traceable: no work order to sales order link in the ERP")]))
        self.F.add("exc.late", "Open work orders due on or before %s with good output short of ordered" % d, len(late),
                   "ERP vs MES", "; ".join("%s %s/%s due %s" % (x["work_order"], x["good"], x["ordered"], x["due"]) for x in late))
        self.F.add("exc.late_undeterminable", "Open work orders due on or before %s whose completion cannot be judged" % d,
                   len(cannot), "ERP vs MES", "unit conflict or held-out rows: " + ", ".join(x["work_order"] for x in cannot))
        # Machines down: ongoing at the window close.
        for e in self.events:
            if "ongoing" in e["flags"]:
                exc.append(OrderedDict([("kind", "machine_down"), ("ref", e["asset"]),
                                        ("detail", OrderedDict([("down_since", e["start_local"]), ("minutes", None),
                                                                ("code", e["code"]), ("text", e["text"])])),
                                        ("source_refs", [e["ref"]] if e["ref"] else []),
                                        ("commitment_impact", None if so_link else "not traceable: no work order to sales order link in the ERP")]))
        # Quality holds: open NCRs tied to a customer.
        if ncrs:
            for r in ncrs.rows:
                st = ncrs.get(r, "status").strip().lower() if ncrs.has("status") else "open"
                cust = ncrs.get(r, "customer").strip() if ncrs.has("customer") else ""
                if st == "open" and cust:
                    exc.append(OrderedDict([("kind", "quality_hold"), ("ref", ncrs.get(r, "ncr_id")),
                                            ("detail", OrderedDict([("customer", cust), ("work_order", ncrs.get(r, "work_order")),
                                                                    ("part", r.get("_part")), ("lot", ncrs.get(r, "lot_number"))])),
                                            ("source_refs", refs_of(ncrs, [r])), ("commitment_impact", None)]))
        for c in self.contradicted:
            exc.append(OrderedDict([("kind", "one_sided_contradicted"), ("ref", c["record"]), ("detail", c),
                                    ("source_refs", c["source_refs"]), ("commitment_impact", None)]))
        # One row per stop still open at the window close: its minutes are not known until it ends.
        for n, x in enumerate([x for x in exc if x["kind"] == "machine_down"], 1):
            self.F.add("down.%d.minutes" % n, "Minutes of the stop still open on %s since %s" % (x["ref"], x["detail"]["down_since"]),
                       None, "downtime export", "no end time; not known until the stop ends", unit="min")
        self.F.add("exc.count", "Exceptions (late jobs, machines down, quality holds, contradicted one-sided)", len(exc),
                   "this run", ", ".join("%s %s" % (x["kind"], x["ref"]) for x in exc))
        # Maintenance history per asset. No maintenance table means the history is unknown (null), never "none".
        hist = None
        if maint:
            hist = OrderedDict()
            lo = (self.day - timedelta(days=LOOKBACK_DAYS)) if self.day else None
            for r in maint.rows:
                a = maint.get(r, "asset_id").strip()
                od = parse_day(maint.get(r, "opened_date"))
                if lo and od and od < lo:
                    continue
                h = hist.setdefault(a, OrderedDict([("records", 0), ("corrective", 0), ("seizure", []), ("notes", []),
                                                    ("source_refs", [])]))
                h["records"] += 1
                h["source_refs"] += refs_of(maint, [r])
                typ = maint.get(r, "type").strip().lower() if maint.has("type") else ""
                note = maint.get(r, "close_out_note") if maint.has("close_out_note") else ""
                if typ in CORRECTIVE_TYPES:
                    h["corrective"] += 1
                if any(w in note.lower() for w in SEIZURE_WORDS):
                    h["seizure"].append(OrderedDict([("maintenance_wo", maint.get(r, "maintenance_wo")), ("date", str(od)), ("note", note),
                                                     ("source_ref", ref_of(maint, r))]))
                h["notes"].append(OrderedDict([("maintenance_wo", maint.get(r, "maintenance_wo")), ("date", str(od)),
                                               ("type", typ), ("note", note), ("source_ref", ref_of(maint, r))]))
            for a, h in hist.items():
                h["repeat_failure"] = h["corrective"] >= 2
        f = self.F
        assets_t = self.t("assets")
        names = [assets_t.get(r, "asset_id").strip() for r in assets_t.rows] if assets_t else []
        names += [a for a in (hist or {}) if a not in names]
        why = "maintenance export; opened within %d days before the day" % LOOKBACK_DAYS
        f.add("maint.records", "Maintenance records, all assets", sum(h["records"] for h in hist.values()) if hist is not None else None,
              "maintenance export", why)
        f.add("maint.corrective", "Breakdown (corrective) maintenance records, all assets",
              sum(h["corrective"] for h in hist.values()) if hist is not None else None, "maintenance export", why)
        for a in names:
            h = (hist or {}).get(a) if hist is not None else None
            f.add("maint.%s.records" % a, "Maintenance records, %s" % a, (h["records"] if h else 0) if hist is not None else None,
                  "maintenance export", why + "; asset_id == %r" % a)
            f.add("maint.%s.corrective" % a, "Breakdown (corrective) maintenance records, %s" % a,
                  (h["corrective"] if h else 0) if hist is not None else None, "maintenance export", why + "; asset_id == %r" % a)
        self.model["exceptions"] = OrderedDict([("items", exc), ("late_jobs", late), ("late_undeterminable", cannot),
                                                ("so_link", so_link), ("maintenance_history", hist)])

    # -- breakdown-diagnosis records -------------------------------------------
    def fold_diagnoses(self):
        blocked, flagged, matched, assessed = [], [], [], set()
        for rec in getattr(self, "diagnoses", []):
            if rec.get("source_system") not in (None, "breakdown_diagnosis"):
                continue
            s = parse_ts(rec.get("started_at") or "", self.tz)
            e = parse_ts(rec.get("ended_at") or "", self.tz)
            sf = rec.get("safety_flagged")
            if sf is not None and not isinstance(sf, bool):   # True, yes, 1, or a trailing comment; anything else is unknown
                sf = {"true": True, "yes": True, "y": True, "1": True, "false": False, "no": False, "n": False, "0": False}.get(
                    str(sf).split("#")[0].strip().strip("'\"").lower())
            item = OrderedDict([("file", rec.get("_file")), ("asset", rec.get("asset_id")), ("start", local_str(s)),
                                ("end", local_str(e)), ("duration_minutes", rec.get("duration_minutes")),
                                ("reason_code", rec.get("reason_code")), ("reason_text", rec.get("reason_text")),
                                ("leading_cause", rec.get("leading_cause")), ("diagnosis_state", rec.get("diagnosis_state")),
                                ("technician_step", rec.get("technician_step")),
                                ("safety_flagged", sf), ("safety_reason", rec.get("safety_reason"))])
            if sf is None:
                item["why"] = "safety status missing on a diagnosis record - not ranked until confirmed"
                blocked.append(item)
                continue
            assessed.add(str(rec.get("asset_id")))
            if sf is True:
                flagged.append(item)
            # A flagged record (true or false) joins the log as a row, untransformed.
            stated = num(rec.get("duration_minutes") or "")
            mins = stated if (s and e and stated is not None and
                              abs(stated - (e.astimezone(timezone.utc) - s.astimezone(timezone.utc)).total_seconds() / 60) <= 1) else None
            code = rec.get("reason_code") or ""
            # The same stoppage as an MES row (same asset, start within the same shift) is counted once.
            same = [m for m in self.events if s and m["start"] and "source" not in m and "diagnosis" not in m
                    and m["asset"] == rec.get("asset_id") and abs((m["start"] - s).total_seconds()) <= 8 * 3600]
            if same:
                m = min(same, key=lambda m: abs((m["start"] - s).total_seconds()))
                m["diagnosis"] = rec.get("_file")
                item["matched_mes_row"] = m["start_local"]
                matched.append(item)
                continue
            self.events.append(OrderedDict([
                ("i", "diag:%s" % rec.get("_file")), ("ref", None), ("asset", rec.get("asset_id")), ("start", s), ("end", e),
                ("start_local", local_str(s)), ("end_local", local_str(e)), ("day", str(self.prod_day_of(s)) if s else None),
                ("stated_minutes", stated), ("minutes", mins),
                ("flags", ["ongoing"] if s and not e else ([] if mins is not None else ["duration_mismatch"])),
                ("code", (code or "(blank)") if self.reason_known else None),
                ("uncoded", self.reason_known and code.lower() in UNCODED_REASONS),
                ("text", rec.get("reason_text") or ""), ("blocked", None), ("source", "breakdown_diagnosis")]))
        self.model["diagnoses"] = OrderedDict([("blocked_safety_unknown", blocked), ("safety_flagged", flagged),
                                               ("matched_to_mes_row", matched),
                                               ("assets_with_diagnosis", sorted(assessed))])
        self.F.add("diag.blocked", "Diagnosis records blocked, safety status unknown", len(blocked), "breakdown-diagnosis records",
                   "safety_flagged absent")

    # -- week over week -------------------------------------------------------
    def week_over_week(self):
        if not self.day:
            self.model["week_over_week"] = None
            return
        def window(a, b):
            ds = [str(self.day - timedelta(days=i)) for i in range(a, b)]
            recs = [self.perday[x] for x in ds if x in self.perday]
            cmp_plan = sum(p["planned"] for r in recs for p in r["parts"].values() if p["status"] == "comparable")
            cmp_good = sum(p["good"] for r in recs for p in r["parts"].values() if p["status"] == "comparable")
            av = [r["availability"] for r in recs if r["availability"] is not None]
            q = [r["quality"] for r in recs if r["quality"] is not None]
            dm = [r["downtime_minutes"] for r in recs if r["downtime_minutes"] is not None]   # unknown days are not 0
            priced = [r for r in recs if r["scrap_priced_usd"] is not None]
            return OrderedDict([("from", ds[-1]), ("to", ds[0]), ("days", len(recs)),
                                ("days_incomplete", [r["day"] for r in recs if r["day"] in self.partial_shifts]),
                                ("scrap_days", len(priced)),
                                ("output_vs_plan_pct", round(100.0 * cmp_good / cmp_plan, 1) if cmp_plan else None),
                                ("availability", round(sum(av) / len(av), 4) if av else None), ("availability_days", len(av)),
                                ("quality", round(sum(q) / len(q), 4) if q else None), ("quality_days", len(q)),
                                ("downtime_minutes", intish(sum(dm)) if dm and self.t("downtime") else None),
                                ("scrap_usd", round(sum(r["scrap_priced_usd"] for r in recs if r["scrap_priced_usd"] is not None), 2)
                                 if any(r["scrap_priced_usd"] is not None for r in recs) else None)])
        this, prev = window(0, 7), window(7, 14)
        self.model["week_over_week"] = OrderedDict([("basis", "per-day figures computed this run from the exports"),
                                                    ("this_week", this), ("last_week", prev),
                                                    ("skip", prev["days"] == 0)])
        for lab, w in (("this", this), ("prev", prev)):
            for k in ("days", "output_vs_plan_pct", "availability", "quality", "downtime_minutes", "scrap_usd", "scrap_days"):
                self.F.add("wow.%s.%s" % (lab, k), "Week over week, %s week %s..%s: %s" % (lab, w["from"], w["to"], k), w[k],
                           "per-day figures, this run", "%s to %s; days with no value are left out, not counted as 0" % (w["from"], w["to"]))
            self.F.add("wow.%s.days_incomplete" % lab, "Week over week, %s week %s..%s: days with a shift missing" % (lab, w["from"], w["to"]),
                       len(w["days_incomplete"]), "MES export", "left out of output and scrap; " + (", ".join(w["days_incomplete"]) or "none"))

    # -- period roll-ups: every Day, Week and Month-to-date figure ---------------
    def rollup(self, days, label, period):
        """Sum per-day figures over a period. Every value lands in the figures tab."""
        recs = [self.perday[d] for d in days if d in self.perday]
        parts = OrderedDict()
        for r in recs:
            for part, a in r["parts"].items():
                t = parts.setdefault(part, OrderedDict([
                    ("part", part), ("planned", 0), ("good", 0), ("days_compared", 0), ("days_under_plan", 0),
                    ("days_held_out", []), ("days_incomplete", []), ("unit_conflict", False), ("provisional", False),
                    ("q_good", 0), ("q_total", 0),
                    ("plan_spellings", set()), ("mes_spellings", set()), ("units", set()), ("item_unit", a["item_unit"])]))
                t["provisional"] = t["provisional"] or a["provisional"]
                t["plan_spellings"].update(a["plan_spellings"])
                t["mes_spellings"].update(a["mes_spellings"])
                t["units"].update(a["units"])
                t["unit_conflict"] = t["unit_conflict"] or a["unit_conflict"]
                if r["day"] in self.partial_shifts:   # a shift is missing from the MES output: the day is in no total
                    t["days_incomplete"].append(r["day"])
                elif a["status"] == "held out":
                    t["days_held_out"].append(r["day"])
                elif a["unit_conflict"]:
                    t["planned"] += a["planned"] or 0
                    t["good"] += a["good"] or 0
                elif a["status"] == "comparable":
                    t["planned"] += a["planned"]
                    t["good"] += a["good"]
                    t["days_compared"] += 1
                    t["days_under_plan"] += 1 if a["under_plan"] else 0
        # Quality by part, over days whose scrap was recorded and whose output was not held out.
        for r in recs:
            for x in r["scrap"]:
                a = r["parts"].get(x["part"])
                if x["part"] in parts and x["scrap"] is not None and a and a["status"] != "held out" and a["good"] is not None:
                    parts[x["part"]]["q_good"] += a["good"]
                    parts[x["part"]]["q_total"] += a["good"] + x["scrap"] + sum(
                        o["rework"] or 0 for o in self.out_rows if o["day"] == r["day"] and o["part"] == x["part"] and not o["held_out"])
        for part, t in parts.items():
            for k in ("plan_spellings", "mes_spellings", "units"):
                t[k] = sorted(t[k])
            t["quality"] = round(t["q_good"] / t["q_total"], 4) if t["q_total"] else None
            del t["q_good"], t["q_total"]
            if t["unit_conflict"]:
                t["status"] = "not comparable, unit conflict"
                t["planned"], t["good"] = intish(t["planned"]), intish(t["good"])
                t["variance"] = t["variance_pct"] = t["completion_pct"] = None
            elif not t["days_compared"]:
                t["status"] = "no comparable day"
                t["planned"] = t["good"] = t["variance"] = t["variance_pct"] = t["completion_pct"] = None
            else:
                t["status"] = "comparable"
                t["variance"] = intish(t["good"] - t["planned"])
                t["variance_pct"] = round(100.0 * (t["good"] - t["planned"]) / t["planned"], 1) if t["planned"] else None
                t["completion_pct"] = round(100.0 * t["good"] / t["planned"], 1) if t["planned"] else None
                t["planned"], t["good"] = intish(t["planned"]), intish(t["good"])
        scrap = OrderedDict()
        for r in recs:
            if r["day"] in self.partial_shifts:   # a shift is missing: that day's scrap is unknown and is in no total
                continue
            for x in r["scrap"]:
                s_ = scrap.setdefault(x["part"], OrderedDict([("part", x["part"]), ("scrap", 0), ("scrap_usd", 0.0), ("unit", x["unit"]),
                                                              ("days_not_recorded", 0), ("unit_conflict", False), ("priced", True)]))
                if x["scrap"] is None:
                    s_["days_not_recorded"] += 1
                else:
                    s_["scrap"] += x["scrap"]
                s_["unit_conflict"] = s_["unit_conflict"] or x["unit_conflict"]
                if x["scrap_usd"] is None:
                    s_["priced"] = False
                else:
                    s_["scrap_usd"] += x["scrap_usd"]
        for s_ in scrap.values():
            if s_["days_not_recorded"] and not s_["scrap"]:
                s_["scrap"] = None
            s_["scrap"] = intish(s_["scrap"]) if s_["scrap"] is not None else None
            s_["scrap_usd"] = round(s_["scrap_usd"], 2) if s_["priced"] and s_["scrap"] is not None else None
        priced = round(sum(s_["scrap_usd"] for s_ in scrap.values() if s_["scrap_usd"] is not None), 2) \
            if any(s_["scrap_usd"] is not None for s_ in scrap.values()) else None
        for s_ in scrap.values():
            s_["share_of_priced"] = round(100.0 * s_["scrap_usd"] / priced, 1) if s_["scrap_usd"] is not None and priced else None
        held = [h for r in recs for a in r["parts"].values() for h in a["held_out_rows"]]
        comp = [t for t in parts.values() if t["status"] == "comparable"]
        summ = OrderedDict([
            ("comparable_parts", len(comp)),
            ("max_abs_variance_pct", max((abs(t["variance_pct"]) for t in comp if t["variance_pct"] is not None), default=None)),
            ("all_under", bool(comp) and all(t["variance"] < 0 for t in comp)),
            ("all_over", bool(comp) and all(t["variance"] > 0 for t in comp)),
            ("days_under", [OrderedDict([("part", t["part"]), ("under", t["days_under_plan"]), ("of", t["days_compared"])]) for t in comp]),
            ("provisional", [OrderedDict([("part", t["part"]), ("held_out_days", t["days_held_out"])]) for t in parts.values() if t["provisional"]]),
            ("held_out_parts", [OrderedDict([("part", t["part"]), ("days", t["days_held_out"])]) for t in parts.values() if t["days_held_out"]]),
            ("not_comparable", [OrderedDict([("part", t["part"]), ("why", "unit conflict" if t["unit_conflict"] else "no comparable day")])
                                for t in parts.values() if t["status"] != "comparable"])])
        out = OrderedDict([("label", label), ("period", period), ("days", [r["day"] for r in recs]),
                           ("days_incomplete", [r["day"] for r in recs if r["day"] in self.partial_shifts]), ("summary", summ),
                           ("parts", parts), ("scrap", scrap), ("scrap_priced_usd", priced),
                           ("held_out_rows", len(held)), ("held_out_good", intish(sum(h["good"] or 0 for h in held)))])
        f, k, cur = self.F, "per.%s" % label, self.currency or ""
        for part, t in parts.items():
            for fld in ("planned", "good", "variance", "variance_pct", "completion_pct", "days_under_plan", "days_compared", "quality"):
                f.add("%s.out.%s.%s" % (k, part, fld), "%s, %s [%s]" % (fld.replace("_", " ").capitalize(), part, label), t[fld],
                      "plan and MES", period + "; comparable days only; held-out and incomplete days excluded", period=label)
        for part, s_ in scrap.items():
            f.add("%s.scrap.%s" % (k, part), "Scrap qty, %s [%s]" % (part, label), s_["scrap"], "MES export",
                  period + "; held-out rows excluded; absent when not recorded", period=label, unit=s_["unit"] or "")
            f.add("%s.scrapusd.%s" % (k, part), "Scrap amount, %s [%s]" % (part, label), s_["scrap_usd"], "MES x item master std_cost",
                  period + "; unpriced on a unit conflict, no record or no std_cost", period=label, unit=cur)
        f.add("%s.scrapusd" % k, "Priced scrap amount [%s]" % label, priced, "MES x item master std_cost", period, period=label, unit=cur)
        for part, s_ in scrap.items():
            f.add("%s.scrapshare.%s" % (k, part), "Share of priced scrap amount, %s [%s]" % (part, label), s_["share_of_priced"],
                  "MES x item master std_cost", period + "; part's scrap amount / priced total", period=label, unit="%")
        f.add("%s.maxvar" % k, "Largest absolute variance among comparable parts [%s]" % label, summ["max_abs_variance_pct"],
              "plan and MES", period + "; comparable parts only", period=label, unit="%")
        f.add("%s.comparable" % k, "Comparable parts [%s]" % label, summ["comparable_parts"], "plan and MES", period, period=label)
        f.add("%s.heldgood" % k, "Good on held-out rows, not in totals [%s]" % label, out["held_out_good"], "MES export",
              period + "; duplicate, orphan or no readable quantity", period=label)
        f.add("%s.held" % k, "Held-out output rows [%s]" % label, out["held_out_rows"], "MES export", period + "; duplicate, orphan or no readable quantity", period=label)
        # Reconcile: each comparable part's period total equals the sum of its days.
        for part, t in parts.items():
            if t["status"] == "comparable":
                dsum = sum(r["parts"][part]["good"] for r in recs if part in r["parts"] and r["parts"][part]["status"] == "comparable")
                self.check(dsum == t["good"], "%s %s: daily good sums to the period" % (label, part))
        self.check(abs(sum(s_["scrap_usd"] or 0 for s_ in scrap.values()) - (priced or 0)) <= 0.005, "%s: priced scrap sums" % label)
        return out

    def periods(self):
        self.model["periods"] = OrderedDict()
        if not self.day:
            return
        d = self.day
        ws, _ = week_of(d)
        ms = d.replace(day=1)
        spans = [("day", [d], "production day == %s" % d),
                 ("week", [ws + timedelta(days=i) for i in range((d - ws).days + 1)], "%s to %s (Mon-Sun week to date)" % (ws, d)),
                 ("month", [ms + timedelta(days=i) for i in range((d - ms).days + 1)], "%s to %s (month to date)" % (ms, d))]
        for name, ds, period in spans:
            self.model["periods"][name] = self.rollup([str(x) for x in ds], "%s:%s..%s" % (name, ds[0], ds[-1]), period)

    # -- the day, the records, the figures ----------------------------------------
    def emit(self):
        """Builds the model, the figures and the day records in memory; main() writes them once the checks pass."""
        d = str(self.day) if self.day else None
        dt_tb = self.t("downtime")
        cur = self.currency or ""
        rk = OrderedDict()
        if dt_tb and d:
            day_evs = [e for e in self.events if e["day"] == d]
            rk["day"] = self.rank_events(day_evs, d, "production day == %s" % d)
            ws, _ = week_of(self.day)
            rk["week"] = self.rank_events([e for e in self.events if e["day"] and str(ws) <= e["day"] <= d],
                                          "%s..%s" % (ws, d), "production day %s to %s (week to date, Mon-Sun)" % (ws, d))
            ms = self.day.replace(day=1)
            rk["month"] = rk["week"] if ms == ws else self.rank_events(
                [e for e in self.events if e["day"] and str(ms) <= e["day"] <= d],
                "%s..%s" % (ms, d), "production day %s to %s (month to date)" % (ms, d))
            rk["window"] = self.rank_events([e for e in self.events if e["day"]], "window", "every event in the export")
        self.model["downtime"] = rk
        if d and d in self.perday:
            today = self.perday[d]
            f = self.F
            for part, a in today["parts"].items():
                k = "out.%s.%s" % (d, part)
                cmp_ = a["status"] == "comparable"
                f.add(k + ".planned", "Planned, %s, %s" % (part, d), a["planned"], "plan export",
                      "plan_date == %s; part == %s" % (d, part), period=d, unit=a["planned_unit"])
                f.add(k + ".good", "Good, %s, %s" % (part, d), a["good"], "MES export",
                      "production_day == %s; part == %s; held-out rows excluded; not computable when a shift is missing" % (d, part),
                      period=d, unit=a["good_unit"])
                # Not computable (never 0) unless the part is comparable that day; the status row says why.
                why = "; not computable unless the part is comparable that day (status: %s)" % a["status"]
                f.add(k + ".variance", "Variance, %s, %s" % (part, d), a["variance"] if cmp_ else None, "plan and MES",
                      "good - planned" + why, period=d)
                f.add(k + ".variance_pct", "Variance %%, %s, %s" % (part, d), a["variance_pct"] if cmp_ else None, "plan and MES",
                      "(good - planned) / planned" + why, period=d, unit="%")
                f.add(k + ".completion_pct", "Completion %%, %s, %s" % (part, d), a["completion_pct"] if cmp_ else None, "plan and MES",
                      "good / planned" + why, period=d, unit="%")
                f.add(k + ".status", "Output against plan status, %s, %s" % (part, d), a["status"], "plan and MES", "see the model", period=d)
                for n, h in enumerate(a["held_out_rows"]):
                    f.add("%s.held.%d" % (k, n), "Held-out row, %s %s" % (h["work_order"], h["shift"]), h["good"], "MES export", h["why"], period=d)
            # Site totals, by unit: a unit is never converted, so a total is per unit.
            for u, q in today["planned_qty"].items():
                f.add("out.%s.total.planned.%s" % (d, u), "Planned, all parts, %s, in %s" % (d, u), q, "plan export",
                      "plan_date == %s; summed per unit" % d, period=d, unit=u)
            if d in self.partial_shifts:
                f.add("out.%s.total.good" % d, "Good, all parts, %s" % d, None, "MES export",
                      "a shift is missing from the MES export, so the day's total is not known", period=d)
            else:
                for u, q in today["actual_qty"].items():
                    f.add("out.%s.total.good.%s" % (d, u), "Good, all parts, %s, in %s" % (d, u), q, "MES export",
                          "production_day == %s; held-out rows excluded; summed per unit" % d, period=d, unit=u)
                for u, q in today["actual_qty"].items():
                    self.check(sum(a["good_by_unit"].get(u, 0) for a in today["parts"].values()) == q,
                               "%s: good by part sums to the %s total" % (d, u))
                self.check(sum(today["actual_qty"].values()) == intish(sum(a["good"] or 0 for a in today["parts"].values())),
                           "%s: the totals by unit add up to the good of all parts" % d)
            for comp in ("availability", "performance", "quality", "oee"):
                f.add("oee.%s.%s" % (d, comp), "Site %s, %s" % (comp, d), today[comp], "plan, MES, downtime, routings",
                      "time-weighted availability; ideal ÷ run performance; pooled quality", period=d)
            for r in today["oee_by_asset"]:
                for comp in ("availability", "performance", "quality", "oee"):
                    f.add("oee.%s.%s.%s" % (d, r["asset"], comp), "%s %s, %s" % (r["asset"], comp, d), r[comp],
                          "plan, MES, downtime, routings", "; ".join(r["why_not"]) or "asset == %s" % r["asset"], period=d)
            for s in today["scrap"]:
                f.add("scrap.%s.%s" % (d, s["part"]), "Scrap qty, %s, %s" % (s["part"], d), s["scrap"], "MES export",
                      "production_day == %s; held-out rows excluded" % d, period=d, unit=s["unit"] or "")
                f.add("scrapusd.%s.%s" % (d, s["part"]), "Scrap amount, %s, %s" % (s["part"], d), s["scrap_usd"],
                      "MES x item master std_cost", "unpriced when not recorded, a unit conflict or no std_cost", period=d, unit=cur)
            f.add("scrapusd.%s.total" % d, "Priced scrap amount, %s" % d, today["scrap_priced_usd"], "MES x item master std_cost",
                  "sum of priced parts", period=d, unit=cur)
            f.add("dtusd.%s" % d, "Downtime amount, %s" % d, today["downtime_usd"], "downtime minutes x rate", today["rate_source"],
                  period=d, unit=cur)
            for n, e in enumerate(today["stops"], 1):   # in the order today.stops lists them
                f.add("stop.%s.%d.minutes" % (d, n), "Minutes of stop %d on %s, %s from %s" % (n, d, e["asset"], e["start"]),
                      e["minutes"], "downtime export", "source_ref == %s; not known while the stop is open or held out" % e["source_ref"],
                      period=d, unit="min")
            self.check(abs(sum(s["scrap_usd"] or 0 for s in today["scrap"]) - (today["scrap_priced_usd"] or 0)) <= 0.005,
                       "priced scrap per part sums to the total")
            self.model["today"] = today
        else:
            self.model["today"] = None
        # Day records, one per production day the exports cover.
        records = []
        for day, r in self.perday.items():
            complete = all(self.covers(role, day) for role in ("plan", "output", "downtime"))
            gaps = [] if complete else [
                ("%s没取到" % ROLE_ZH[role]) if role not in self.T else ("%s里没有 %s 的行" % (ROLE_ZH[role], day))
                for role in ("plan", "output", "downtime") if not self.covers(role, day)]
            incomplete = day in self.partial_shifts
            if incomplete:
                complete = False
                gaps.append(self.partial_shifts[day])
            rk_day = self.day_reasons(day)
            records.append(OrderedDict([
                ("contract_version", 1), ("record_key", "%s_%s" % (self.site, day)), ("site", self.site),
                ("production_day", day), ("day_boundary", self.day_rule), ("run_timestamp", self.run_time.isoformat()),
                ("data_as_of", self.model["freshness"]["data_as_of"]), ("data_complete", complete), ("gaps", gaps),
                ("source_refs", self.partial_refs.get(day, []) if incomplete else []),
                ("backfilled", day != d),
                ("planned_qty", r["planned_qty"] if self.t("plan") else None),
                # A day with a shift missing has no known total: null, never what the rows seen add up to.
                ("actual_qty", r["actual_qty"] if self.t("output") and not incomplete else None),
                ("output_provisional", r["output_provisional"]),
                ("oee", r["oee"]), ("availability", r["availability"]), ("performance", r["performance"]),
                ("quality", r["quality"]), ("quality_convention", r["quality_convention"]),
                ("oee_basis", "per asset, time-weighted to site; excluded: " + ("; ".join(r["oee_excluded"]) or "none")),
                ("downtime_by_reason", rk_day if self.t("downtime") else None),
                ("downtime_minutes_total", r["downtime_minutes"] if self.t("downtime") else None),
                ("open_outages", r["open_outages"]),
                ("uncoded_share", self.uncoded(day) if self.t("downtime") else None),
                ("blocked_safety_unknown", len(self.model.get("diagnoses", {}).get("blocked_safety_unknown", []))),
                ("loss_usd", OrderedDict([("scrap", r["scrap_priced_usd"]), ("downtime", r["downtime_usd"]), ("currency", self.currency)])),
                ("rate_source", r["rate_source"]), ("unpriced", r["unpriced"]),
                ("exceptions", [OrderedDict([("ref", x["ref"]), ("kind", x["kind"]), ("commitment_impact", x["commitment_impact"])])
                                for x in self.model["exceptions"]["items"]] if day == d else []),
                ("data_problems_count", self.model["data_problems"]["count"]),
            ]))
        # Self-checks.
        for day, r in self.perday.items():
            for part, a in r["parts"].items():
                if a["status"] == "comparable":
                    self.check(a["variance"] == intish(a["good"] - a["planned"]), "%s %s: variance = good - planned" % (day, part))
                else:
                    self.check(a["variance"] is None and a["completion_pct"] is None,
                               "%s %s: no variance or completion unless comparable" % (day, part))
        for rec in records:
            for k in ("availability", "performance", "quality", "oee"):
                v = rec[k]
                self.check(v is None or v >= 0, "%s %s is not negative" % (rec["record_key"], k))
            if rec["oee"] is not None:
                self.check(None not in (rec["availability"], rec["performance"], rec["quality"]),
                           "%s: OEE only with all three components" % rec["record_key"])
            if rec["source_refs"]:
                self.check(rec["actual_qty"] is None, "%s: an incomplete day has no output total" % rec["record_key"])
        self.model["checks"] = OrderedDict([("run", len(self.checks)), ("failed", [c["check"] for c in self.checks if not c["ok"]])])
        self.F.add("figures.rows", "Rows in figures.csv", len(self.F.rows) + 1, "this file", "row count, this row included")
        return records

    def shift_key(self, s):
        """Shifts in the order the site profile names them, else by start time, else by name."""
        names = self.shift_names
        return (names.index(s) if s in names else len(names), hm(s) if re.match(r"^\d{1,2}:\d{2}$", s) else 0, s)

    def shift_coverage(self):
        """A day whose MES output lacks a shift that most days carry is not a complete plant day."""
        by_day, refs = defaultdict(set), defaultdict(list)
        for x in self.out_rows:
            s = (x["shift"] or "").strip()
            if x["day"] and s:
                by_day[x["day"]].add(s)
                if x["ref"]:
                    refs[x["day"]].append(x["ref"])
        self.partial_shifts, self.partial_refs = {}, {}
        if len(by_day) >= 3:
            counts = Counter(s for v in by_day.values() for s in v)
            usual = sorted((s for s, c in counts.items() if c * 2 > len(by_day)), key=self.shift_key)
            for d, have in sorted(by_day.items()):
                lacking = [s for s in usual if s not in have]
                if lacking:
                    self.partial_shifts[d] = "产量记录里 %s 没有%s的行（只有%s）；多数日子有%s" % (
                        d, "、".join(lacking), "、".join(sorted(have, key=self.shift_key)), "、".join(usual))
                    self.partial_refs[d] = refs[d]
        fr = self.model["freshness"]
        fr["incomplete_days"] = [OrderedDict([("day", d), ("gap", g), ("source_refs", self.partial_refs[d])])
                                 for d, g in self.partial_shifts.items()]
        self.F.add("fresh.incomplete_days", "Production days with a shift missing from the MES output", len(self.partial_shifts),
                   "MES export", "; ".join(self.partial_shifts) or "none")
        g = self.partial_shifts.get(str(self.day))
        if g:
            fr["gaps"].append(g)
            fr["day_source"] += "; only part of that day is in"
            fr["data_complete"] = self.data_complete = False

    def covers(self, role, day):
        c = self.model["freshness"]["coverage"].get(role)
        return bool(c and c["first"] <= day <= c["last"]) and role in self.T

    def day_reasons(self, day):
        if not self.reason_known:
            return None
        g = OrderedDict()
        for e in self.events:
            if e["day"] != day or e["uncoded"] or e["blocked"]:
                continue
            a = g.setdefault(e["code"], OrderedDict([("reason_code", e["code"]), ("minutes", 0), ("events", 0), ("_held", 0),
                                                     ("source_refs", [])]))
            a["events"] += 1
            if e["ref"]:
                a["source_refs"].append(e["ref"])
            if e["minutes"] is None:
                a["_held"] += 1
            else:
                a["minutes"] += e["minutes"]
        rows = []
        for a in sorted(g.values(), key=lambda a: -a["minutes"]):
            rows.append(OrderedDict([("reason_code", a["reason_code"]), ("minutes", intish(a["minutes"]) if not a["_held"] else None),
                                     ("events", a["events"]), ("source_refs", a["source_refs"])]))
        return rows

    def uncoded(self, day):
        if not self.reason_known:
            return None
        evs = [e for e in self.events if e["day"] == day and not e["blocked"]]
        un = [e for e in evs if e["uncoded"]]

        def known(es):
            return [e["minutes"] for e in es if e["minutes"] is not None]
        return OrderedDict([("events", len(un)), ("minutes", intish(sum(known(un))) if known(un) or not un else None),
                            ("of_events", len(evs)), ("of_minutes", intish(sum(known(evs))) if known(evs) or not evs else None),
                            ("source_refs", [e["ref"] for e in un if e["ref"]])])

    def run(self):
        self.context()
        self.normalize()
        self.freshness()
        self.output()
        self.scan_units()
        self.shift_coverage()
        self.downtime()
        self.fold_diagnoses()
        self.days()
        self.classes()
        self.exceptions()
        self.week_over_week()
        self.periods()
        return self.emit()


def items_col(items, canon):
    return items.cols.get(canon) if items else None


def part_key(r):
    """What a plan or MES row is grouped under: its item-master part, else its own spelling. Never None."""
    return r["_part"] if r.get("_part") is not None else (r.get("_part_verbatim") or "(no part number)")


def new_part(part):
    return OrderedDict([("part", part), ("planned", None), ("good", None), ("rows_counted", 0),
                        ("plan_spellings", set()), ("mes_spellings", set()), ("units", set()),
                        ("plan_units", set()), ("planned_by_unit", {}),
                        ("provisional", False), ("held_out_rows", []), ("status", None),
                        ("variance", None), ("variance_pct", None), ("completion_pct", None), ("under_plan", None)])


def fmtq(v):
    return "absent" if v is None else str(intish(v))


def jsonable(o):
    if isinstance(o, (datetime, date)):
        return o.isoformat()
    if isinstance(o, set):
        return sorted(map(str, o))
    raise TypeError(type(o))


def summary(p, records):
    m = p.model
    fr = m["freshness"]
    lines = ["site: %s | production day: %s (%s) | data complete: %s" % (
        m["context"]["site"], fr["production_day"], fr["day_source"], fr["data_complete"])]
    if fr["gaps"]:
        lines.append("gaps: " + "; ".join(fr["gaps"]))
    for a in m["context"]["assumptions"]:
        lines.append("assumption: " + a)
    lines.append("data problems (numbered): %d | checked, nothing wrong: %d | exceptions: %d" % (
        m["data_problems"]["count"], len(m["data_problems"]["checked_nothing_wrong"]), len(m["exceptions"]["items"])))
    t = m.get("today")
    if t:
        lines.append("OEE %s: availability %s, performance %s, quality %s, composite %s" % (
            fr["production_day"], t["availability"], t["performance"], t["quality"], t["oee"]))
        cur = (" " + m["context"]["currency"]) if m["context"]["currency"] else ""
        lines.append("downtime %s: %s min trusted, %s events, %s open | scrap priced %s%s | downtime amount %s (%s)" % (
            fr["production_day"], t["downtime_minutes"] if t["downtime_minutes"] is not None else "not computable",
            t["events"], t["open_outages"], t["scrap_priced_usd"] if t["scrap_priced_usd"] is not None else "not computable", cur,
            ("%s%s" % (t["downtime_usd"], cur)) if t["downtime_usd"] is not None else "unpriced", t["rate_source"]))
    lines.append("figures: %d rows | day records: %d | self-checks: %d run, %d failed" % (
        len(p.F.rows), len(records), m["checks"]["run"], len(m["checks"]["failed"])))
    return "\n".join(lines)


class UsageParser(argparse.ArgumentParser):
    """A wrong command line exits 64, so that exit code 2 only ever means a failed self-check."""

    def error(self, message):
        die_usage(message)


def write_outputs(out_dir, files):
    """Write every file, or none: each goes to a temporary name first and is renamed into place at the end."""
    os.makedirs(out_dir, exist_ok=True)
    staged = []
    try:
        for name, text in files:
            tmp = os.path.join(out_dir, "." + name + ".tmp")
            with open(tmp, "w", encoding="utf-8", newline="") as f:
                f.write(text)
            staged.append((tmp, os.path.join(out_dir, name)))
        for tmp, dst in staged:
            os.replace(tmp, dst)
    finally:
        for tmp, _ in staged:
            if os.path.exists(tmp):
                os.remove(tmp)


def main(argv=None):
    ap = UsageParser(description=__doc__.split("\n")[0])
    ap.add_argument("--exports", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--day")
    ap.add_argument("--profile")
    ap.add_argument("--rates", help="the plant's rates file (## Plant rates), plant_setup.py's rates_path")
    ap.add_argument("--diagnoses")
    ap.add_argument("--manifest")
    ap.add_argument("--run-time")
    ap.add_argument("--tz")
    args = ap.parse_args(argv)
    if not os.path.isdir(args.exports):
        die_usage("--exports %r is not a folder" % args.exports)
    if args.day and parse_day(args.day) is None:
        die_usage("--day %r is not a date; use YYYY-MM-DD" % args.day)
    if args.manifest and not os.path.isfile(args.manifest):
        die_usage("--manifest %r is not a file" % args.manifest)
    p = Pulse(args)
    records = p.run()
    print(summary(p, records))
    failed = p.model["checks"]["failed"]
    if failed:
        # No partial output: also take away what an earlier run left, so nothing stale is read as this run's.
        for name in OUTPUT_FILES:
            path = os.path.join(args.out, name)
            if os.path.isfile(path):
                os.remove(path)
        print("SELF-CHECK FAILED:\n  " + "\n  ".join(failed), file=sys.stderr)
        return EXIT_SELF_CHECK
    dump = lambda o: json.dumps(o, indent=1, ensure_ascii=False, default=jsonable) + "\n"   # noqa: E731
    write_outputs(args.out, [("figures.csv", p.F.render()), ("pulse_model.json", dump(p.model)),
                             ("day_records.json", dump(records))])
    return 0


if __name__ == "__main__":
    sys.exit(main())
