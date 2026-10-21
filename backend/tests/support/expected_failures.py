"""The scenarios that fail on the PostgreSQL warehouse until it holds what they need.

The list is a text file: a line ``## <reason>`` gives the reason for the names below it,
a line ``# ...`` is a comment, and every other line that is not blank names one test.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

import pytest

_REASON = "## "
_COMMENT = "#"
STALE_NAMES_CHECK = "test_every_expected_failure_names_a_collected_test"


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


def build_stale_names_check(
    session: pytest.Session, items: Iterable[pytest.Item], reasons: Mapping[str, str]
) -> pytest.Item:
    """A test of its own, not a raise: under xdist a collection error shows only as a
    crashed worker. Build it only when the run collects every scenario."""
    stale = sorted(set(reasons) - {item.name for item in items})
    return _StaleNamesCheck.from_parent(session, name=STALE_NAMES_CHECK, stale=stale)


class _StaleNamesCheck(pytest.Item):
    def __init__(self, *, stale: list[str], **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.stale = stale

    def runtest(self) -> None:
        assert not self.stale, f"expected failures that no test carries: {self.stale}"

    def reportinfo(self) -> tuple[Path, None, str]:
        return self.path, None, self.name
