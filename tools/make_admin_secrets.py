"""Create the secrets the hosted admin page needs.

Run on your own computer: python3 tools/make_admin_secrets.py
Passwords are typed here (hidden) and never printed or sent anywhere. The output
is pasted into Netlify's environment variables (see docs/admin-setup.md).
"""
from __future__ import annotations

import base64
import getpass
import hashlib
import json
import os
import secrets
import sys
from typing import Dict, Optional

ITERATIONS = 600000
MIN_PASSWORD_LENGTH = 12


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def make_hash(password: str, salt: Optional[bytes] = None, iterations: int = ITERATIONS) -> str:
    """pbkdf2$<iterations>$<salt>$<hash>, the format netlify/lib/auth.js verifies."""
    salt = salt if salt is not None else os.urandom(16)
    derived = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations, 32)
    return "pbkdf2$%d$%s$%s" % (iterations, b64url(salt), b64url(derived))


def make_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def otpauth_uri(user: str, secret: str) -> str:
    return "otpauth://totp/aicrazed:%s?secret=%s&issuer=aicrazed" % (user, secret)


def make_session_secret() -> str:
    return secrets.token_urlsafe(48)


def _ask_password(user: str) -> str:
    while True:
        first = getpass.getpass("Password for %s (at least %d characters): " % (user, MIN_PASSWORD_LENGTH))
        if len(first) < MIN_PASSWORD_LENGTH:
            print("Too short. Use a long passphrase, for example four random words.")
            continue
        if getpass.getpass("Type it again: ") != first:
            print("They did not match. Try again.")
            continue
        return first


def main() -> int:
    users: Dict[str, Dict[str, str]] = {}
    print("Add the people who may sign in. Leave the name blank when you are done.\n")
    while True:
        name = input("Username: ").strip().lower()
        if not name:
            break
        if name in users:
            print("Already added.")
            continue
        entry = {"hash": make_hash(_ask_password(name))}
        if input("Require a 6-digit authenticator code for %s? [Y/n] " % name).strip().lower() != "n":
            secret = make_totp_secret()
            entry["totp"] = secret
            print("\n  Add this to the authenticator app (Google Authenticator, 1Password, Authy...):")
            print("  Setup key: %s" % secret)
            print("  Or this link: %s\n" % otpauth_uri(name, secret))
        users[name] = entry
    if not users:
        print("No users added.")
        return 1
    print("\n" + "=" * 70)
    print("Paste these into Netlify > Site configuration > Environment variables:\n")
    print("ADMIN_USERS=" + json.dumps(users, separators=(",", ":")))
    print("SESSION_SECRET=" + make_session_secret())
    print("=" * 70)
    print("Keep this output private. Clear your terminal afterwards.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
