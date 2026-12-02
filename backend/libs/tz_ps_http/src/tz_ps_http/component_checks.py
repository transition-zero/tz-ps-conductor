"""The checks on a component a client sends, shared by the REST routes and the MCP tools.

What JSON cannot carry is this module's own question. What a framework refuses is
``tz_ps_conductor.numeric_attributes``, which every write path reads, whatever its
transport.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from contextlib import AbstractContextManager
from typing import Any

from tz_ps_models import AttributeFailure, ComponentModel, ComponentType, NetworkNoSeries, ValueKind

from tz_ps_conductor import Network
from tz_ps_conductor.errors import ComponentNotFoundError, InvalidComponentAttributesError
from tz_ps_conductor.numeric_attributes import validate_component_numbers as validate_numbers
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


def get_held_component(
    network: Network | NetworkNoSeries, declared: ComponentType, component_name: str
) -> ComponentModel:
    """Matched among the type's components rather than by key, so a component stored
    under another casing of the type is found, as the listing finds it."""
    for component in network.list_components(declared.name):
        if component.name == component_name:
            return component
    raise ComponentNotFoundError(
        f"network {network.name!r} holds no {declared.name} {component_name!r}"
    )


def list_held_series_named(held: ComponentModel, attributes: Mapping[str, Any]) -> list[str]:
    return [
        attribute
        for attribute in attributes
        if (parameter := held.find_parameter(attribute)) is not None
        and parameter.value_kind is ValueKind.SERIES
    ]


_HELD_SERIES_REMEDY = "change or remove it with PATCH on the network's series"


def validate_no_held_series_named(
    component_type: str,
    component_name: str,
    attributes: Sequence[str],
    remedy: str = _HELD_SERIES_REMEDY,
) -> None:
    """``attributes`` are those a request names that hold a series. A component body never
    shows a series, so a client naming one cannot know it would replace or clear it,
    unless the same request removes that series."""
    if not attributes:
        return
    raise InvalidComponentAttributesError(
        f"invalid attributes for {component_type} {component_name!r}: "
        + ", ".join(attributes)
        + " hold a series",
        tuple(AttributeFailure(attribute, f"holds a series; {remedy}") for attribute in attributes),
    )


def validate_component_numbers(
    network: Network, declared: ComponentType, name: str, attributes: Mapping[str, Any]
) -> AbstractContextManager[None]:
    return validate_numbers(
        network.model,
        declared.name,
        name,
        attributes,
        refused=list_numbers_json_cannot_carry(attributes),
    )


def list_numbers_json_cannot_carry(attributes: Mapping[str, Any]) -> list[AttributeFailure]:
    """A JSON body can carry a raw ``NaN`` or ``Infinity`` token, which the models read as
    unset or unbounded, so a client sends each as the string ``"NaN"``, ``"Infinity"`` or
    ``"-Infinity"``.

    A Python caller sets the float itself, where a framework's own default is unbounded, as
    PyPSA's ``p_nom_max`` is, so only a transport that reads JSON asks this. A caller puts
    these on the edit rather than refusing its request here, so the refusal reaches it in the
    order of its edits and beside what the framework refuses. A non-finite value in a curve
    is left to the model, which refuses it.
    """
    return list(
        AttributeFailure(
            attribute, "a number is finite; NaN and the infinities are sent as strings"
        )
        for attribute, value in attributes.items()
        if isinstance(value, float) and not math.isfinite(value)
    )
