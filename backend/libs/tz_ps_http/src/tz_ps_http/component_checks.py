"""The checks on a component a client sends, shared by the REST routes and the MCP tools.

The numbers it holds are checked by ``tz_ps_conductor.numeric_attributes``, which every
write path reads, whatever its transport.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from tz_ps_models import AttributeFailure

from tz_ps_conductor.errors import InvalidComponentAttributesError
from tz_ps_conductor.numeric_attributes import build_attributes_error, list_non_finite_failures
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


def validate_numbers_sent_as_json(
    component_type: str, component_name: str, attributes: Mapping[str, Any]
) -> None:
    """JSON carries no NaN and no infinity, so a client sends each as a string. A Python
    caller sets the float itself, and nothing below this asks."""
    refused = list_non_finite_failures(attributes)
    if refused:
        raise build_attributes_error(component_type, component_name, refused)
