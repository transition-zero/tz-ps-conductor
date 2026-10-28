"""A stored network document as component rows and value rows, and back.

A scalar is a key of a component's body, or of its ``unmapped``; a constant, a curve and
a series are entries of the document's ``parameters``."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, NamedTuple

from sqlalchemy import Row
from tz_ps_models import (
    ComponentKey,
    ExtendedFloat,
    FloatArray,
    Framework,
    NetworkKey,
    SeriesIdentity,
    ValueKind,
)
from tz_ps_models.values import normalise_extended_float

from tz_ps_datawarehouse.adapters.outbound._series_codec import build_held_apart_parameter

SCALAR = "scalar"
SERIES = ValueKind.SERIES.value
UNMAPPED = "unmapped"
_FORM = "form"
_PARQUET = "parquet"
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
    document: Mapping[str, Any], series_values: Mapping[SeriesIdentity, FloatArray]
) -> IncomingComponentsAndValues:
    """``document`` is ``NetworkModel.serialize_with_series_lengths``, and ``series_values``
    is ``NetworkModel.iterate_series_values``."""
    components = [_build_component_key(body) for body in document.get("components") or ()]
    values = dict(_iterate_body_values(document.get("components") or ()))
    values.update(_iterate_parameter_values(document.get("parameters") or ()))
    values.update(_iterate_series_values(series_values))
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
        if parameter.get(_FORM) == _PARQUET:
            continue
        kind = parameter.get("value_kind", SERIES)
        if kind == SERIES:
            continue
        key = ValueKey(
            parameter["component_type"], parameter["component_name"], parameter["attribute"], False
        )
        yield key, _build_parameter_value(kind, parameter)


def _build_parameter_value(kind: str, parameter: Mapping[str, Any]) -> StoredValue:
    numbers = _normalise_numbers(parameter["values"])
    if kind == ValueKind.CONSTANT.value:
        (number,) = numbers
        return StoredValue(kind, number_value=number)
    return StoredValue(kind, curve_x=tuple(parameter["x_values"]), values=numbers)


def _iterate_series_values(
    series_values: Mapping[SeriesIdentity, FloatArray],
) -> Iterable[tuple[ValueKey, StoredValue]]:
    for identity, array in series_values.items():
        key = ValueKey(identity.component_type, identity.component_name, identity.attribute, False)
        yield key, StoredValue(SERIES, values=_normalise_numbers(array.tolist()))


def _normalise_numbers(numbers: Iterable[Any]) -> tuple[ExtendedFloat, ...]:
    return tuple(normalise_extended_float(number) for number in numbers)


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
        values=None if row.values is None else _normalise_numbers(row.values),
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
        "length": len(value.values)
        if value.value_kind == SERIES and value.values is not None
        else None,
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
    return _build_document(_Rows(key, version, component_rows, value_rows), _build_parameter)


def build_document_without_series(
    key: NetworkKey,
    version: Row[Any],
    component_rows: Iterable[Row[Any]],
    value_rows: Iterable[Row[Any]],
) -> dict[str, Any]:
    """The document as stored, which a handover's topology also holds: ``value_rows`` are
    those of ``build_values_in_version_without_series_query``, so each series is named as
    held in parquet. Raises KeyError when a value names a component the version does not
    hold."""
    rows = _Rows(key, version, component_rows, value_rows)
    return _build_document(rows, _build_parameter_without_series)


class _Rows(NamedTuple):
    key: NetworkKey
    version: Row[Any]
    components: Iterable[Row[Any]]
    values: Iterable[Row[Any]]


def _build_document(
    rows: _Rows, build_parameter: Callable[[Row[Any]], dict[str, Any]]
) -> dict[str, Any]:
    bodies = {
        ComponentKey(row.name, row.component_type): {
            "component_type": row.component_type,
            "name": row.name,
        }
        for row in rows.components
    }
    parameters: list[dict[str, Any]] = []
    for row in rows.values:
        body = bodies[ComponentKey(row.component_name, row.component_type)]
        if row.value_kind == SCALAR:
            target = body.setdefault(UNMAPPED, {}) if row.is_unmapped else body
            target[row.attribute] = _as_scalar(row)
        else:
            parameters.append(build_parameter(row))
    # Sorted, so a list of one type answers in the same order on every backend.
    components = [bodies[key] for key in sorted(bodies)]
    return _build_network_document(rows, components, parameters)


def _build_network_document(
    rows: _Rows, components: list[dict[str, Any]], parameters: list[dict[str, Any]]
) -> dict[str, Any]:
    return {
        "name": rows.key.name,
        "project_name": rows.key.project,
        "framework_name": rows.version.framework_name,
        "description": rows.version.network_description,
        "status": rows.version.status,
        "metadata": rows.version.metadata,
        "timesteps": list(rows.version.timesteps),
        "constraints": rows.version.constraints,
        "components": components,
        "parameters": parameters,
    }


def _as_scalar(row: Row[Any]) -> Any:
    if row.boolean_value is not None:
        return row.boolean_value
    if row.integer_value is not None:
        return row.integer_value
    if row.text_value is not None:
        return row.text_value
    return None if row.number_value is None else float(row.number_value)


def _build_parameter(row: Row[Any]) -> dict[str, Any]:
    return _build_parameter_holding(row, row.values)


def _build_parameter_without_series(row: Row[Any]) -> dict[str, Any]:
    """A series of no numbers stays in the document, as ``build_version_to_write`` keeps
    it."""
    if row.value_kind == SERIES and row.length:
        return build_held_apart_parameter(_build_parameter_identity(row), row.length)
    return _build_parameter_holding(row, row.curve_values)


def _build_parameter_holding(row: Row[Any], values: Sequence[float] | None) -> dict[str, Any]:
    parameter = _build_parameter_identity(row)
    if row.value_kind == ValueKind.CONSTANT.value:
        number = normalise_extended_float(row.number_value)
        return {**parameter, "value_kind": row.value_kind, "values": [number]}
    numbers = list(_normalise_numbers(values or ()))
    if row.value_kind == SERIES:
        return {**parameter, "values": numbers}
    curve_x = list(row.curve_x or ())
    return {**parameter, "value_kind": row.value_kind, "x_values": curve_x, "values": numbers}


def _build_parameter_identity(row: Row[Any]) -> dict[str, Any]:
    return {
        "component_type": row.component_type,
        "component_name": row.component_name,
        "attribute": row.attribute,
    }
