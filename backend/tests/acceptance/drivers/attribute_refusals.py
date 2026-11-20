from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from tests.acceptance.drivers.interfaces import AttributeRefusal, RuleBroken

# The words of the refusal pydantic, and the series and curve checks behind it, give each
# cause.
_MESSAGE_BY_CAUSE: Mapping[AttributeRefusal, str] = {
    "missing": "Field required",
    "unknown": "Extra inputs are not permitted",
    "not series-capable": "is not series-capable",
    "takes no curve": "takes no curve",
    "breakpoint twice": "is written twice",
}


def is_attribute_refusal(
    expected: str, cause: AttributeRefusal, location: str, message: str
) -> bool:
    return location == expected and _MESSAGE_BY_CAUSE[cause] in message


def confirm_rules_broken(expected: Sequence[RuleBroken], found: Sequence[tuple[str, str]]) -> None:
    """``found`` holds each problem's location and message, in any order. An expected
    message is the start of the one found."""
    wanted = sorted((rule.location, rule.message) for rule in expected)
    held = sorted(found)
    matched = len(wanted) == len(held) and all(
        location == found_location and message.startswith(start)
        for (location, start), (found_location, message) in zip(wanted, held, strict=True)
    )
    if not matched:
        raise AssertionError(f"expected the refusal to name {wanted}, found {held}")
