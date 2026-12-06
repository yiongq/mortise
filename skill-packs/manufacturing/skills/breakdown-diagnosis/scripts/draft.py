#!/usr/bin/env python3
"""Fill the values of a maintenance work order draft that the model must not invent.

Usage:
  python3 -I scripts/draft.py --exports <dir> [--now <ISO instant>]

Reads site and timezone from site_profile.csv in --exports. Prints
{ idempotency_key, opened_date, opened_date_local, check_code, site, source_ref }: a fresh UUIDv4, midnight of
today in the site's timezone as a UTC instant (the Feishu date column format),
the site name, and mortise/<idempotency_key>. --now is for tests only. On error
prints nothing to stdout, one reason word to stderr, and exits non-zero.
"""

import csv
import json
import os
import sys
import uuid
from datetime import datetime, timezone

try:
    from zoneinfo import ZoneInfo
except ImportError:  # Python < 3.9
    ZoneInfo = None


class Refusal(Exception):
    pass


def parse_args(argv):
    exports, now = None, None
    i = 0
    while i < len(argv):
        flag = argv[i]
        if flag not in ("--exports", "--now") or i + 1 >= len(argv):
            raise Refusal("bad_input")
        if flag == "--exports":
            exports = argv[i + 1]
        else:
            now = argv[i + 1]
        i += 2
    if exports is None:
        raise Refusal("bad_input")
    return exports, now


def site_profile(exports):
    path = os.path.join(exports, "site_profile.csv")
    try:
        with open(path, encoding="utf-8-sig", newline="") as f:
            row = next(csv.DictReader(f), None)
    except OSError:
        raise Refusal("no_site_profile")
    if not row or not row.get("site") or not row.get("timezone") or ZoneInfo is None:
        raise Refusal("no_site_profile")
    try:
        zone = ZoneInfo(row["timezone"])
    except Exception:
        raise Refusal("no_site_profile")
    return row["site"], zone


def parse_now(value):
    if value is None:
        return datetime.now(timezone.utc)
    try:
        instant = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise Refusal("bad_input")
    if instant.tzinfo is None:
        raise Refusal("bad_input")
    return instant


def main(argv):
    try:
        exports, now = parse_args(argv)
        instant = parse_now(now)
        site, zone = site_profile(exports)
    except Refusal as refusal:
        sys.stderr.write(str(refusal) + "\n")
        return 2
    local = instant.astimezone(zone)
    midnight = datetime(local.year, local.month, local.day, tzinfo=zone).astimezone(timezone.utc)
    key = str(uuid.uuid4())
    result = {
        "idempotency_key": key,
        "opened_date": midnight.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        "opened_date_local": local.strftime("%Y-%m-%d"),
        "check_code": key[:8],
        "site": site,
        "source_ref": "mortise/" + key,
    }
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
