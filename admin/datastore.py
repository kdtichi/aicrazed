"""Reading and writing data/brands.json safely for the admin panel."""
from __future__ import annotations

import copy
import datetime
import hashlib
import json
import os
import tempfile
from typing import Any, Dict, List, Optional, Tuple

from admin import validate

MAX_BACKUPS = 20
BACKUP_DIR = ".backups"
CATEGORY_TEXT_FIELDS = ("label", "navLabel", "description", "intro")


class Conflict(Exception):
    """The file changed on disk after the panel loaded it."""


class ValidationFailed(Exception):
    def __init__(self, report: Dict[str, List[Dict[str, str]]]) -> None:
        super().__init__("The data has errors.")
        self.report = report


def serialize(data: Any) -> str:
    """Exactly the format the file already uses, so diffs show only real changes."""
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


def hash_bytes(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def load(path: str) -> Tuple[Dict[str, Any], str]:
    with open(path, "rb") as f:
        raw = f.read()
    return json.loads(raw.decode("utf-8")), hash_bytes(raw)


def write_atomic(path: str, data: Any) -> None:
    """Write the whole file or nothing: a crash can never leave half a file."""
    directory = os.path.dirname(path)
    fd, tmp_path = tempfile.mkstemp(dir=directory, prefix=".brands-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(serialize(data))
        os.replace(tmp_path, path)
    except BaseException:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def stamp_updated(old: Dict[str, Any], new: Dict[str, Any], today: datetime.date) -> Dict[str, Any]:
    """Return a copy where each category whose text really changed (or is new)
    carries today's date as `updated`. Unchanged categories keep their old date.
    This feeds the sitemap's lastmod, which must never be bumped without a change.
    """
    result = copy.deepcopy(new)
    old_categories = old.get("categories", {})
    for key, category in result.get("categories", {}).items():
        before = old_categories.get(key)
        changed = before is None or any(before.get(f) != category.get(f) for f in CATEGORY_TEXT_FIELDS)
        if changed:
            category["updated"] = today.isoformat()
        elif "updated" in before:
            category["updated"] = before["updated"]
    return result


def _backup(path: str, raw: bytes, stamp: Optional[str]) -> None:
    folder = os.path.join(os.path.dirname(path), BACKUP_DIR)
    os.makedirs(folder, exist_ok=True)
    name = "brands-%s" % (stamp or datetime.datetime.now().strftime("%Y%m%d-%H%M%S"))
    target = os.path.join(folder, name + ".json")
    counter = 1
    while os.path.exists(target):
        counter += 1
        target = os.path.join(folder, "%s-%d.json" % (name, counter))
    with open(target, "wb") as f:
        f.write(raw)
    for stale in sorted(os.listdir(folder))[:-MAX_BACKUPS]:
        os.unlink(os.path.join(folder, stale))


def save(
    path: str,
    data: Dict[str, Any],
    base_hash: str,
    today: Optional[datetime.date] = None,
    stamp: Optional[str] = None,
) -> Dict[str, Any]:
    """Validate and write `data`. Raises Conflict or ValidationFailed, changing nothing."""
    today = today or datetime.date.today()
    with open(path, "rb") as f:
        raw = f.read()
    if hash_bytes(raw) != base_hash:
        raise Conflict("The file changed since you opened it. Reload the panel.")
    old = json.loads(raw.decode("utf-8"))
    stamped = stamp_updated(old, data, today)
    report = validate.validate(stamped, today)
    if report["errors"]:
        raise ValidationFailed(report)
    _backup(path, raw, stamp)
    write_atomic(path, stamped)
    with open(path, "rb") as f:
        new_hash = hash_bytes(f.read())
    warnings = report["warnings"] + validate.change_warnings(old, stamped)
    return {"hash": new_hash, "data": stamped, "warnings": warnings}


def summarize_changes(old: Dict[str, Any], new: Dict[str, Any]) -> Dict[str, Any]:
    old_brands = {b["slug"]: b for b in old.get("brands", [])}
    new_brands = {b["slug"]: b for b in new.get("brands", [])}
    old_cats = old.get("categories", {})
    new_cats = new.get("categories", {})
    return {
        "brandsAdded": [s for s in new_brands if s not in old_brands],
        "brandsRemoved": [s for s in old_brands if s not in new_brands],
        "brandsChanged": [s for s in new_brands if s in old_brands and new_brands[s] != old_brands[s]],
        "categoriesAdded": [k for k in new_cats if k not in old_cats],
        "categoriesChanged": [k for k in new_cats if k in old_cats and new_cats[k] != old_cats[k]],
        "siteChanged": old.get("site") != new.get("site"),
    }


def default_commit_message(summary: Dict[str, Any]) -> str:
    parts: List[str] = []
    if summary["brandsAdded"]:
        parts.append("add " + ", ".join(summary["brandsAdded"]))
    if summary["brandsRemoved"]:
        parts.append("remove " + ", ".join(summary["brandsRemoved"]))
    if summary["brandsChanged"]:
        parts.append("update " + ", ".join(summary["brandsChanged"]))
    if summary["categoriesAdded"] or summary["categoriesChanged"]:
        parts.append("edit categories " + ", ".join(summary["categoriesAdded"] + summary["categoriesChanged"]))
    if summary["siteChanged"]:
        parts.append("edit site settings")
    message = "Admin panel: " + ("; ".join(parts) if parts else "update site data")
    return message if len(message) <= 100 else message[:97] + "..."
