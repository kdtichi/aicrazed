"""Build gate: stop the deploy if data/brands.json has errors.

Run by Netlify before building (see netlify.toml), so a bad edit can never go
live: the previous deploy stays up. Warnings are printed but never fail.
"""
from __future__ import annotations

import datetime
import json
import os
import sys
from typing import List, Optional, Sequence, Tuple

from admin import validate

# Someone ahead of UTC (for example India) may already be on tomorrow's date.
FUTURE_TOLERANCE_DAYS = 1
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_PATH = os.path.join(ROOT, "data", "brands.json")


def check(path: str, today: Optional[datetime.date] = None) -> Tuple[List[dict], List[dict]]:
    today = today or datetime.date.today()
    latest = today + datetime.timedelta(days=FUTURE_TOLERANCE_DAYS)
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    report = validate.validate(data, latest)
    return report["errors"], report["warnings"]


def main(argv: Optional[Sequence[str]] = None) -> int:
    path = (argv or sys.argv[1:] or [DEFAULT_PATH])[0]
    try:
        errors, warnings = check(path)
    except (OSError, ValueError) as error:
        sys.stderr.write("Cannot read %s: %s\n" % (path, error))
        return 1
    for item in warnings:
        sys.stdout.write("warning: %s: %s\n" % (item["path"], item["message"]))
    for item in errors:
        sys.stderr.write("ERROR: %s: %s\n" % (item["path"], item["message"]))
    if errors:
        sys.stderr.write("\n%d error(s) in %s. The deploy was stopped; the live site is unchanged.\n" % (len(errors), path))
        return 1
    sys.stdout.write("Data check passed (%d warning(s)).\n" % len(warnings))
    return 0


if __name__ == "__main__":
    sys.exit(main())
