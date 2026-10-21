"""A stored network document as component rows and value rows, and back.

A scalar is a key of a component's body, or of its ``unmapped``; a constant and a curve
are entries of the document's ``parameters``. This part stores no series, so a series
entry is left out."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any, NamedTuple

from sqlalchemy import Row
from tz_ps_models import ComponentKey, ExtendedFloat, Framework, NetworkKey, ValueKind
from tz_ps_models.values import normalise_extended_float

SCALAR = "scalar"
UNMAPPED = "unmapped"
_IDENTITY = frozenset({"component_type", "name"})


class ValueKey(NamedTuple):
    component_type: str
    component_name: str
    attribute: str
    is_unmapped: bool


@dataclass(frozen=True)
class StoredValue:
    """A non-finite number is held as its ``ExtendedFloat`` sentinel, so two NaNs are equal
    and an unchanged value is not written again."""

    value_kind: str
    number_value: ExtendedFloat | None = None
    integer_value: int | None = None
    text_value: str | None = None
    boolean_value: bool | None = None
    curve_x: tuple[float, ...] | None = None
    values: tuple[ExtendedFloat, ...] | None = None


@dataclass(frozen=True)
class IncomingComponentsAndValues:
    components: frozenset[ComponentKey]
    values: Mapping[ValueKey, StoredValue]


def build_incoming_components_and_values(
    document: Mapping[str, Any],
) -> IncomingComponentsAndValues:
    components = [_build_component_key(body) for body in document.get("components") or ()]
    values = dict(_iterate_body_values(document.get("components") or ()))
    values.update(_iterate_parameter_values(document.get("parameters") or ()))
    return IncomingComponentsAndValues(frozenset(components), values)


def _build_component_key(body: Mapping[str, Any]) -> ComponentKey:
    return ComponentKey(name=body["name"], component_type=body["component_type"])


def _iterate_body_values(
    bodies: Iterable[Mapping[str, Any]],
) -> Iterable[tuple[ValueKey, StoredValue]]:
    for body in bodies:
        owner = _build_component_key(body)
        for attribute, value in body.items():
            if attribute == UNMAPPED:
                yield from _iterate_unmapped_values(owner, value)
            elif attribute not in _IDENTITY:
                key = ValueKey(owner.component_type, owner.name, attribute, is_unmapped=False)
                yield key, build_scalar(value)


def _iterate_unmapped_values(
    owner: ComponentKey, unmapped: Mapping[str, Any]
) -> Iterable[tuple[ValueKey, StoredValue]]:
    for attribute, value in unmapped.items():
        yield ValueKey(owner.component_type, owner.name, attribute, True), build_scalar(value)


def build_scalar(value: Any) -> StoredValue:
    if isinstance(value, bool):
        return StoredValue(SCALAR, boolean_value=value)
    if isinstance(value, int):
        return StoredValue(SCALAR, number_value=float(value), integer_value=value)
    if isinstance(value, float):
        return StoredValue(SCALAR, number_value=normalise_extended_float(value))
    if isinstance(value, str):
        return StoredValue(SCALAR, text_value=value)
    raise TypeError(f"a component holds {value!r}, which no value row can hold")


def _iterate_parameter_values(
    parameters: Iterable[Mapping[str, Any]],
) -> Iterable[tuple[ValueKey, StoredValue]]:
    for parameter in parameters:
        kind = parameter.get("value_kind", ValueKind.SERIES.value)
        if kind == ValueKind.SERIES.value:
            continue
        key = ValueKey(
            parameter["component_type"], parameter["component_name"], parameter["attribute"], False
        )
        yield key, _build_parameter_value(kind, parameter)


def _build_parameter_value(kind: str, parameter: Mapping[str, Any]) -> StoredValue:
    numbers = tuple(normalise_extended_float(number) for number in parameter["values"])
    if kind == ValueKind.CONSTANT.value:
        (number,) = numbers
        return StoredValue(kind, number_value=number)
    return StoredValue(kind, curve_x=tuple(parameter["x_values"]), values=numbers)


def parse_stored_value(row: Row[Any]) -> StoredValue:
    return StoredValue(
        row.value_kind,
        number_value=None
        if row.number_value is None
        else normalise_extended_float(row.number_value),
        integer_value=row.integer_value,
        text_value=row.text_value,
        boolean_value=row.boolean_value,
        curve_x=None if row.curve_x is None else tuple(row.curve_x),
        values=None if row.values is None else tuple(row.values),
    )


def serialize_stored_value(value: StoredValue) -> dict[str, Any]:
    """The value's columns, with each sentinel as the float PostgreSQL holds."""
    return {
        "value_kind": value.value_kind,
        "number_value": None if value.number_value is None else float(value.number_value),
        "integer_value": value.integer_value,
        "text_value": value.text_value,
        "boolean_value": value.boolean_value,
        "curve_x": None if value.curve_x is None else list(value.curve_x),
        "values": None if value.values is None else [float(number) for number in value.values],
    }


def is_output(framework_name: str, key: ValueKey) -> bool:
    """An unmapped value is one the framework declares nothing about, so never an output."""
    if key.is_unmapped or not Framework.is_registered(framework_name):
        return False
    component_type = Framework.get(framework_name).find_component_type(key.component_type)
    return component_type is not None and component_type.is_output_attribute(key.attribute)


def build_document(
    key: NetworkKey,
    version: Row[Any],
    component_rows: Iterable[Row[Any]],
    value_rows: Iterable[Row[Any]],
) -> dict[str, Any]:
    """Raises KeyError when a value names a component the version does not hold."""
    bodies = {
        ComponentKey(row.name, row.component_type): {
            "component_type": row.component_type,
            "name": row.name,
        }
        for row in component_rows
    }
    parameters: list[dict[str, Any]] = []
    for row in value_rows:
        body = bodies[ComponentKey(row.component_name, row.component_type)]
        if row.value_kind == SCALAR:
            target = body.setdefault(UNMAPPED, {}) if row.is_unmapped else body
            target[row.attribute] = _as_scalar(parse_stored_value(row))
        else:
            parameters.append(_build_parameter(row))
    return {
        "name": key.name,
        "project_name": key.project,
        "framework_name": version.framework_name,
        "description": version.network_description,
        "status": version.status,
        "metadata": version.metadata,
        "timesteps": list(version.timesteps),
        "constraints": version.constraints,
        # A list of one type answers in document order, which a git document holds sorted.
        "components": [bodies[key] for key in sorted(bodies)],
        "parameters": parameters,
    }


def _as_scalar(value: StoredValue) -> Any:
    if value.boolean_value is not None:
        return value.boolean_value
    if value.integer_value is not None:
        return value.integer_value
    if value.text_value is not None:
        return value.text_value
    return None if value.number_value is None else float(value.number_value)


def _build_parameter(row: Row[Any]) -> dict[str, Any]:
    value = parse_stored_value(row)
    parameter: dict[str, Any] = {
        "component_type": row.component_type,
        "component_name": row.component_name,
        "attribute": row.attribute,
        "value_kind": row.value_kind,
    }
    if row.value_kind == ValueKind.CONSTANT.value:
        return {**parameter, "values": [value.number_value]}
    return {**parameter, "x_values": list(value.curve_x or ()), "values": list(value.values or ())}
