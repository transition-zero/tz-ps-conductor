from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from typing import Any

from tz_ps_models import (
    ComponentKey,
    ComponentType,
    NetworkDimension,
    NetworkNoSeries,
    NetworkRecord,
    NetworkStatus,
    RunResult,
    ValueKind,
)
from tz_ps_models.attribute_names import find_member_name
from tz_ps_models.effective_values import (
    find_effective_name,
    find_member_family,
    validate_coordinates,
)
from tz_ps_models.errors import LabelRequiredError

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.series_read import list_result_types, validate_series_labels


def validate_result_labels(
    coordinates: Mapping[str, str], dimensions: Sequence[NetworkDimension]
) -> None:
    """For a read of every result of a version. Raises what ``validate_coordinates``
    raises, and LabelRequiredError for the first dimension ``coordinates`` leaves out: a
    network that holds a dimension holds each result once for each label and never on its
    own."""
    validate_coordinates(coordinates, dimensions)
    unnamed = next(
        (dimension.name for dimension in dimensions if dimension.name not in coordinates), None
    )
    if unnamed is not None:
        raise LabelRequiredError(None, unnamed)


def build_result_at_labels(
    result: RunResult, coordinates: Mapping[str, str], dimensions: Sequence[NetworkDimension]
) -> RunResult:
    """``result`` with each parameter a component holds at ``coordinates`` named by its
    attribute alone, and no member of another label. With no coordinate, ``result``.

    Raises LabelRequiredError for an attribute a component holds only in members that
    name a dimension ``coordinates`` leaves out."""
    if not coordinates:
        return result
    named = [dimension.name for dimension in dimensions]
    kept = {}
    for key, parameters in result.result_parameters.items():
        held = {parameter.attribute: parameter for parameter in parameters}
        answered = []
        for attribute, stored in _build_effective_names(held, coordinates, named).items():
            parameter = held[stored]
            answered.append(
                parameter
                if stored == attribute
                else parameter.model_copy(update={"attribute": attribute})
            )
        kept[key] = tuple(answered)
    return result.model_copy(update={"result_parameters": kept})


def build_bodies_at_labels(
    page: NetworkNoSeries, declared: ComponentType, coordinates: Mapping[str, str]
) -> tuple[list[dict[str, Any]], dict[str, list[str]]]:
    """Each body of ``page``, whose components are of the type ``declared``, with every
    input holding, under its own name, the value it takes at ``coordinates``. Beside them,
    each attribute that a body answers from a member, with the names of those components.

    A body carries no series, so an attribute that holds a series at those labels is left
    out of its body, as an attribute that holds a series of its own is.

    Raises what ``build_result_at_labels`` raises."""
    named = [dimension.name for dimension in page.record.dimensions]
    series: dict[ComponentKey, set[str]] = {}
    for held in page.series:
        identity = held.identity
        stored_key = ComponentKey(identity.component_name, identity.component_type)
        series.setdefault(stored_key, set()).add(identity.attribute)
    constants = {
        ComponentKey(component.name, component.component_type): {
            parameter.attribute: float(parameter.values[0])
            for parameter in component.parameters
            if parameter.value_kind is ValueKind.CONSTANT
            and not declared.is_output_attribute(parameter.attribute)
        }
        for component in page.components
    }
    answered: list[dict[str, Any]] = []
    members: dict[str, list[str]] = {}
    for body in page.bodies:
        key = ComponentKey(body["name"], body["component_type"])
        own_constants = constants.get(key, {})
        valued = {name for name, value in body.items() if value is not None}
        names = _build_effective_names(
            valued | series.get(key, set()) | set(own_constants), coordinates, named
        )
        kept = {
            name: value
            for name, value in body.items()
            if not _is_member_of(name, coordinates, named)
        }
        for attribute, stored in names.items():
            if stored == attribute:
                continue
            members.setdefault(attribute, []).append(body["name"])
            if stored in own_constants:
                kept[attribute] = own_constants[stored]
            elif stored in body:
                kept[attribute] = body[stored]
            else:
                kept.pop(attribute, None)
        answered.append(kept)
    return answered, dict(sorted(members.items()))


def _is_member_of(name: str, coordinates: Mapping[str, str], dimensions: Collection[str]) -> bool:
    if find_member_family(name, dimensions) is None:
        return False
    member = find_member_name(name)
    return member is not None and any(
        dimension in coordinates for dimension, _ in member.coordinates
    )


def _build_effective_names(
    held: Collection[str], coordinates: Mapping[str, str], dimensions: Sequence[str]
) -> dict[str, str]:
    """For each attribute a component holds a value of at ``coordinates``, the name among
    ``held`` that holds it, in the order of the attributes' names."""
    families = {find_member_family(name, dimensions) or name for name in held}
    names = {
        family: find_effective_name(family, coordinates, held, dimensions)
        for family in sorted(families)
    }
    return {family: stored for family, stored in names.items() if stored is not None}


def validate_series_read_labels(
    record: NetworkRecord,
    url_tokens: Collection[str],
    attributes: Collection[str],
    coordinates: Mapping[str, str],
    *,
    are_outputs: bool,
) -> None:
    """What a series read of ``record`` refuses for its labels, for a caller that answers
    before the read runs. Raises what ``validate_series_labels`` raises.

    A read of outputs that names no attribute is a read of every result, so it also
    raises what ``validate_result_labels`` raises. A version that holds no result is not
    checked for that: the read says that it is not solved."""
    spellings = ComponentTypeSpellings.find_for_framework(record.framework_name)
    validate_series_labels(
        attributes,
        coordinates,
        record.dimensions,
        list_result_types(spellings, url_tokens) if are_outputs else (),
    )
    if are_outputs and not attributes and record.version.status is NetworkStatus.SUCCEEDED:
        validate_result_labels(coordinates, record.dimensions)
