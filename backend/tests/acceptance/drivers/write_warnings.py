from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, NamedTuple

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import WarningKind, WriteWarning


class FoundWarning(NamedTuple):
    """``kind`` is None where the system names no kind, as an import's warning does."""

    kind: WarningKind | None
    location: str
    message: str


def confirm_warned(expected: Sequence[WriteWarning], found: Sequence[FoundWarning]) -> None:
    unmatched = list(found)
    for warning in expected:
        matching = next(
            (candidate for candidate in unmatched if _is_match(warning, candidate)), None
        )
        if matching is None:
            raise AssertionError(f"expected a warning {warning}, found {list(found)}")
        unmatched.remove(matching)
    if unmatched:
        raise AssertionError(f"expected only the warnings {list(expected)}, found {list(found)}")


def _is_match(warning: WriteWarning, found: FoundWarning) -> bool:
    if found.location != warning.location:
        return False
    if found.kind is not None and found.kind != warning.kind:
        return False
    if warning.kind == "not rising" and "increasing" not in found.message:
        return False
    return warning.value is None or f"{warning.value!r} is below zero" in found.message
