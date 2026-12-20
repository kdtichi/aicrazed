import copy
import datetime
import json
import os
import unittest

from admin import validate as v
from tests.helpers import sample_data

TODAY = datetime.date(2026, 12, 17)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def error_paths(data):
    return [e["path"] for e in v.validate(data, TODAY)["errors"]]


def warning_paths(data):
    return [w["path"] for w in v.validate(data, TODAY)["warnings"]]


def with_brand(**changes):
    data = sample_data()
    data["brands"][0].update(changes)
    return data


class RealDataTest(unittest.TestCase):
    def test_current_site_data_has_no_errors(self):
        with open(os.path.join(ROOT, "data", "brands.json"), encoding="utf-8") as f:
            data = json.load(f)
        self.assertEqual(v.validate(data, TODAY)["errors"], [])


class SiteAndCategoryTest(unittest.TestCase):
    def test_valid_sample_has_no_errors(self):
        self.assertEqual(v.validate(sample_data(), TODAY)["errors"], [])

    def test_bad_contact_email(self):
        data = sample_data()
        data["site"]["contactEmail"] = "not-an-email"
        self.assertIn("site.contactEmail", error_paths(data))

    def test_missing_address_part(self):
        data = sample_data()
        data["site"]["address"]["postalCode"] = ""
        self.assertIn("site.address.postalCode", error_paths(data))

    def test_featured_brand_must_exist(self):
        data = sample_data()
        data["site"]["featuredBrands"] = ["alpha", "ghost"]
        self.assertIn("site.featuredBrands", error_paths(data))

    def test_category_needs_text_and_matching_slug(self):
        data = sample_data()
        data["categories"]["retail"]["intro"] = " "
        data["categories"]["retail"]["slug"] = "shops"
        paths = error_paths(data)
        self.assertIn("categories[retail].intro", paths)
        self.assertIn("categories[retail].slug", paths)


class BrandBasicsTest(unittest.TestCase):
    def test_bad_slug(self):
        for slug in ("Alpha", "al pha", "", "-alpha", "alpha_"):
            with self.subTest(slug=slug):
                self.assertIn("brands[%s].slug" % slug, error_paths(with_brand(slug=slug)))

    def test_duplicate_slug(self):
        data = sample_data()
        data["brands"].append(copy.deepcopy(data["brands"][0]))
        self.assertIn("brands[alpha].slug", error_paths(data))

    def test_unknown_category(self):
        self.assertIn("brands[alpha].category", error_paths(with_brand(category="nope")))

    def test_name_required(self):
        self.assertIn("brands[alpha].name", error_paths(with_brand(name="")))

    def test_aliases_must_be_non_empty_strings(self):
        self.assertIn("brands[alpha].aliases", error_paths(with_brand(aliases=["ok", " "])))
        self.assertIn("brands[alpha].aliases", error_paths(with_brand(aliases="alpha")))


class PhoneAndChannelTest(unittest.TestCase):
    def test_null_phone_is_allowed_but_asks_for_an_explanation(self):
        data = with_brand(phone=None, phoneAltNote="")
        self.assertEqual(error_paths(data), [])
        self.assertIn("brands[alpha].phoneAltNote", warning_paths(data))

    def test_null_phone_with_explanation_is_clean(self):
        data = with_brand(phone=None, phoneAltNote="Alpha publishes no phone number.")
        self.assertNotIn("brands[alpha].phoneAltNote", warning_paths(data))

    def test_phone_must_look_like_a_phone_number(self):
        for phone in ("call us", "123", "", "800-CALL-NOW"):
            with self.subTest(phone=phone):
                self.assertIn("brands[alpha].phone", error_paths(with_brand(phone=phone)))

    def test_phone_formats_are_accepted(self):
        for phone in ("1-800-555-0100", "(800) 207-7847", "800-221-1212", "+1 833-315-8991"):
            with self.subTest(phone=phone):
                self.assertNotIn("brands[alpha].phone", error_paths(with_brand(phone=phone)))

    def test_chat_type_is_restricted(self):
        self.assertIn("brands[alpha].chatType", error_paths(with_brand(chatType="phone")))

    def test_urls_must_be_https(self):
        data = with_brand(chatUrl="http://alpha.example/help", sourceUrl="alpha.example")
        paths = error_paths(data)
        self.assertIn("brands[alpha].chatUrl", paths)
        self.assertIn("brands[alpha].sourceUrl", paths)

    def test_url_with_spaces_or_scripts_is_rejected(self):
        self.assertIn("brands[alpha].sourceUrl", error_paths(with_brand(sourceUrl="https://a.example/x y")))
        self.assertIn("brands[alpha].sourceUrl", error_paths(with_brand(sourceUrl="javascript:alert(1)")))


class HoursTest(unittest.TestCase):
    def test_247_needs_nothing_else(self):
        self.assertEqual(error_paths(with_brand(hours={"mode": "247"})), [])

    def test_unspecified_needs_text(self):
        self.assertIn("brands[alpha].hours.text", error_paths(with_brand(hours={"mode": "unspecified", "text": ""})))

    def test_detailed_needs_valid_fields(self):
        hours = {"mode": "detailed", "tz": "America/Los_Angeles", "start": "04:00", "end": "20:00", "days": "daily"}
        self.assertEqual(error_paths(with_brand(hours=hours)), [])
        for field, bad in (("start", "4am"), ("end", "25:00"), ("days", "weekends"), ("tz", "Pacific")):
            with self.subTest(field=field):
                broken = dict(hours, **{field: bad})
                self.assertIn("brands[alpha].hours.%s" % field, error_paths(with_brand(hours=broken)))

    def test_unknown_mode(self):
        self.assertIn("brands[alpha].hours.mode", error_paths(with_brand(hours={"mode": "always"})))


class DatesAndIssuesTest(unittest.TestCase):
    def test_verified_date_format_and_future(self):
        for date in ("", "10/01/2026", "2026-13-40", "2026-12-18"):
            with self.subTest(date=date):
                self.assertIn("brands[alpha].verifiedDate", error_paths(with_brand(verifiedDate=date)))
        self.assertNotIn("brands[alpha].verifiedDate", error_paths(with_brand(verifiedDate="2026-12-17")))

    def test_issue_needs_text_and_solution(self):
        data = sample_data()
        data["brands"][0]["commonIssues"][1] = {"issue": "Refunds", "solution": ""}
        self.assertIn("brands[alpha].commonIssues[1].solution", error_paths(data))

    def test_issue_count_outside_5_to_7_is_a_warning_not_an_error(self):
        data = sample_data()
        data["brands"][0]["commonIssues"] = data["brands"][0]["commonIssues"][:3]
        self.assertEqual(error_paths(data), [])
        self.assertIn("brands[alpha].commonIssues", warning_paths(data))


class WordingWarningsTest(unittest.TestCase):
    def test_pretending_to_be_the_company_is_flagged(self):
        data = sample_data()
        data["brands"][0]["commonIssues"][0]["solution"] = "Call now and talk to an agent who will fix it."
        self.assertIn("brands[alpha].commonIssues[0].solution", warning_paths(data))

    def test_ads_policy_sensitive_wording_is_flagged_separately(self):
        data = sample_data()
        data["brands"][0]["commonIssues"][0]["solution"] = "Use the account recovery form to reset your password."
        found = [w for w in v.validate(data, TODAY)["warnings"] if w.get("kind") == "ads-policy"]
        self.assertTrue(found)

    def test_plain_wording_is_clean(self):
        self.assertEqual(v.validate(sample_data(), TODAY)["warnings"], [])


class ChangeWarningsTest(unittest.TestCase):
    def test_changed_contact_details_without_new_date(self):
        old = sample_data()
        new = sample_data()
        new["brands"][0]["phone"] = "1-800-555-0199"
        paths = [w["path"] for w in v.change_warnings(old, new)]
        self.assertIn("brands[alpha].verifiedDate", paths)

    def test_date_bumped_without_any_change(self):
        old = sample_data()
        new = sample_data()
        new["brands"][0]["verifiedDate"] = "2026-12-17"
        warnings = v.change_warnings(old, new)
        self.assertEqual([w["path"] for w in warnings], ["brands[alpha].verifiedDate"])

    def test_change_and_new_date_together_is_fine(self):
        old = sample_data()
        new = sample_data()
        new["brands"][0]["phone"] = "1-800-555-0199"
        new["brands"][0]["verifiedDate"] = "2026-12-17"
        self.assertEqual(v.change_warnings(old, new), [])

    def test_new_brand_has_no_change_warning(self):
        old = sample_data()
        new = sample_data()
        extra = copy.deepcopy(new["brands"][0])
        extra["slug"] = "beta"
        new["brands"].append(extra)
        self.assertEqual(v.change_warnings(old, new), [])

    def test_inputs_are_not_modified(self):
        old, new = sample_data(), sample_data()
        new["brands"][0]["phone"] = "1-800-555-0199"
        before = copy.deepcopy((old, new))
        v.change_warnings(old, new)
        v.validate(new, TODAY)
        self.assertEqual((old, new), before)


if __name__ == "__main__":
    unittest.main()
