"""A stored network document as component rows and value rows, and back.

A scalar is a key of a component's body, or of its ``unmapped``; a constant, a curve and
a series are entries of the document's ``parameters``."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, NamedTuple

from sqlalchemy import Row
from tz_ps_models import (
    ComponentKey,
    ExtendedFloat,
    FloatArray,
    Framework,
    NetworkKey,
    NetworkModel,
    SeriesIdentity,
    ValueKind,
)
from tz_ps_models.features import REQUIRES_KEY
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
    """A scalar, a constant or a curve. A non-finite number is held as its ``ExtendedFloat``
    sentinel, so two NaNs are equal and an unchanged value is not written again."""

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
    series: Mapping[ValueKey, FloatArray] = field(default_factory=dict)


class IncomingModel(NamedTuple):
    document: dict[str, Any]
    content: IncomingComponentsAndValues


def build_incoming_model(network: NetworkModel) -> IncomingModel:
    """Python work for each component of the network, so a caller runs it in a worker
    thread."""
    document = network.serialize_with_series_lengths()
    series_values = dict(network.iterate_series_values())
    return IncomingModel(document, build_incoming_components_and_values(document, series_values))


def build_incoming_components_and_values(
    document: Mapping[str, Any], series_values: Mapping[SeriesIdentity, FloatArray]
) -> IncomingComponentsAndValues:
    """``document`` is ``NetworkModel.serialize_with_series_lengths``, and ``series_values``
    is ``NetworkModel.iterate_series_values``."""
    components = [_build_component_key(body) for body in document.get("components") or ()]
    values = dict(_iterate_body_values(document.get("components") or ()))
    values.update(_iterate_parameter_values(document.get("parameters") or ()))
    series = {
        ValueKey(identity.component_type, identity.component_name, identity.attribute, False): (
            array
        )
        for identity, array in series_values.items()
    }
    return IncomingComponentsAndValues(frozenset(components), values, series)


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


def _normalise_numbers(numbers: Iterable[Any]) -> tuple[ExtendedFloat, ...]:
    return tuple(normalise_extended_float(number) for number in numbers)


def parse_stored_value(row: Row[Any]) -> StoredValue:
    """``row`` is a row of ``build_values_in_version_without_series_query`` that holds no
    series."""
    return StoredValue(
        row.value_kind,
        number_value=None
        if row.number_value is None
        else normalise_extended_float(row.number_value),
        integer_value=row.integer_value,
        text_value=row.text_value,
        boolean_value=row.boolean_value,
        curve_x=None if row.curve_x is None else tuple(row.curve_x),
        values=None if row.curve_values is None else _normalise_numbers(row.curve_values),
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
    return _build_document(_Rows(key, version, component_rows, value_rows))


class _Rows(NamedTuple):
    key: NetworkKey
    version: Row[Any]
    components: Iterable[Row[Any]]
    values: Iterable[Row[Any]]


def build_document_from_scalar_groups(
    key: NetworkKey,
    version: Row[Any],
    component_rows: Iterable[Row[Any]],
    scalar_groups: Iterable[Row[Any]],
    parameter_rows: Iterable[Row[Any]],
) -> dict[str, Any]:
    """As ``build_document_without_series``, from the rows of
    ``build_scalars_by_component_query`` and ``build_parameter_values_query``. Raises
    KeyError as it does."""
    rows = _Rows(key, version, component_rows, parameter_rows)
    bodies = _build_bodies(rows.components)
    for group in scalar_groups:
        body = bodies[ComponentKey(group.component_name, group.component_type)]
        for attribute, is_unmapped, number, integer, text, boolean in zip(
            group.attribute,
            group.is_unmapped,
            group.number_value,
            group.integer_value,
            group.text_value,
            group.boolean_value,
            strict=True,
        ):
            _set_scalar(
                body, attribute, is_unmapped, _as_scalar_value(boolean, integer, text, number)
            )
    parameters = [_build_parameter_of_held_component(bodies, row) for row in rows.values]
    return _build_network_document(rows, _list_sorted_bodies(bodies), parameters)


def _build_parameter_of_held_component(
    bodies: Mapping[ComponentKey, dict[str, Any]], row: Row[Any]
) -> dict[str, Any]:
    """Raises KeyError when ``row`` names a component the version does not hold."""
    key = ComponentKey(row.component_name, row.component_type)
    if key not in bodies:
        raise KeyError(key)
    return _build_parameter_without_series(row)


def _build_document(rows: _Rows) -> dict[str, Any]:
    bodies = _build_bodies(rows.components)
    parameters: list[dict[str, Any]] = []
    for row in rows.values:
        body = bodies[ComponentKey(row.component_name, row.component_type)]
        if row.value_kind == SCALAR:
            _set_scalar(body, row.attribute, row.is_unmapped, _as_scalar(row))
        else:
            parameters.append(_build_parameter_without_series(row))
    return _build_network_document(rows, _list_sorted_bodies(bodies), parameters)


def _build_bodies(component_rows: Iterable[Row[Any]]) -> dict[ComponentKey, dict[str, Any]]:
    return {
        ComponentKey(row.name, row.component_type): {
            "component_type": row.component_type,
            "name": row.name,
        }
        for row in component_rows
    }


def _set_scalar(body: dict[str, Any], attribute: str, is_unmapped: bool, value: Any) -> None:
    target = body.setdefault(UNMAPPED, {}) if is_unmapped else body
    target[attribute] = value


def _list_sorted_bodies(bodies: Mapping[ComponentKey, dict[str, Any]]) -> list[dict[str, Any]]:
    """So a list of one type answers in the same order on every backend."""
    return [bodies[key] for key in sorted(bodies)]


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
        "derived_values": rows.version.derived_values,
        **_build_snapshot_weightings_entry(rows.version.snapshot_weightings),
        **_build_dimensions_entry(rows.version.dimensions),
        **_build_requires_entry(rows.version.requires),
        "components": components,
        "parameters": parameters,
    }


def _build_snapshot_weightings_entry(held: Mapping[str, Any] | None) -> dict[str, Any]:
    """No key while every weighting is 1, as the model writes none."""
    return {"snapshot_weightings": held} if held else {}


def _build_dimensions_entry(held: Sequence[Any] | None) -> dict[str, Any]:
    """No key for a network with no dimension, as the model writes none."""
    return {"dimensions": held} if held else {}


def _build_requires_entry(held: Sequence[str] | None) -> dict[str, Any]:
    """No key for a network that requires no feature, as the model writes none."""
    return {REQUIRES_KEY: list(held)} if held else {}


def _as_scalar(row: Row[Any]) -> Any:
    return _as_scalar_value(row.boolean_value, row.integer_value, row.text_value, row.number_value)


def _as_scalar_value(
    boolean: bool | None, integer: int | None, text: str | None, number: Any
) -> Any:
    if boolean is not None:
        return boolean
    if integer is not None:
        return integer
    if text is not None:
        return text
    return None if number is None else float(number)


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
