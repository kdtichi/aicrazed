import datetime
import json
import os
import tempfile
import unittest

from admin import check
from tests.helpers import sample_data

TODAY = datetime.date(2026, 12, 17)


class CheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, "brands.json")

    def write(self, data):
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump(data, f)

    def test_valid_data_passes(self):
        self.write(sample_data())
        errors, warnings = check.check(self.path, TODAY)
        self.assertEqual((errors, warnings), ([], []))
        self.assertEqual(check.main([self.path]), 0)

    def test_errors_fail_the_build(self):
        data = sample_data()
        data["brands"][0]["phone"] = "call us"
        self.write(data)
        self.assertEqual(check.main([self.path]), 1)

    def test_warnings_do_not_fail_the_build(self):
        data = sample_data()
        data["brands"][0]["phone"] = None
        self.write(data)
        errors, warnings = check.check(self.path, TODAY)
        self.assertEqual(errors, [])
        self.assertTrue(warnings)
        self.assertEqual(check.main([self.path]), 0)

    def test_tomorrow_is_allowed_but_not_the_day_after(self):
        data = sample_data()
        data["brands"][0]["verifiedDate"] = "2026-12-18"
        self.write(data)
        self.assertEqual(check.check(self.path, TODAY)[0], [])
        data["brands"][0]["verifiedDate"] = "2026-12-19"
        self.write(data)
        self.assertEqual([e["path"] for e in check.check(self.path, TODAY)[0]], ["brands[alpha].verifiedDate"])

    def test_unreadable_or_broken_file_fails(self):
        self.assertEqual(check.main([os.path.join(self.tmp.name, "missing.json")]), 1)
        with open(self.path, "w", encoding="utf-8") as f:
            f.write("{not json")
        self.assertEqual(check.main([self.path]), 1)

    def test_the_real_data_file_passes(self):
        self.assertEqual(check.main([check.DEFAULT_PATH]), 0)


if __name__ == "__main__":
    unittest.main()
