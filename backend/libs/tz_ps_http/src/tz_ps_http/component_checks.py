"""The checks on a component a client sends, shared by the REST routes and the MCP tools.

What JSON cannot carry is this module's own question. What a framework refuses is
``tz_ps_conductor.numeric_attributes``, which every write path reads, whatever its
transport.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from typing import Any

from tz_ps_models import AttributeFailure

from tz_ps_conductor.errors import InvalidComponentAttributesError
from tz_ps_conductor.numeric_attributes import build_attributes_error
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


def list_numbers_json_cannot_carry(attributes: Mapping[str, Any]) -> tuple[AttributeFailure, ...]:
    """A JSON body can carry a raw ``NaN`` or ``Infinity`` token, which the models read as
    unset or unbounded, so a client sends each as the string ``"NaN"``, ``"Infinity"`` or
    ``"-Infinity"``.

    A Python caller sets the float itself, where a framework's own default is unbounded, as
    PyPSA's ``p_nom_max`` is, so only a transport that reads JSON asks this. A transport that
    answers a problem document puts these on the edit, so one refusal carries them beside
    what the framework refuses and a create of a component that exists still answers that it
    exists; one that answers a line of text refuses them itself, through
    ``validate_numbers_json_cannot_carry``. A non-finite value in a curve is left to the
    model, which refuses it.
    """
    return tuple(
        AttributeFailure(
            attribute, "a number is finite; NaN and the infinities are sent as strings"
        )
        for attribute, value in attributes.items()
        if isinstance(value, float) and not math.isfinite(value)
    )


def validate_numbers_json_cannot_carry(
    component_type: str, component_name: str, attributes: Mapping[str, Any]
) -> None:
    """For a transport whose answer is one line of text, which carries no second failure."""
    refused = list_numbers_json_cannot_carry(attributes)
    if refused:
        raise build_attributes_error(component_type, component_name, list(refused))
