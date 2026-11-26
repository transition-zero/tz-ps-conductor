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
    if len(wanted) != len(held) or not _match_each_start(wanted, held):
        raise AssertionError(f"expected the refusal to name {wanted}, found {held}")


def _match_each_start(wanted: Sequence[tuple[str, str]], held: Sequence[tuple[str, str]]) -> bool:
    # Longest start first: the messages one start matches hold every message a longer start
    # of it matches, so a short start such as "must" cannot take the one message only the
    # longer start fits.
    unmatched = list(held)
    for location, start in sorted(wanted, key=lambda rule: -len(rule[1])):
        match = next(
            (
                problem
                for problem in unmatched
                if problem[0] == location and problem[1].startswith(start)
            ),
            None,
        )
        if match is None:
            return False
        unmatched.remove(match)
    return True
