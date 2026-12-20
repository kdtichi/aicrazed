"""The few Git operations the admin panel performs.

Publishing is deliberately narrow: it only ever commits the data file, only on
`main`, never force-pushes, and refuses when GitHub has newer changes.
"""
from __future__ import annotations

import os
import re
import subprocess
from typing import Any, Dict, List, Optional, Tuple

REMOTE = "origin"
BRANCH = "main"
MAX_MESSAGE = 200
FETCH_TIMEOUT = 30
PUSH_TIMEOUT = 90
LOCAL_TIMEOUT = 20

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]+")


class GitError(Exception):
    """A problem that should be shown to the person using the panel."""


def clean_message(message: str) -> str:
    """One plain line: control characters removed, whitespace collapsed, length capped."""
    single_line = _CONTROL_RE.sub(" ", message or "")
    return " ".join(single_line.split())[:MAX_MESSAGE]


def _run(root: str, args: List[str], timeout: int = LOCAL_TIMEOUT) -> subprocess.CompletedProcess:
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    try:
        return subprocess.run(
            ["git"] + args, cwd=root, capture_output=True, text=True, timeout=timeout, env=env
        )
    except subprocess.TimeoutExpired:
        raise GitError("Git took too long to answer (%s)." % " ".join(args[:2]))
    except FileNotFoundError:
        raise GitError("Git is not installed on this computer.")


def _ahead_behind(root: str) -> Tuple[int, int, bool]:
    result = _run(root, ["rev-list", "--left-right", "--count", "HEAD...%s/%s" % (REMOTE, BRANCH)])
    if result.returncode != 0:
        return 0, 0, False
    ahead, behind = result.stdout.split()
    return int(ahead), int(behind), True


def _fetch(root: str) -> str:
    result = _run(root, ["fetch", REMOTE], timeout=FETCH_TIMEOUT)
    return "" if result.returncode == 0 else (result.stderr.strip() or "fetch failed")


def _changed_paths(root: str) -> List[str]:
    result = _run(root, ["status", "--porcelain"])
    return [line[3:].strip().strip('"') for line in result.stdout.splitlines() if line.strip()]


def status(root: str, data_rel: str, fetch: bool = False) -> Dict[str, Any]:
    fetch_error = _fetch(root) if fetch else ""
    branch = _run(root, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.strip()
    ahead, behind, remote_known = _ahead_behind(root)
    changed = _changed_paths(root)
    return {
        "branch": branch,
        "ahead": ahead,
        "behind": behind,
        "remoteKnown": remote_known,
        "fetchError": fetch_error,
        "dataChanged": data_rel in changed,
        "otherChanged": [p for p in changed if p != data_rel],
    }


def committed_text(root: str, rel_path: str) -> Optional[str]:
    """The last committed version of a file, or None if it was never committed."""
    result = _run(root, ["show", "HEAD:%s" % rel_path])
    return result.stdout if result.returncode == 0 else None


def _require_ok(result: subprocess.CompletedProcess, problem: str) -> None:
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip().splitlines()
        raise GitError("%s %s" % (problem, detail[-1] if detail else ""))


def publish(root: str, data_rel: str, message: str) -> Dict[str, Any]:
    """Commit the data file and push it to GitHub, which deploys the live site."""
    cleaned = clean_message(message)
    if not cleaned:
        raise GitError("Write a short description of the change.")

    branch = _run(root, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.strip()
    if branch != BRANCH:
        raise GitError("This folder is on '%s', not '%s'. Switch to %s before publishing." % (branch, BRANCH, BRANCH))

    fetch_error = _fetch(root)
    if fetch_error:
        raise GitError("Could not reach GitHub: %s" % fetch_error)
    _, behind, _ = _ahead_behind(root)
    if behind > 0:
        raise GitError(
            "GitHub has %d newer change(s). In the project folder run: git pull --no-rebase --no-edit  "
            "then reload this page and publish again." % behind
        )

    if not _run(root, ["status", "--porcelain", "--", data_rel]).stdout.strip():
        raise GitError("Nothing to publish: the data file has no unpublished changes.")

    _require_ok(_run(root, ["add", "--", data_rel]), "Could not stage the change.")
    _require_ok(_run(root, ["commit", "-m", cleaned, "--", data_rel]), "Could not commit the change.")
    commit = _run(root, ["rev-parse", "--short", "HEAD"]).stdout.strip()

    pushed = _run(root, ["push", REMOTE, BRANCH], timeout=PUSH_TIMEOUT)
    if pushed.returncode != 0:
        detail = (pushed.stderr.strip().splitlines() or ["push failed"])[-1]
        raise GitError(
            "Saved and committed (%s) on this computer, but the push failed: %s. "
            "Fix the problem and publish again." % (commit, detail)
        )
    return {"ok": True, "commit": commit, "output": (pushed.stderr or pushed.stdout).strip()}
