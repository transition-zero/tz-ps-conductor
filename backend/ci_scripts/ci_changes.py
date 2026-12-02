# /// script
# requires-python = ">=3.13"
# dependencies = ["pyyaml==6.0.4"]
# ///
"""Say which test suites a pull request's changed files need, for ci.yml.

Reads NUL-separated paths on stdin and writes ``<suite>=true|false`` for
``$GITHUB_OUTPUT``. A suite's rules are the ``push: paths:`` of the workflow that runs it
on a push to main, so a pull request and a push to main select it alike.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

import yaml

_ROOT = Path(__file__).resolve().parents[2]

# Output key to workflow file. The keys are ci.yml's `changes` outputs.
SUITES = {
    "backend": "backend.yml",
    "frontend": "frontend.yml",
    "frontend_sdk": "frontend-sdk.yml",
    "e2e": "e2e.yml",
    "desktop": "desktop.yml",
}

# The workflow holding a suite's `push: paths:`. backend.yml's push runs through
# backend-main.yml, which holds the jobs that need more than a PR's token.
RULES = {**SUITES, "backend": "backend-main.yml"}

# A change to what chooses the suites could hide a suite it breaks, so it runs them all.
_EVERY_SUITE = {".github/workflows/ci.yml", "backend/ci_scripts/ci_changes.py"}

# GitHub's filter syntax also gives meaning to these; a pattern using one is refused rather
# than read differently from GitHub.
_UNSUPPORTED = re.compile(r"[?+\[\]]")


def load_rules(root: Path = _ROOT) -> dict[str, list[str]]:
    rules: dict[str, list[str]] = {}
    for suite, workflow in RULES.items():
        loaded = yaml.safe_load((root / ".github" / "workflows" / workflow).read_text("utf-8"))
        # PyYAML reads the bare key `on` as the boolean True.
        triggers = loaded["on"] if "on" in loaded else loaded[True]
        rules[suite] = list(triggers["push"]["paths"])
    return rules


def _regex(pattern: str) -> re.Pattern[str]:
    if _UNSUPPORTED.search(pattern):
        raise ValueError(f"unsupported path filter pattern: {pattern!r}")
    # `**/` also matches no directory, so `frontend/**/*.md` takes `frontend/README.md`.
    tokens = {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*"}
    parts = re.split(r"(\*\*/|\*\*|\*)", pattern)
    translated = "".join(tokens.get(part, re.escape(part)) for part in parts)
    return re.compile(f"{translated}\\Z")


def matches(path: str, patterns: list[str]) -> bool:
    """Whether GitHub's path filter would match: the last pattern that matches decides."""
    matched = False
    for pattern in patterns:
        negated = pattern.startswith("!")
        if _regex(pattern.removeprefix("!")).match(path):
            matched = not negated
    return matched


def select(paths: list[str], rules: dict[str, list[str]]) -> dict[str, bool]:
    every = any(path in _EVERY_SUITE for path in paths)
    return {
        suite: every
        # Read from the PR, the rules could leave out or negate their own workflows, and a
        # PR that did so would skip the suite it changed.
        or any(f".github/workflows/{files[suite]}" in paths for files in (SUITES, RULES))
        or any(matches(path, patterns) for path in paths)
        for suite, patterns in rules.items()
    }


def main() -> int:
    paths = [path for path in sys.stdin.read().split("\0") if path]
    for suite, needed in select(paths, load_rules()).items():
        print(f"{suite}={'true' if needed else 'false'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
