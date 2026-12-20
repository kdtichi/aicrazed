import datetime
import json
import os
import tempfile
import unittest

from admin import datastore
from tests.helpers import read_text, sample_data

TODAY = datetime.date(2026, 12, 17)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class StoreTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, "data", "brands.json")
        os.makedirs(os.path.dirname(self.path))
        datastore.write_atomic(self.path, sample_data())
        self.data, self.hash = datastore.load(self.path)


class SerializeTest(unittest.TestCase):
    def test_real_file_round_trips_byte_for_byte(self):
        path = os.path.join(ROOT, "data", "brands.json")
        with open(path, encoding="utf-8") as f:
            raw = f.read()
        self.assertEqual(datastore.serialize(json.loads(raw)), raw)


class LoadSaveTest(StoreTestCase):
    def test_save_writes_changes_and_returns_new_hash(self):
        data = sample_data()
        data["brands"][0]["phoneNote"] = "Weekdays only."
        result = datastore.save(self.path, data, self.hash, today=TODAY)
        loaded, new_hash = datastore.load(self.path)
        self.assertEqual(loaded["brands"][0]["phoneNote"], "Weekdays only.")
        self.assertEqual(result["hash"], new_hash)
        self.assertNotEqual(new_hash, self.hash)

    def test_stale_hash_is_a_conflict_and_changes_nothing(self):
        datastore.write_atomic(self.path, sample_data())  # same content...
        with open(self.path, "a", encoding="utf-8") as f:
            f.write(" ")  # ...then changed outside the panel
        before = read_text(self.path)
        with self.assertRaises(datastore.Conflict):
            datastore.save(self.path, sample_data(), self.hash, today=TODAY)
        self.assertEqual(read_text(self.path), before)

    def test_invalid_data_is_refused_and_changes_nothing(self):
        data = sample_data()
        data["brands"][0]["phone"] = "not a phone"
        before = read_text(self.path)
        with self.assertRaises(datastore.ValidationFailed) as ctx:
            datastore.save(self.path, data, self.hash, today=TODAY)
        self.assertTrue(ctx.exception.report["errors"])
        self.assertEqual(read_text(self.path), before)

    def test_save_keeps_a_backup_of_the_previous_file(self):
        before = read_text(self.path)
        data = sample_data()
        data["brands"][0]["phoneNote"] = "Changed."
        datastore.save(self.path, data, self.hash, today=TODAY)
        backup_dir = os.path.join(os.path.dirname(self.path), ".backups")
        backups = os.listdir(backup_dir)
        self.assertEqual(len(backups), 1)
        self.assertEqual(read_text(os.path.join(backup_dir, backups[0])), before)

    def test_only_the_newest_backups_are_kept(self):
        for i in range(datastore.MAX_BACKUPS + 5):
            data, current = datastore.load(self.path)
            data["brands"][0]["phoneNote"] = "v%d" % i
            datastore.save(self.path, data, current, today=TODAY, stamp="20261217-0000%02d" % i)
        backup_dir = os.path.join(os.path.dirname(self.path), ".backups")
        self.assertEqual(len(os.listdir(backup_dir)), datastore.MAX_BACKUPS)

    def test_unknown_keys_are_preserved(self):
        data = sample_data()
        data["brands"][0]["somethingNew"] = {"keep": True}
        datastore.save(self.path, data, self.hash, today=TODAY)
        loaded, _ = datastore.load(self.path)
        self.assertEqual(loaded["brands"][0]["somethingNew"], {"keep": True})

    def test_save_does_not_modify_its_argument(self):
        data = sample_data()
        data["categories"]["retail"]["intro"] = "New intro."
        snapshot = json.dumps(data, sort_keys=True)
        datastore.save(self.path, data, self.hash, today=TODAY)
        self.assertEqual(json.dumps(data, sort_keys=True), snapshot)


class UpdatedStampTest(unittest.TestCase):
    def test_changed_category_text_gets_todays_date(self):
        old, new = sample_data(), sample_data()
        new["categories"]["retail"]["intro"] = "Rewritten."
        stamped = datastore.stamp_updated(old, new, TODAY)
        self.assertEqual(stamped["categories"]["retail"]["updated"], "2026-12-17")

    def test_unchanged_category_keeps_its_date(self):
        old = sample_data()
        old["categories"]["retail"]["updated"] = "2026-10-12"
        new = sample_data()
        new["categories"]["retail"]["updated"] = "2026-10-12"
        stamped = datastore.stamp_updated(old, new, TODAY)
        self.assertEqual(stamped["categories"]["retail"]["updated"], "2026-10-12")

    def test_unchanged_category_without_date_gets_none(self):
        stamped = datastore.stamp_updated(sample_data(), sample_data(), TODAY)
        self.assertNotIn("updated", stamped["categories"]["retail"])

    def test_new_category_gets_todays_date(self):
        old, new = sample_data(), sample_data()
        new["categories"]["air"] = {"label": "Air", "slug": "air", "description": "d", "intro": "i"}
        stamped = datastore.stamp_updated(old, new, TODAY)
        self.assertEqual(stamped["categories"]["air"]["updated"], "2026-12-17")


class SummaryTest(unittest.TestCase):
    def test_summary_lists_changed_added_and_removed_brands(self):
        old = sample_data()
        new = sample_data()
        new["brands"][0]["phone"] = "1-800-555-0199"
        beta = dict(new["brands"][0], slug="beta", name="Beta")
        new["brands"].append(beta)
        new["categories"]["retail"]["intro"] = "Rewritten."
        summary = datastore.summarize_changes(old, new)
        self.assertEqual(summary["brandsChanged"], ["alpha"])
        self.assertEqual(summary["brandsAdded"], ["beta"])
        self.assertEqual(summary["brandsRemoved"], [])
        self.assertEqual(summary["categoriesChanged"], ["retail"])
        self.assertFalse(summary["siteChanged"])

    def test_default_commit_message_names_what_changed(self):
        old, new = sample_data(), sample_data()
        new["brands"][0]["phone"] = "1-800-555-0199"
        message = datastore.default_commit_message(datastore.summarize_changes(old, new))
        self.assertIn("Alpha".lower(), message.lower())
        self.assertLessEqual(len(message), 100)


if __name__ == "__main__":
    unittest.main()
