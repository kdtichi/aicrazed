"""Validation for data/brands.json, used by the admin panel.

Errors block saving. Warnings are advisory and never block. Every function here
is pure: arguments are never modified.
"""
from __future__ import annotations

import datetime
import re
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

Issue = Dict[str, str]
Report = Dict[str, List[Issue]]

SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
TIME_RE = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
TZ_RE = re.compile(r"^[A-Za-z_]+(?:/[A-Za-z_]+){1,2}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
PHONE_CHARS_RE = re.compile(r"^[0-9 ()+.\-]+$")

CHAT_TYPES = ("chat", "form", "none")
HOURS_MODES = ("247", "unspecified", "detailed")
HOURS_DAYS = ("daily", "weekdays")
ADDRESS_FIELDS = ("streetAddress", "addressLocality", "postalCode", "addressCountry")
ISSUES_MIN = 5
ISSUES_MAX = 7
MIN_PHONE_DIGITS = 10
MAX_PHONE_DIGITS = 15

# Changing any of these means the company's published contact details changed,
# so "last checked" must be re-confirmed.
CONTACT_FIELDS = (
    "phone",
    "phoneNote",
    "phoneAltNote",
    "phoneLineLabel",
    "chatType",
    "chatUrl",
    "hours",
    "sourceUrl",
)

# Wording that makes a page read as if aicrazed IS the company or provides support.
WORDING_PHRASES = (
    "official support line",
    "call support now",
    "call now",
    "talk to an agent",
    "we'll fix",
    "we will fix",
    "guaranteed",
    "we are the official",
)

# Wording Google Ads treats as third-party technical support.
ADS_POLICY_PHRASES = (
    "account recovery",
    "recover your account",
    "reset your password",
    "password reset",
    "unlock your account",
    "login support",
    "locked out",
)


def _issue(path: str, message: str, kind: Optional[str] = None) -> Issue:
    found: Issue = {"path": path, "message": message}
    if kind:
        found["kind"] = kind
    return found


def _is_text(value: Any) -> bool:
    return isinstance(value, str) and value.strip() != ""


def _is_https_url(value: Any) -> bool:
    if not isinstance(value, str) or re.search(r"\s", value):
        return False
    parsed = urlparse(value)
    return parsed.scheme == "https" and bool(parsed.netloc) and "." in parsed.netloc


def _phone_ok(value: Any) -> bool:
    if not isinstance(value, str) or not PHONE_CHARS_RE.fullmatch(value):
        return False
    digits = sum(ch.isdigit() for ch in value)
    return MIN_PHONE_DIGITS <= digits <= MAX_PHONE_DIGITS


def _date_problem(value: Any, today: datetime.date) -> Optional[str]:
    if not isinstance(value, str) or not DATE_RE.fullmatch(value):
        return "Use the date format YYYY-MM-DD."
    try:
        parsed = datetime.datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        return "That is not a real date."
    if parsed > today:
        return "The 'last checked' date cannot be in the future."
    return None


def _scan_wording(path: str, text: Any) -> List[Issue]:
    if not isinstance(text, str):
        return []
    lowered = text.lower()
    found = [
        _issue(path, "Reads as if aicrazed is the company or provides support: \"%s\"." % p, "wording")
        for p in WORDING_PHRASES
        if p in lowered
    ]
    found += [
        _issue(path, "Google Ads may treat \"%s\" help as third-party tech support." % p, "ads-policy")
        for p in ADS_POLICY_PHRASES
        if p in lowered
    ]
    return found


def _validate_site(site: Any, brand_slugs: List[str]) -> Report:
    errors: List[Issue] = []
    warnings: List[Issue] = []
    if not isinstance(site, dict):
        return {"errors": [_issue("site", "Site settings are missing.")], "warnings": []}
    for field in ("name", "domain", "tagline", "description"):
        if not _is_text(site.get(field)):
            errors.append(_issue("site.%s" % field, "This cannot be empty."))
    if not EMAIL_RE.fullmatch(str(site.get("contactEmail", ""))):
        errors.append(_issue("site.contactEmail", "Enter a valid email address."))
    address = site.get("address")
    for field in ADDRESS_FIELDS:
        if not isinstance(address, dict) or not _is_text(address.get(field)):
            errors.append(_issue("site.address.%s" % field, "This cannot be empty."))
    featured = site.get("featuredBrands", [])
    unknown = [s for s in featured if s not in brand_slugs] if isinstance(featured, list) else ["?"]
    if unknown:
        errors.append(_issue("site.featuredBrands", "Not a listed brand: %s." % ", ".join(map(str, unknown))))
    warnings += _scan_wording("site.description", site.get("description"))
    return {"errors": errors, "warnings": warnings}


def _validate_categories(categories: Any) -> Report:
    errors: List[Issue] = []
    warnings: List[Issue] = []
    if not isinstance(categories, dict) or not categories:
        return {"errors": [_issue("categories", "At least one category is required.")], "warnings": []}
    for key, cat in categories.items():
        base = "categories[%s]" % key
        if not isinstance(cat, dict):
            errors.append(_issue(base, "This category is malformed."))
            continue
        if cat.get("slug") != key:
            errors.append(_issue(base + ".slug", "The slug must equal the category key (%s)." % key))
        for field in ("label", "description", "intro"):
            if not _is_text(cat.get(field)):
                errors.append(_issue("%s.%s" % (base, field), "This cannot be empty."))
            else:
                warnings += _scan_wording("%s.%s" % (base, field), cat[field])
    return {"errors": errors, "warnings": warnings}


def _validate_hours(base: str, hours: Any) -> List[Issue]:
    if not isinstance(hours, dict) or hours.get("mode") not in HOURS_MODES:
        return [_issue(base + ".mode", "Choose 24/7, a written note, or a daily window.")]
    errors: List[Issue] = []
    mode = hours["mode"]
    if mode == "unspecified" and not _is_text(hours.get("text")):
        errors.append(_issue(base + ".text", "Write what is known about the hours."))
    if mode == "detailed":
        if not TZ_RE.fullmatch(str(hours.get("tz", ""))):
            errors.append(_issue(base + ".tz", "Use a time zone name such as America/New_York."))
        for field in ("start", "end"):
            if not TIME_RE.fullmatch(str(hours.get(field, ""))):
                errors.append(_issue("%s.%s" % (base, field), "Use 24-hour time such as 09:00."))
        if hours.get("days") not in HOURS_DAYS:
            errors.append(_issue(base + ".days", "Choose daily or weekdays."))
    return errors


def _validate_issues(base: str, issues: Any) -> Report:
    errors: List[Issue] = []
    warnings: List[Issue] = []
    if not isinstance(issues, list):
        return {"errors": [_issue(base, "Common issues must be a list.")], "warnings": []}
    if not ISSUES_MIN <= len(issues) <= ISSUES_MAX:
        warnings.append(_issue(base, "Aim for %d to %d common issues (there are %d)." % (ISSUES_MIN, ISSUES_MAX, len(issues))))
    for i, item in enumerate(issues):
        item_base = "%s[%d]" % (base, i)
        for field in ("issue", "solution"):
            text = item.get(field) if isinstance(item, dict) else None
            if not _is_text(text):
                errors.append(_issue("%s.%s" % (item_base, field), "This cannot be empty."))
            else:
                warnings += _scan_wording("%s.%s" % (item_base, field), text)
    return {"errors": errors, "warnings": warnings}


def _validate_brand(brand: Any, categories: Dict[str, Any], seen: List[str], today: datetime.date) -> Report:
    slug = brand.get("slug", "") if isinstance(brand, dict) else ""
    base = "brands[%s]" % slug
    if not isinstance(brand, dict):
        return {"errors": [_issue(base, "This brand is malformed.")], "warnings": []}
    errors: List[Issue] = []
    warnings: List[Issue] = []

    if not isinstance(slug, str) or not SLUG_RE.fullmatch(slug):
        errors.append(_issue(base + ".slug", "Use lowercase letters, numbers and single hyphens only."))
    elif slug in seen:
        errors.append(_issue(base + ".slug", "Another brand already uses this slug."))
    if not _is_text(brand.get("name")):
        errors.append(_issue(base + ".name", "This cannot be empty."))
    if brand.get("category") not in categories:
        errors.append(_issue(base + ".category", "Choose one of the existing categories."))

    aliases = brand.get("aliases")
    if not isinstance(aliases, list) or not all(_is_text(a) for a in aliases):
        errors.append(_issue(base + ".aliases", "Aliases must be a list of non-empty phrases."))

    phone = brand.get("phone")
    if phone is None:
        if not _is_text(brand.get("phoneAltNote")):
            warnings.append(_issue(base + ".phoneAltNote", "Say why there is no phone number (for example, quote the company)."))
    elif not _phone_ok(phone):
        errors.append(_issue(base + ".phone", "Enter a real number (10 to 15 digits), or tick 'No public phone number'."))

    if brand.get("chatType") not in CHAT_TYPES:
        errors.append(_issue(base + ".chatType", "Choose chat, contact form or help center only."))
    for field in ("chatUrl", "sourceUrl"):
        if not _is_https_url(brand.get(field)):
            errors.append(_issue("%s.%s" % (base, field), "Enter a full https:// address with no spaces."))
    for field in ("chatLabel", "sourceLabel"):
        if not _is_text(brand.get(field)):
            errors.append(_issue("%s.%s" % (base, field), "This cannot be empty."))

    errors += _validate_hours(base + ".hours", brand.get("hours"))

    problem = _date_problem(brand.get("verifiedDate"), today)
    if problem:
        errors.append(_issue(base + ".verifiedDate", problem))

    issues_report = _validate_issues(base + ".commonIssues", brand.get("commonIssues"))
    errors += issues_report["errors"]
    warnings += issues_report["warnings"]
    for field in ("phoneNote", "phoneAltNote", "scamWarningNote", "chatLabel", "phoneLineLabel"):
        warnings += _scan_wording("%s.%s" % (base, field), brand.get(field))
    return {"errors": errors, "warnings": warnings}


def validate(data: Any, today: Optional[datetime.date] = None) -> Report:
    """Check the whole dataset. Never raises on malformed input."""
    today = today or datetime.date.today()
    if not isinstance(data, dict):
        return {"errors": [_issue("", "The data file is not a JSON object.")], "warnings": []}
    brands = data.get("brands") if isinstance(data.get("brands"), list) else []
    categories = data.get("categories") if isinstance(data.get("categories"), dict) else {}
    slugs = [b.get("slug") for b in brands if isinstance(b, dict)]

    parts = [_validate_site(data.get("site"), slugs), _validate_categories(data.get("categories"))]
    seen: List[str] = []
    for brand in brands:
        parts.append(_validate_brand(brand, categories, seen, today))
        if isinstance(brand, dict) and isinstance(brand.get("slug"), str):
            seen.append(brand["slug"])
    return {
        "errors": [e for p in parts for e in p["errors"]],
        "warnings": [w for p in parts for w in p["warnings"]],
    }


def change_warnings(old: Any, new: Any) -> List[Issue]:
    """Warn when 'last checked' and the contact details disagree about what changed."""
    old_by_slug = {b.get("slug"): b for b in (old or {}).get("brands", []) if isinstance(b, dict)}
    found: List[Issue] = []
    for brand in (new or {}).get("brands", []):
        before = old_by_slug.get(brand.get("slug")) if isinstance(brand, dict) else None
        if before is None:
            continue
        path = "brands[%s].verifiedDate" % brand["slug"]
        contact_changed = any(before.get(f) != brand.get(f) for f in CONTACT_FIELDS)
        date_changed = before.get("verifiedDate") != brand.get("verifiedDate")
        if contact_changed and not date_changed:
            found.append(_issue(path, "Contact details changed but 'last checked' did not. Recheck the company's page and update the date.", "dates"))
        elif date_changed and not contact_changed:
            found.append(_issue(path, "'Last checked' changed but no contact detail did. Only do this if you really rechecked the company's page today.", "dates"))
    return found
