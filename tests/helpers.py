"""Shared fixtures for the admin panel tests."""
import copy
import os
import subprocess

_BASE_DATA = {
    "site": {
        "name": "aicrazed",
        "domain": "example.com",
        "tagline": "Find the real support number.",
        "description": "An independent guide.",
        "contactEmail": "help@example.com",
        "address": {
            "streetAddress": "1 Test Street",
            "addressLocality": "New Delhi",
            "postalCode": "110025",
            "addressCountry": "IN",
        },
        "featuredBrands": ["alpha"],
    },
    "categories": {
        "retail": {
            "label": "Retail",
            "slug": "retail",
            "description": "Shops.",
            "intro": "About retail support.",
        }
    },
    "brands": [
        {
            "slug": "alpha",
            "name": "Alpha",
            "category": "retail",
            "aliases": ["alpha help"],
            "phone": "1-800-555-0100",
            "phoneNote": "",
            "phoneAltNote": "",
            "chatType": "chat",
            "chatUrl": "https://alpha.example/help",
            "chatLabel": "Alpha help",
            "hours": {"mode": "247"},
            "verifiedDate": "2026-10-01",
            "sourceUrl": "https://alpha.example/contact",
            "sourceLabel": "Alpha contact page",
            "commonIssues": [
                {"issue": "Issue {}".format(i), "solution": "Check the order page first, then contact them."}
                for i in range(5)
            ],
            "avgWaitTime": "",
            "bestTimeToCall": "",
            "scamWarningNote": "",
        }
    ],
}


def sample_data():
    """A fresh, valid dataset. Callers may mutate their copy freely."""
    return copy.deepcopy(_BASE_DATA)


def read_text(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def git(cwd, *args):
    result = subprocess.run(
        ["git"] + list(args), cwd=cwd, capture_output=True, text=True, check=True
    )
    return result.stdout.strip()


def make_repo(tmp):
    """A working clone on `main` with a bare remote, one data file and one other file."""
    remote = os.path.join(tmp, "remote.git")
    work = os.path.join(tmp, "work")
    os.makedirs(remote)
    git(remote, "init", "--bare", "-b", "main")
    os.makedirs(work)
    git(work, "init", "-b", "main")
    git(work, "config", "user.email", "test@example.com")
    git(work, "config", "user.name", "Test")
    git(work, "remote", "add", "origin", remote)
    os.makedirs(os.path.join(work, "data"))
    with open(os.path.join(work, "data", "brands.json"), "w", encoding="utf-8") as f:
        f.write("{}\n")
    with open(os.path.join(work, "other.txt"), "w", encoding="utf-8") as f:
        f.write("one\n")
    git(work, "add", ".")
    git(work, "commit", "-m", "initial")
    git(work, "push", "-u", "origin", "main")
    return work, remote
