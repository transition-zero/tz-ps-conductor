from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping

    from tests.acceptance.drivers.interfaces import AttributeRefusal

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
