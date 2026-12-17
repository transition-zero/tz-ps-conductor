from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from itertools import combinations
from typing import TYPE_CHECKING

from tz_ps_models.attribute_names import build_member_name, find_member_name
from tz_ps_models.errors import (
    LabelNamedTwiceError,
    LabelRequiredError,
    UnknownDimensionError,
    UnknownLabelError,
)
from tz_ps_models.parameter import ValueType

if TYPE_CHECKING:
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.dimensions import NetworkDimension
    from tz_ps_models.float_array import FloatArray


def validate_coordinates(
    coordinates: Mapping[str, str], dimensions: Iterable[NetworkDimension]
) -> None:
    """Raises UnknownDimensionError for a dimension that is none of ``dimensions``, and
    UnknownLabelError for a key its dimension does not hold."""
    held = {dimension.name: dimension for dimension in dimensions}
    for name, key in coordinates.items():
        dimension = held.get(name)
        if dimension is None:
            raise UnknownDimensionError(name)
        if dimension.find_label(key) is None:
            raise UnknownLabelError(name, key)


def validate_one_label_for_each_dimension(
    attributes: Iterable[str], coordinates: Mapping[str, str]
) -> None:
    """Raises LabelNamedTwiceError for an attribute that names a label of a dimension
    ``coordinates`` names too: the read would otherwise look for a member of that member
    and answer nothing."""
    for attribute in attributes:
        member = find_member_name(attribute)
        named = [] if member is None else [name for name, _ in member.coordinates]
        twice = next((name for name in named if name in coordinates), None)
        if twice is not None:
            raise LabelNamedTwiceError(attribute, twice)


def list_member_brackets(coordinates: Mapping[str, str]) -> list[str]:
    """What follows an attribute in the name of each member that can hold its value at
    ``coordinates``, as ``[scenario=high]``: one for each set of them, because a member
    names some of a network's dimensions or all of them."""
    pairs = sorted(coordinates.items())
    return [
        build_member_name("", dict(chosen))
        for size in range(1, len(pairs) + 1)
        for chosen in combinations(pairs, size)
    ]


def find_member_family(name: str, dimensions: Collection[str]) -> str | None:
    """The attribute ``name`` is a member of, and None for a name that is no member of a
    network that holds ``dimensions``."""
    member = find_member_name(name) if "[" in name else None
    if member is None or any(dimension not in dimensions for dimension, _ in member.coordinates):
        return None
    return member.family


def find_unnamed_dimension(
    name: str, coordinates: Mapping[str, str], dimensions: Iterable[str]
) -> str | None:
    """The first of ``dimensions`` that neither ``coordinates`` nor a bracket of ``name``
    names, and None where each is named."""
    member = find_member_name(name) if "[" in name else None
    in_name = () if member is None else [dimension for dimension, _ in member.coordinates]
    return next(
        (held for held in dimensions if held not in coordinates and held not in in_name), None
    )


def find_effective_name(
    attribute: str,
    coordinates: Mapping[str, str],
    held: Collection[str],
    dimensions: Iterable[str],
) -> str | None:
    """The name among ``held`` whose value ``attribute`` takes at ``coordinates``: the
    member whose every coordinate is one of them, else ``attribute`` itself, else None.

    ``held`` is each name one component holds a value under, and ``dimensions`` is each
    dimension its network holds. A bracketed name that names any other word is no member,
    so a port family keeps its names.

    Raises LabelRequiredError where members alone hold a value and ``coordinates`` leaves
    out a dimension one of them names, which is every result of a solve."""
    named = tuple(dimensions)
    unnamed: set[str] = set()
    prefix = f"{attribute}["
    for name in sorted(held):
        member = find_member_name(name) if name.startswith(prefix) else None
        if member is None or member.family != attribute:
            continue
        if any(dimension not in named for dimension, _ in member.coordinates):
            continue
        missing = [dimension for dimension, _ in member.coordinates if dimension not in coordinates]
        unnamed.update(missing)
        if not missing and all(
            coordinates[dimension] == key for dimension, key in member.coordinates
        ):
            return name
    if attribute in held:
        return attribute
    required = next((dimension for dimension in named if dimension in unnamed), None)
    if required is not None:
        raise LabelRequiredError(attribute, required)
    return None


def build_effective_names(
    held: Collection[str], coordinates: Mapping[str, str], dimensions: Iterable[str]
) -> dict[str, str]:
    """For each attribute a component holds a value of at ``coordinates``, the name among
    ``held`` that holds it, in the order of the attributes' names. Takes what
    ``find_effective_name`` takes, and raises what it raises."""
    named = tuple(dimensions)
    families = {find_member_family(name, named) or name for name in held}
    names = {
        family: find_effective_name(family, coordinates, held, named) for family in sorted(families)
    }
    return {family: stored for family, stored in names.items() if stored is not None}


def build_member_value(value: float, value_type: ValueType | None) -> bool | int | float:
    """``value`` as a plain value of an attribute of ``value_type`` holds it. A member
    holds a float whatever the type of its attribute, and it holds no text."""
    if value_type is ValueType.BOOL:
        return value != 0
    if value_type is ValueType.INT and float(value).is_integer():
        return int(value)
    return value


def find_effective_value(
    component: ComponentModel,
    attribute: str,
    coordinates: Mapping[str, str],
    dimensions: Iterable[str],
) -> float | FloatArray | None:
    """What ``ComponentModel.find_value`` answers for the name ``find_effective_name``
    picks among the names ``component`` holds a value under, and None where it picks
    none. Raises what ``find_effective_name`` raises."""
    held = {parameter.attribute for parameter in component.parameters}
    held.update(name for name, value in (component.model_extra or {}).items() if value is not None)
    if getattr(component, attribute, None) is not None:
        held.add(attribute)
    name = find_effective_name(attribute, coordinates, held, dimensions)
    return None if name is None else component.find_value(name)
