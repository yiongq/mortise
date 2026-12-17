#!/usr/bin/env python3
"""用调用者本人的 Mortise 凭据取数：调 Mortise 的 HTTP 工具接口，把按权限过滤后的行存成 CSV。

用法：
    python3 -I mortise_fetch.py --out <目录> --tables <表名,表名,...> [--site-tz <时区>]

环境变量：
    MORTISE_URL             必填。https:// 开头；只有主机字面是 localhost、127.0.0.1、[::1] 时允许 http://
    MORTISE_PERSONAL_TOKEN  可选。非空时只发送个人取数令牌，不读取另外两项凭据
    MORTISE_PLATFORM_TOKEN  未用个人令牌时必填。平台凭证，放进 Authorization: Bearer
    MORTISE_ACTOR_TOKEN     未用个人令牌时必填。调用者令牌，放进 X-Actor-Token；没设或只有空白都算没有，没有就一个请求都不发
    MORTISE_TOOL_PREFIX     可选，默认 feishu_。表 T 对应的工具名是 <前缀>T_search

退出码：0 至少一张表取到；10 缺凭据；11 地址不合要求；12 工厂时区定不下来；
        13 Mortise 回 401 或 403；14 一张表都没取到；2 用法错误；1 脚本自己出错。

只用 Python 3.9+ 标准库。凭据、代理地址和代理口令不写进文件、标准输出、标准错误：所有错误都只打印
固定的文字，不打印异常的内容。https 一律校验证书和主机名，没有关掉校验的开关。
"""

import argparse
import base64
import datetime
import decimal
import http.client
import json
import os
import re
import socket
import ssl
import sys
import time
import urllib.parse
import urllib.request

EXIT_CREDENTIALS = 10
EXIT_BAD_URL = 11
EXIT_NO_TIMEZONE = 12
EXIT_REJECTED = 13
EXIT_NOTHING = 14
EXIT_USAGE = 2
EXIT_INTERNAL = 1

LIMIT = 500
TIMEOUT_SECONDS = 30
MAX_RESPONSE_BYTES = 5 * 1024 * 1024
MAX_TOTAL_BYTES = 5 * 1024 * 1024
LOOPBACK_HOSTS = ("127.0.0.1", "::1", "localhost")

# 每张表的列和列序，同 demo-data/factory/ 的同名 CSV（factory-demo-data spec「接口」）。
# 类型：text 文本，number 数字，date 日期（YYYY-MM-DD），moment 时刻（YYYY-MM-DDTHH:MM:SS+08:00）。
TABLES = {
    "site_profile": [
        ("site", "text"),
        ("timezone", "text"),
        ("day_start", "text"),
        ("shift_pattern", "text"),
        ("cross_midnight_rule", "text"),
        ("currency", "text"),
        ("source_ref", "text"),
    ],
    "assets": [
        ("site", "text"),
        ("asset_id", "text"),
        ("asset_name", "text"),
        ("make", "text"),
        ("model", "text"),
        ("line", "text"),
        ("location", "text"),
        ("commissioned_date", "date"),
        ("source_ref", "text"),
    ],
    "parts": [
        ("site", "text"),
        ("part_number", "text"),
        ("description", "text"),
        ("uom", "text"),
        ("std_cost", "number"),
        ("currency", "text"),
        ("source_ref", "text"),
    ],
    "production_work_orders": [
        ("site", "text"),
        ("production_wo", "text"),
        ("part_number", "text"),
        ("qty_ordered", "number"),
        ("uom", "text"),
        ("due_date", "date"),
        ("status", "text"),
        ("source_ref", "text"),
    ],
    "plan": [
        ("site", "text"),
        ("part_number", "text"),
        ("plan_date", "date"),
        ("planned_qty", "number"),
        ("uom", "text"),
        ("source_ref", "text"),
    ],
    "production_output": [
        ("site", "text"),
        ("production_wo", "text"),
        ("part_number", "text"),
        ("asset_id", "text"),
        ("production_day", "date"),
        ("shift", "text"),
        ("qty_good", "number"),
        ("qty_scrap", "number"),
        ("uom", "text"),
        ("source_ref", "text"),
    ],
    "downtime_events": [
        ("site", "text"),
        ("asset_id", "text"),
        ("started_at", "moment"),
        ("ended_at", "moment"),
        ("duration_minutes", "number"),
        ("reason_code", "text"),
        ("reason_text", "text"),
        ("production_wo", "text"),
        ("shift", "text"),
        ("production_day", "date"),
        ("source_ref", "text"),
    ],
    "maintenance_work_orders": [
        ("site", "text"),
        ("maintenance_wo", "text"),
        ("asset_id", "text"),
        ("type", "text"),
        ("description", "text"),
        ("opened_date", "date"),
        ("closed_date", "date"),
        ("status", "text"),
        ("technician", "text"),
        ("close_out_note", "text"),
        ("source_ref", "text"),
    ],
    "pm_plans": [
        ("site", "text"),
        ("pm_plan_id", "text"),
        ("asset_id", "text"),
        ("task", "text"),
        ("interval_days", "number"),
        ("last_done_date", "date"),
        ("source_ref", "text"),
    ],
}


class Stop(Exception):
    """要以某个退出码结束；消息是固定的文字，不含任何来自环境或应答的内容。"""

    def __init__(self, code, message):
        Exception.__init__(self)
        self.code = code
        self.message = message


class NetworkProblem(Exception):
    """一次请求没拿到应答；reason 是「超时」「连不上」这样的固定文字。"""

    def __init__(self, reason):
        Exception.__init__(self)
        self.reason = reason


class BadData(Exception):
    """应答里的值写不成 CSV。"""


class Outcome(object):
    """一张表这次取的结果。status 是 ok、refused、not_visible、failed、rejected 之一。"""

    def __init__(self, status, reason=None, trace_id=None, rows=None, masked=None):
        self.status = status
        self.reason = reason
        self.trace_id = trace_id
        self.rows = rows
        self.masked_fields = masked or []
        self.csv_text = None
        self.row_count = None
        self.masked = []


# ---------------------------------------------------------------- 环境变量和地址


def read_token(name):
    """去掉首尾空白后的环境变量值；没设或是空的得到空串。"""
    return os.environ.get(name, "").strip()


def parse_target(raw):
    """MORTISE_URL 合要求时返回 (方案, 主机, 端口, 路径前缀)，否则返回 None。"""
    if not raw or re.search(r"[^\x21-\x7e]", raw) or "\\" in raw or "?" in raw or "#" in raw:
        return None
    try:
        parts = urllib.parse.urlsplit(raw)
        host = parts.hostname
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host or "@" in parts.netloc:
        return None
    if parts.scheme == "http" and host not in LOOPBACK_HOSTS:
        return None
    if port is None:
        port = 443 if parts.scheme == "https" else 80
    return (parts.scheme, host, port, parts.path.rstrip("/"))


def host_label(target):
    """写进 fetch_report.json 的主机：只有主机和端口，没有路径和查询串。"""
    scheme, host, port, _ = target
    shown = "[%s]" % host if ":" in host else host
    default = 443 if scheme == "https" else 80
    return shown if port == default else "%s:%d" % (shown, port)


def pick_proxy(target):
    """只有一种情况走代理：地址是 https、Mortise 的主机不在 NO_PROXY 里、HTTPS_PROXY 是本机回环上的 http 代理。

    返回 (代理主机, 代理端口, 隧道请求头) 或 None（直连）。大写变量没设时才看小写的。
    """
    scheme, host, port, _ = target
    if scheme != "https":
        return None
    env = os.environ
    no_proxy = env["NO_PROXY"] if "NO_PROXY" in env else env.get("no_proxy")
    if no_proxy is not None and urllib.request.proxy_bypass_environment(
        "%s:%d" % (host, port), proxies={"no": no_proxy}
    ):
        return None
    raw = env["HTTPS_PROXY"] if "HTTPS_PROXY" in env else env.get("https_proxy")
    if not raw:
        return None
    try:
        parts = urllib.parse.urlsplit(raw.strip())
        proxy_host = parts.hostname
        proxy_port = parts.port
    except ValueError:
        return None
    if parts.scheme.lower() != "http" or proxy_host not in LOOPBACK_HOSTS:
        return None
    headers = {}
    if parts.username is not None:
        user = urllib.parse.unquote(parts.username)
        password = urllib.parse.unquote(parts.password or "")
        login = base64.b64encode((user + ":" + password).encode("utf-8")).decode("ascii")
        headers["Proxy-Authorization"] = "Basic " + login
    return (proxy_host, proxy_port or 80, headers)


# ---------------------------------------------------------------- 请求


def post_tool(target, proxy, tool, bearer_token, actor_token):
    """POST <MORTISE_URL>/api/v1/tools/<tool>，体是 {"limit": 500}。返回 (状态码, x-trace-id, 正文字节)。

    不跟重定向（http.client 不会跟），单次最多 30 秒，https 校验证书和主机名。
    只会抛 NetworkProblem；底层异常的内容可能带地址，不往外传。
    """
    scheme, host, port, prefix = target
    path = "%s/api/v1/tools/%s" % (prefix, tool)
    headers = {
        "Authorization": "Bearer " + bearer_token,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Accept-Encoding": "identity",
        "Connection": "close",
    }
    if actor_token:
        headers["X-Actor-Token"] = actor_token
    body = json.dumps({"limit": LIMIT}).encode("utf-8")
    deadline = time.monotonic() + TIMEOUT_SECONDS
    conn = None
    try:
        if scheme == "https":
            context = ssl.create_default_context()
            if proxy is None:
                conn = http.client.HTTPSConnection(host, port, timeout=TIMEOUT_SECONDS, context=context)
            else:
                proxy_host, proxy_port, proxy_headers = proxy
                conn = http.client.HTTPSConnection(
                    proxy_host, proxy_port, timeout=TIMEOUT_SECONDS, context=context
                )
                conn.set_tunnel(host, port, proxy_headers)
        else:
            conn = http.client.HTTPConnection(host, port, timeout=TIMEOUT_SECONDS)
        conn.request("POST", path, body=body, headers=headers)
        sock = conn.sock
        response = conn.getresponse()
        chunks = []
        total = 0
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                raise socket.timeout()
            if sock is not None and not response.isclosed():
                sock.settimeout(left)
            chunk = response.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_RESPONSE_BYTES:
                raise NetworkProblem("应答太大")
            chunks.append(chunk)
        return (response.status, response.getheader("x-trace-id"), b"".join(chunks))
    except NetworkProblem:
        raise
    except socket.timeout:
        raise NetworkProblem("超时")
    except Exception:
        raise NetworkProblem("连不上")
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


def trace_of(header, body):
    for candidate in (header, body.get("traceId") if isinstance(body, dict) else None):
        if isinstance(candidate, str) and re.fullmatch(r"[0-9a-f]{32}", candidate):
            return candidate
    return None


def parse_json(raw):
    def reject(_constant):
        raise ValueError("not json")

    try:
        return json.loads(raw.decode("utf-8"), parse_float=decimal.Decimal, parse_constant=reject)
    except Exception:
        return None


def interpret(status, trace_header, raw):
    """把一次应答归成一张表的结果，规则是 spec「接口」第 2 节的应答表。"""
    body = parse_json(raw)
    trace = trace_of(trace_header, body)
    if status in (401, 403):
        return Outcome("rejected")
    if status == 404:
        if isinstance(body, dict) and body.get("code") == "not_found":
            return Outcome("not_visible", trace_id=trace)
        return Outcome("failed", reason="HTTP 404", trace_id=trace)
    if status != 200:
        return Outcome("failed", reason="HTTP %d" % status, trace_id=trace)
    if not isinstance(body, dict):
        return Outcome("failed", reason="应答格式不对", trace_id=trace)
    kind = body.get("kind")
    if kind == "ok":
        data = body.get("data")
        masked = body.get("maskedFields")
        if (
            isinstance(data, list)
            and all(isinstance(row, dict) for row in data)
            and isinstance(masked, list)
            and all(isinstance(name, str) for name in masked)
        ):
            return Outcome("ok", trace_id=trace, rows=data, masked=masked)
        return Outcome("failed", reason="应答格式不对", trace_id=trace)
    if kind == "refusal":
        reason = body.get("reason")
        if not (isinstance(reason, str) and re.fullmatch(r"[a-z_]{1,40}", reason)):
            reason = "unknown"
        return Outcome("refused", reason=reason, trace_id=trace)
    if isinstance(kind, str) and re.fullmatch(r"[a-z_]{1,20}", kind):
        return Outcome("failed", reason="应答类型 " + kind, trace_id=trace)
    return Outcome("failed", reason="应答格式不对", trace_id=trace)


# ---------------------------------------------------------------- 时区和值的写法


def load_zone(name):
    """工厂时区；名字不认识、系统里没有这个时区都返回 None。"""
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_+\-/]{1,64}", name):
        return None
    if name == "UTC":
        return datetime.timezone.utc
    try:
        import zoneinfo

        return zoneinfo.ZoneInfo(name)
    except Exception:
        return None


_MOMENT = re.compile(
    r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$"
)
_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def parse_moment(text):
    """带时区的 ISO 时刻（含飞书日期列经连接器转出的 ...Z）；不是这个写法返回 None。"""
    found = _MOMENT.match(text)
    if not found:
        return None
    year, month, day, hour, minute, second = [int(found.group(i)) for i in range(1, 7)]
    zone = found.group(7)
    try:
        if zone == "Z":
            tz = datetime.timezone.utc
        else:
            sign = -1 if zone[0] == "-" else 1
            tz = datetime.timezone(
                sign * datetime.timedelta(hours=int(zone[1:3]), minutes=int(zone[4:6]))
            )
        return datetime.datetime(year, month, day, hour, minute, second, tzinfo=tz)
    except ValueError:
        return None


def format_number(value):
    """十进制，不带多余的 0，不用科学计数。"""
    if isinstance(value, int):
        return str(value)
    if value == 0:
        return "0"
    exponent = value.as_tuple().exponent
    if isinstance(exponent, int) and abs(exponent) > 60:
        raise BadData()
    return format(value.normalize(), "f")


def cell_text(kind, value, zone):
    """一个格子写进 CSV 的文字。null 是空串。"""
    if value is None:
        return ""
    if isinstance(value, bool) or isinstance(value, (list, dict)):
        raise BadData()
    if isinstance(value, (int, decimal.Decimal)):
        return format_number(value)
    if not isinstance(value, str):
        raise BadData()
    if kind == "number":
        try:
            return format_number(decimal.Decimal(value.strip()))
        except (decimal.InvalidOperation, ValueError):
            return value
    if kind == "date":
        moment = parse_moment(value)
        if moment is not None:
            return moment.astimezone(zone).date().isoformat()
        return value
    if kind == "moment":
        moment = parse_moment(value)
        if moment is not None:
            return moment.astimezone(zone).replace(microsecond=0).isoformat()
        return value
    return value


def csv_cell(text):
    """和 scripts/factory-demo-data/generate.ts 的写法一样：有逗号、引号、换行时加双引号。"""
    if re.search(r'[",\n\r]', text):
        return '"%s"' % text.replace('"', '""')
    return text


def build_csv(table, outcome, zone):
    """把应答的行写成 CSV 文字，记下行数和被抹掉的列。被抹掉的列不写，全空的行丢掉。"""
    hidden = set(outcome.masked_fields)
    schema = TABLES[table]
    columns = [(name, kind) for name, kind in schema if name not in hidden]
    lines = [",".join(csv_cell(name) for name, _ in columns)]
    count = 0
    for row in outcome.rows:
        cells = [cell_text(kind, row.get(name), zone) for name, kind in columns]
        if not any(cells):
            continue
        lines.append(",".join(csv_cell(cell) for cell in cells))
        count += 1
    outcome.csv_text = "\n".join(lines) + "\n"
    outcome.row_count = count
    outcome.masked = [name for name, _ in schema if name in hidden]


# ---------------------------------------------------------------- 文件


def write_private(path, text):
    """新建文件，只有本人能读；路径上已有东西（包括符号链接）先删掉，不跟链接写。"""
    try:
        os.remove(path)
    except FileNotFoundError:
        pass
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(text.encode("utf-8"))


def forget(out, names):
    for name in names:
        try:
            os.remove(os.path.join(out, name))
        except FileNotFoundError:
            pass


# ---------------------------------------------------------------- 主流程


def parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="mortise_fetch.py", description="用调用者本人的 Mortise 凭据取数，存成 CSV"
    )
    parser.add_argument("--out", required=True, help="CSV 和 fetch_report.json 写到这个目录")
    parser.add_argument("--tables", required=True, help="要取的表，逗号隔开")
    parser.add_argument("--site-tz", default=None, help="取不到 site_profile.timezone 时用的工厂时区")
    args = parser.parse_args(argv)
    names = []
    for name in args.tables.split(","):
        name = name.strip()
        if name and name not in names:
            names.append(name)
    if not names:
        parser.error("--tables 里没有表名")
    for name in names:
        if name not in TABLES:
            parser.error("不认识的表名：%s（认得 %s）" % (name, "、".join(sorted(TABLES))))
    if os.path.exists(args.out) and not os.path.isdir(args.out):
        parser.error("--out 不是目录")
    return args, names


def read_config():
    personal = os.environ.get("MORTISE_PERSONAL_TOKEN", "")
    bearer_token = personal or read_token("MORTISE_PLATFORM_TOKEN")
    actor_token = "" if personal else read_token("MORTISE_ACTOR_TOKEN")
    if not personal and (not bearer_token or not actor_token):
        raise Stop(
            EXIT_CREDENTIALS,
            "缺少凭据：MORTISE_PLATFORM_TOKEN 和 MORTISE_ACTOR_TOKEN（调用者令牌）都要设，没设就不取数。",
        )
    for token in (bearer_token, actor_token):
        if re.search(r"[^\x21-\x7e]", token):
            raise Stop(EXIT_CREDENTIALS, "凭据里有空白或不可见字符，不取数。")
    target = parse_target(os.environ.get("MORTISE_URL", "").strip())
    if target is None:
        raise Stop(
            EXIT_BAD_URL,
            "MORTISE_URL 不合要求：要写 https:// 开头的地址（本机的 localhost、127.0.0.1、[::1] 才可以用 http://），"
            "不带用户名口令、查询串和片段。",
        )
    prefix = os.environ.get("MORTISE_TOOL_PREFIX", "").strip() or "feishu_"
    if not re.fullmatch(r"[a-z0-9_]{1,40}", prefix):
        raise Stop(EXIT_USAGE, "MORTISE_TOOL_PREFIX 只能是小写字母、数字、下划线。")
    return bearer_token, actor_token, target, prefix


def run(argv):
    args, requested = parse_args(argv)
    bearer_token, actor_token, target, prefix = read_config()
    proxy = pick_proxy(target)
    # site_profile 先取、只取一次：它定工厂时区
    order = ["site_profile"] + [name for name in requested if name != "site_profile"]
    out = args.out
    os.makedirs(out, mode=0o700, exist_ok=True)
    # 上一次留下的同名文件不能让这一次看不到的表看起来还在
    forget(out, [name + ".csv" for name in order] + ["fetch_report.json"])

    outcomes = {}

    def fetch(table):
        try:
            status, trace, raw = post_tool(
                target, proxy, "%s%s_search" % (prefix, table), bearer_token, actor_token
            )
        except NetworkProblem as problem:
            return Outcome("failed", reason=problem.reason)
        outcome = interpret(status, trace, raw)
        if outcome.status == "rejected":
            raise Stop(
                EXIT_REJECTED,
                "Mortise 拒绝了这次请求（401 或 403）：检查个人取数令牌或平台凭证和调用者令牌有没有过期。没有写任何文件。",
            )
        return outcome

    first = fetch("site_profile")
    zone = None
    if first.status == "ok" and first.rows:
        zone = load_zone(first.rows[0].get("timezone"))
    if zone is None and args.site_tz is not None:
        zone = load_zone(args.site_tz)
    if zone is None:
        raise Stop(EXIT_NO_TIMEZONE, "工厂时区定不下来：site_profile 里没有可用的 timezone，也没有可用的 --site-tz。")
    outcomes["site_profile"] = first
    for table in order[1:]:
        outcomes[table] = fetch(table)

    total = 0
    for table in order:
        outcome = outcomes[table]
        if outcome.status != "ok":
            continue
        try:
            build_csv(table, outcome, zone)
        except BadData:
            outcome.status, outcome.reason = "failed", "应答格式不对"
            continue
        total += len(outcome.csv_text.encode("utf-8"))
        if total > MAX_TOTAL_BYTES:
            outcome.status, outcome.reason = "failed", "超过大小上限"

    report = {
        "fetched_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mortise_url_host": host_label(target),
        "tables": {},
    }
    for table in order:
        outcome = outcomes[table]
        entry = {"status": outcome.status}
        if outcome.status == "ok":
            write_private(os.path.join(out, table + ".csv"), outcome.csv_text)
            entry["rows"] = outcome.row_count
            if outcome.masked:
                entry["masked"] = outcome.masked
        if outcome.reason:
            entry["reason"] = outcome.reason
        if outcome.trace_id:
            entry["trace_id"] = outcome.trace_id
        report["tables"][table] = entry
        line = "%s: %s" % (table, outcome.status)
        if outcome.status == "ok":
            line += "，%d 行" % outcome.row_count
        elif outcome.reason:
            line += "（%s）" % outcome.reason
        print(line)
    write_private(
        os.path.join(out, "fetch_report.json"),
        json.dumps(report, ensure_ascii=False, indent=2) + "\n",
    )
    if not any(outcome.status == "ok" for outcome in outcomes.values()):
        print("一张表都没取到，原因见 fetch_report.json。", file=sys.stderr)
        return EXIT_NOTHING
    return 0


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    try:
        return run(sys.argv[1:] if argv is None else argv)
    except Stop as stop:
        print(stop.message, file=sys.stderr)
        return stop.code
    except SystemExit:
        raise
    except Exception:
        # 异常的内容可能带地址或凭据，不打印
        print("取数脚本出错了（为免泄露凭据，不打印细节）。", file=sys.stderr)
        return EXIT_INTERNAL


if __name__ == "__main__":
    sys.exit(main())
