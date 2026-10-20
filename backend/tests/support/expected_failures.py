"""The scenarios that fail on the PostgreSQL warehouse until it holds what they need.

The list is a text file: a line ``## <reason>`` gives the reason for the names below it,
a line ``# ...`` is a comment, and every other line that is not blank names one test.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from pathlib import Path

import pytest

_REASON = "## "
_COMMENT = "#"


def read_expected_failures(path: Path) -> dict[str, str]:
    reasons: dict[str, str] = {}
    reason = ""
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped.startswith(_REASON):
            reason = stripped.removeprefix(_REASON)
        elif stripped and not stripped.startswith(_COMMENT):
            _validate_listed_once(reasons, stripped)
            reasons[stripped] = reason
    return reasons


def _validate_listed_once(reasons: Mapping[str, str], name: str) -> None:
    if name in reasons:
        raise pytest.UsageError(f"{name} is listed twice as an expected failure")


def mark_expected_failures(items: Iterable[pytest.Item], reasons: Mapping[str, str]) -> None:
    """Strict, so a scenario that starts to pass fails the run until its line goes."""
    for item in items:
        if item.name in reasons:
            item.add_marker(pytest.mark.xfail(reason=reasons[item.name], strict=True))


def validate_every_name_collected(items: Iterable[pytest.Item], reasons: Mapping[str, str]) -> None:
    """Call only when the run collected every scenario: a renamed one leaves a stale line."""
    stale = sorted(set(reasons) - {item.name for item in items})
    if stale:
        raise pytest.UsageError(f"expected failures that no test carries: {stale}")
