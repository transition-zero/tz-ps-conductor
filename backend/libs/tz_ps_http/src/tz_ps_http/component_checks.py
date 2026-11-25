"""The checks on a component a client sends, shared by the REST routes and the MCP tools."""

from __future__ import annotations

import math
from collections.abc import Mapping
from contextlib import AbstractContextManager
from typing import Any

from tz_ps_models import AttributeFailure, ComponentType

from tz_ps_conductor import Network
from tz_ps_conductor.errors import InvalidComponentAttributesError
from tz_ps_conductor.numeric_attributes import list_boolean_failures, validate_numeric_attributes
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


def validate_component_numbers(
    network: Network, declared: ComponentType, name: str, attributes: Mapping[str, Any]
) -> AbstractContextManager[None]:
    """Wraps the model's build of the same attributes, so one error carries every refusal:
    the model's first, in its order, then these, in the body's order. An attribute the
    model refuses keeps the model's entry alone."""
    # The conductor refuses a boolean too, but a refused build of the values never reaches
    # a curve's breakpoints, so the whole body is checked here.
    booleans = {
        failure.attribute: failure
        for failure in list_boolean_failures(network.model, declared.name, attributes)
    }
    refused = [
        failure
        for attribute, value in attributes.items()
        if (failure := booleans.get(attribute) or _find_non_finite_failure(attribute, value))
    ]
    return validate_numeric_attributes(declared.name, name, refused)


def _find_non_finite_failure(attribute: str, value: object) -> AttributeFailure | None:
    """A JSON body can carry a raw ``NaN`` or ``Infinity`` token, which the models read as
    unset or unbounded; a client sends those as the strings ``"NaN"``, ``"Infinity"`` and
    ``"-Infinity"``. A non-finite value in a curve is left to the model, which refuses it."""
    if isinstance(value, float) and not math.isfinite(value):
        return AttributeFailure(
            attribute, "a number is finite; NaN and the infinities are sent as strings"
        )
    return None
