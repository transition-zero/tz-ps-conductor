"""The checks on a component a client sends, shared by the REST routes and the MCP tools.

The numbers it holds are checked by ``tz_ps_conductor.numeric_attributes``, which every
write path reads, whatever its transport.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from tz_ps_models import AttributeFailure

from tz_ps_conductor.errors import InvalidComponentAttributesError
from tz_ps_http.errors import ComponentNameReservedError

_RESERVED_COMPONENT_NAMES = frozenset({".", ".."})


def validate_component_name(component_name: str) -> None:
    if component_name in _RESERVED_COMPONENT_NAMES:
        raise ComponentNameReservedError(component_name)


def validate_no_series(attributes: Mapping[str, Any], described: str) -> None:
    failures = tuple(
        AttributeFailure(
            attribute, "a series is not sent in a component body; PATCH the network's series"
        )
        for attribute, value in attributes.items()
        if isinstance(value, list)
    )
    if failures:
        raise InvalidComponentAttributesError(
            f"invalid attributes for {described}: "
            + ", ".join(failure.attribute for failure in failures)
            + " hold a series",
            failures,
        )
