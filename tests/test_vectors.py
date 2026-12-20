import json
import os
import unittest

from tests import vector_cases

PATH = os.path.join(os.path.dirname(__file__), "vectors", "validate_vectors.json")


class VectorsTest(unittest.TestCase):
    def test_stored_vectors_match_the_python_validator(self):
        """If this fails, the validator changed: regenerate with `python3 -m tests.vector_cases`
        and make sure the JavaScript validator still passes the new vectors."""
        with open(PATH, encoding="utf-8") as f:
            stored = json.load(f)
        self.assertEqual(stored, json.loads(json.dumps(vector_cases.build_vectors())))

    def test_cases_cover_errors_warnings_and_clean_runs(self):
        built = vector_cases.build_vectors()
        reports = [c["expect"] for c in built["validate"]]
        self.assertTrue(any(not r["errors"] and not r["warnings"] for r in reports))
        self.assertTrue(any(r["errors"] for r in reports))
        self.assertTrue(any(r["warnings"] for r in reports))


if __name__ == "__main__":
    unittest.main()
