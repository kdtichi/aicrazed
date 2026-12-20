import base64
import json
import os
import unittest

from tools import make_admin_secrets as tool

VECTORS = os.path.join(os.path.dirname(__file__), "vectors", "auth_vectors.json")
PASSWORD = "correct horse battery"
SALT = bytes(range(16))
ITERATIONS = 1000


class AdminToolsTest(unittest.TestCase):
    def test_hash_matches_the_vector_the_javascript_verifies(self):
        with open(VECTORS, encoding="utf-8") as f:
            stored = json.load(f)
        self.assertEqual(tool.make_hash(PASSWORD, SALT, ITERATIONS), stored["hash"])
        self.assertEqual(stored["password"], PASSWORD)
        self.assertEqual(stored["iterations"], ITERATIONS)

    def test_hash_format_and_randomness(self):
        first, second = tool.make_hash("a long enough password"), tool.make_hash("a long enough password")
        self.assertTrue(first.startswith("pbkdf2$%d$" % tool.ITERATIONS))
        self.assertEqual(len(first.split("$")), 4)
        self.assertNotEqual(first, second)

    def test_totp_secret_is_20_bytes_of_valid_base32(self):
        secret = tool.make_totp_secret()
        padded = secret + "=" * (-len(secret) % 8)
        self.assertEqual(len(base64.b32decode(padded)), 20)

    def test_session_secret_is_long(self):
        self.assertGreaterEqual(len(tool.make_session_secret()), 48)

    def test_otpauth_uri(self):
        self.assertIn("secret=ABC", tool.otpauth_uri("rameez", "ABC"))


if __name__ == "__main__":
    unittest.main()
