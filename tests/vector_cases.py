"""Test cases shared by the Python and JavaScript validators.

The expected answers are computed by the Python implementation (admin/validate.py,
admin/datastore.py) and stored in tests/vectors/validate_vectors.json. The
JavaScript validator (netlify/lib/validate.js) must reproduce them exactly.
"""
import copy
import datetime

from admin import datastore, validate
from tests.helpers import sample_data

TODAY = "2026-12-17"

IMPOSSIBLE = object()


def S(path, value):
    return {"op": "set", "path": path, "value": value}


def D(path):
    return {"op": "delete", "path": path}


def COPY(**changes):
    return {"op": "copy_brand", "set": changes}


def brand(key, value):
    return S(["brands", 0, key], value)


def hours(**fields):
    return S(["brands", 0, "hours"], fields)


DETAILED = {"mode": "detailed", "tz": "America/Los_Angeles", "start": "04:00", "end": "20:00", "days": "daily"}

VALIDATE_CASES = [
    ("valid sample", []),
    ("bad contact email", [S(["site", "contactEmail"], "not-an-email")]),
    ("email with trailing newline", [S(["site", "contactEmail"], "a@b.co\n")]),
    ("missing address part", [S(["site", "address", "postalCode"], "")]),
    ("site missing", [D(["site"])]),
    ("featured brand unknown", [S(["site", "featuredBrands"], ["alpha", "ghost"])]),
    ("site wording", [S(["site", "description"], "Call now for help")]),
    ("category intro blank and slug mismatch", [S(["categories", "retail", "intro"], " "), S(["categories", "retail", "slug"], "shops")]),
    ("no categories", [S(["categories"], {})]),
    ("category wording", [S(["categories", "retail", "intro"], "Talk to an agent today")]),
    ("slug uppercase", [brand("slug", "Alpha")]),
    ("slug space", [brand("slug", "al pha")]),
    ("slug empty", [brand("slug", "")]),
    ("slug leading hyphen", [brand("slug", "-alpha")]),
    ("slug underscore", [brand("slug", "alpha_")]),
    ("slug trailing newline", [brand("slug", "alpha\n")]),
    ("duplicate slug", [COPY()]),
    ("second brand ok", [COPY(slug="beta", name="Beta")]),
    ("unknown category", [brand("category", "nope")]),
    ("name empty", [brand("name", "")]),
    ("aliases blank entry", [brand("aliases", ["ok", " "])]),
    ("aliases not a list", [brand("aliases", "alpha")]),
    ("phone null without note", [brand("phone", None), brand("phoneAltNote", "")]),
    ("phone null with note", [brand("phone", None), brand("phoneAltNote", "Alpha publishes no phone number.")]),
    ("phone words", [brand("phone", "call us")]),
    ("phone too short", [brand("phone", "123")]),
    ("phone empty", [brand("phone", "")]),
    ("phone letters", [brand("phone", "800-CALL-NOW")]),
    ("phone trailing newline", [brand("phone", "1-800-555-0100\n")]),
    ("phone paren format", [brand("phone", "(800) 207-7847")]),
    ("phone plus format", [brand("phone", "+1 833-315-8991")]),
    ("phone not a string", [brand("phone", 8005550100)]),
    ("chat type invalid", [brand("chatType", "phone")]),
    ("urls insecure", [brand("chatUrl", "http://alpha.example/help"), brand("sourceUrl", "alpha.example")]),
    ("url with space", [brand("sourceUrl", "https://a.example/x y")]),
    ("url javascript", [brand("sourceUrl", "javascript:alert(1)")]),
    ("url without dot", [brand("sourceUrl", "https://localhost/x")]),
    ("labels empty", [brand("chatLabel", ""), brand("sourceLabel", " ")]),
    ("hours 24/7", [hours(mode="247")]),
    ("hours unspecified empty", [hours(mode="unspecified", text="")]),
    ("hours unspecified ok", [hours(mode="unspecified", text="Weekdays 9 to 5.")]),
    ("hours detailed ok", [S(["brands", 0, "hours"], DETAILED)]),
    ("hours detailed bad start", [S(["brands", 0, "hours"], dict(DETAILED, start="4am"))]),
    ("hours detailed bad end", [S(["brands", 0, "hours"], dict(DETAILED, end="25:00"))]),
    ("hours detailed bad days", [S(["brands", 0, "hours"], dict(DETAILED, days="weekends"))]),
    ("hours detailed bad tz", [S(["brands", 0, "hours"], dict(DETAILED, tz="Pacific"))]),
    ("hours mode unknown", [hours(mode="always")]),
    ("date empty", [brand("verifiedDate", "")]),
    ("date wrong format", [brand("verifiedDate", "10/01/2026")]),
    ("date not real", [brand("verifiedDate", "2026-13-40")]),
    ("date future", [brand("verifiedDate", "2026-12-18")]),
    ("date today", [brand("verifiedDate", "2026-12-17")]),
    ("issue solution empty", [S(["brands", 0, "commonIssues", 1], {"issue": "Refunds", "solution": ""})]),
    ("too few issues", [brand("commonIssues", [{"issue": "a", "solution": "b"}] * 3)]),
    ("too many issues", [brand("commonIssues", [{"issue": "a", "solution": "b"}] * 8)]),
    ("issues not a list", [brand("commonIssues", "none")]),
    ("wording call now", [S(["brands", 0, "commonIssues", 0, "solution"], "Call now and talk to an agent who will fix it.")]),
    ("wording ads policy", [S(["brands", 0, "commonIssues", 0, "solution"], "Use the account recovery form to reset your password.")]),
    ("wording in notes", [brand("phoneNote", "Guaranteed answer"), brand("scamWarningNote", "We are the official line")]),
    ("brands not a list", [S(["brands"], "oops")]),
    ("brand not an object", [S(["brands"], ["oops"])]),
    ("data not an object", [S([], ["x"])]),
]

# (name, old ops, new ops)
CHANGE_CASES = [
    ("phone changed, same date", [], [brand("phone", "1-800-555-0199")]),
    ("date bumped, nothing else", [], [brand("verifiedDate", "2026-12-17")]),
    ("both changed", [], [brand("phone", "1-800-555-0199"), brand("verifiedDate", "2026-12-17")]),
    ("new brand", [], [COPY(slug="beta", name="Beta")]),
    ("hours changed, same date", [], [hours(mode="unspecified", text="New hours.")]),
    ("source changed, same date", [], [brand("sourceUrl", "https://alpha.example/new")]),
    ("note only", [], [brand("scamWarningNote", "Careful.")]),
    ("missing vs null phone note", [D(["brands", 0, "phoneLineLabel"])], [brand("phoneLineLabel", None)]),
]

# (name, old ops, new ops, expected categories' `updated` is read from the result)
STAMP_CASES = [
    ("intro changed", [], [S(["categories", "retail", "intro"], "Rewritten.")]),
    ("unchanged keeps date", [S(["categories", "retail", "updated"], "2026-10-12")], [S(["categories", "retail", "updated"], "2026-10-12")]),
    ("unchanged no date", [], []),
    ("new category", [], [S(["categories", "air"], {"label": "Air", "slug": "air", "description": "d", "intro": "i"})]),
    ("label changed with old date", [S(["categories", "retail", "updated"], "2026-10-12")], [S(["categories", "retail", "updated"], "2026-10-12"), S(["categories", "retail", "label"], "Shops")]),
]

SUMMARY_CASES = [
    ("phone, new brand, category", [], [brand("phone", "1-800-555-0199"), COPY(slug="beta", name="Beta"), S(["categories", "retail", "intro"], "Rewritten.")]),
    ("site only", [], [S(["site", "tagline"], "New tagline")]),
    ("brand removed", [COPY(slug="beta", name="Beta")], []),
    ("nothing", [], []),
]


def apply_ops(base, ops):
    data = copy.deepcopy(base)
    for op in ops:
        if op["op"] == "copy_brand":
            extra = copy.deepcopy(data["brands"][0])
            extra.update(op["set"])
            data["brands"].append(extra)
            continue
        path = op["path"]
        if not path:
            data = copy.deepcopy(op["value"])
            continue
        target = data
        for key in path[:-1]:
            target = target[key]
        if op["op"] == "set":
            target[path[-1]] = copy.deepcopy(op["value"])
        else:
            target.pop(path[-1], None)
    return data


def _date(text):
    return datetime.date.fromisoformat(text)


def compute_validate(ops):
    data = apply_ops(sample_data(), ops)
    report = validate.validate(data, _date(TODAY))
    return {"errors": report["errors"], "warnings": report["warnings"]}


def compute_change(old_ops, new_ops):
    base = sample_data()
    return validate.change_warnings(apply_ops(base, old_ops), apply_ops(base, new_ops))


def compute_stamp(old_ops, new_ops):
    base = sample_data()
    stamped = datastore.stamp_updated(apply_ops(base, old_ops), apply_ops(base, new_ops), _date(TODAY))
    return {key: cat.get("updated") for key, cat in stamped["categories"].items()}


def compute_summary(old_ops, new_ops):
    base = sample_data()
    summary = datastore.summarize_changes(apply_ops(base, old_ops), apply_ops(base, new_ops))
    return {"summary": summary, "message": datastore.default_commit_message(summary)}


def build_vectors():
    return {
        "today": TODAY,
        "base": sample_data(),
        "validate": [{"name": n, "ops": ops, "expect": compute_validate(ops)} for n, ops in VALIDATE_CASES],
        "change": [{"name": n, "old": o, "new": nw, "expect": compute_change(o, nw)} for n, o, nw in CHANGE_CASES],
        "stamp": [{"name": n, "old": o, "new": nw, "expect": compute_stamp(o, nw)} for n, o, nw in STAMP_CASES],
        "summary": [{"name": n, "old": o, "new": nw, "expect": compute_summary(o, nw)} for n, o, nw in SUMMARY_CASES],
    }


if __name__ == "__main__":
    import json
    import os

    target = os.path.join(os.path.dirname(__file__), "vectors", "validate_vectors.json")
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "w", encoding="utf-8") as f:
        json.dump(build_vectors(), f, indent=1, ensure_ascii=False)
        f.write("\n")
    print("wrote", target)
