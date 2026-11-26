"""The attributes a caller names, of each component type it names, as one column each."""

from __future__ import annotations

import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from tz_ps_models import (
    ComponentKey,
    ComponentKeyPage,
    ComponentSelection,
    ComponentType,
    NetworkDocument,
    SeriesAggregate,
    SeriesIdentity,
    TypeColumns,
    UnknownAttributeError,
    ValueKind,
    ValueType,
    VersionId,
)
from tz_ps_models.values import is_series_value

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings

ColumnValue = float | int | str | bool | None
"""What one entry of a column can be. Every other stored value answers None."""


@dataclass(frozen=True)
class ColumnsRequest:
    """Which attributes of which component types to answer, which aggregate to answer over
    the series among them, and which page of each type's components."""

    types: tuple[TypeColumns, ...]
    aggregates: tuple[SeriesAggregate, ...] = ()
    limit: int | None = None
    offset: int = 0

    def build_page(self, names: Iterable[str], component_type: str) -> ComponentKeyPage:
        return ComponentSelection(component_type, limit=self.limit, offset=self.offset).build_page(
            ComponentKey(component_type=component_type, name=name) for name in names
        )


@dataclass(frozen=True)
class TypeColumnValues:
    url_token: str
    names: tuple[str, ...]
    columns: dict[str, list[ColumnValue]]
    total: int
    """How many components the type holds, before the offset and the limit."""


@dataclass(frozen=True)
class ComponentColumns:
    """One read of several types: a section for each, and the aggregates asked for over the
    series among the attributes read."""

    version_id: VersionId
    sections: tuple[TypeColumnValues, ...]
    aggregates: dict[SeriesIdentity, dict[SeriesAggregate, float | None]]


def validate_attributes(component_type: ComponentType, attributes: Iterable[str]) -> None:
    """Raises UnknownAttributeError naming the first attribute, in code-point order, that
    the type neither declares nor grows as a port."""
    for attribute in sorted(attributes):
        if component_type.find_parameter_type(attribute) is None:
            raise UnknownAttributeError(f"{component_type.name} has no attribute {attribute!r}")


def build_component_columns(
    request: ColumnsRequest,
    spellings: ComponentTypeSpellings,
    document: NetworkDocument,
    aggregates: Mapping[SeriesIdentity, dict[SeriesAggregate, float | None]],
) -> ComponentColumns:
    """``document`` is the read of ``ColumnSelection(request.types)``, so it holds every
    component of those types and no field the request left out."""
    held = _build_held_values(document)
    sections = tuple(
        _build_section(request, columns, spellings, document, held) for columns in request.types
    )
    return ComponentColumns(document.record.version.version_id, sections, dict(aggregates))


def _build_section(
    request: ColumnsRequest,
    columns: TypeColumns,
    spellings: ComponentTypeSpellings,
    document: NetworkDocument,
    held: Mapping[SeriesIdentity, Any],
) -> TypeColumnValues:
    """Where two stored spellings of the type hold one name, the declared spelling wins, as
    in the series read."""
    declared = spellings.get_declared_type(columns.component_type)
    kept = _build_components_by_name(declared.name, spellings, document)
    page = request.build_page(kept, declared.name)
    components = [kept[key.name] for key in page.keys]
    return TypeColumnValues(
        declared.url_token,
        tuple(key.name for key in page.keys),
        _build_columns(columns, declared, components, held),
        page.total,
    )


def _build_components_by_name(
    declared_name: str, spellings: ComponentTypeSpellings, document: NetworkDocument
) -> dict[str, Mapping[str, Any]]:
    kept: dict[str, Mapping[str, Any]] = {}
    for component in document.document["components"]:
        declared = spellings.find_declared_type(component["component_type"])
        if declared is None or declared.name != declared_name:
            continue
        held = kept.get(component["name"])
        if held is None or _build_spelling_order(component, declared_name) < _build_spelling_order(
            held, declared_name
        ):
            kept[component["name"]] = component
    return kept


def _build_spelling_order(component: Mapping[str, Any], declared_name: str) -> tuple[bool, str]:
    stored = component["component_type"]
    return (stored != declared_name, stored)


def _build_held_values(document: NetworkDocument) -> dict[SeriesIdentity, Any]:
    """A series answers None, because this read reads no value; a constant in the
    parameters block answers its one number, as it stands in for the attribute's value."""
    held: dict[SeriesIdentity, Any] = {series.identity: None for series in document.series}
    for parameter in document.document.get("parameters") or []:
        if parameter.get("value_kind") == ValueKind.CONSTANT.value:
            identity = SeriesIdentity(
                parameter["component_type"], parameter["component_name"], parameter["attribute"]
            )
            held[identity] = parameter["values"][0]
    return held


def _build_columns(
    columns: TypeColumns,
    declared: ComponentType,
    components: Sequence[Mapping[str, Any]],
    held: Mapping[SeriesIdentity, Any],
) -> dict[str, list[ColumnValue]]:
    attributes = columns.attributes | _list_used_ports(columns, components)
    return {
        attribute: _build_column(attribute, declared, components, held)
        for attribute in sorted(attributes)
    }


def _build_column(
    attribute: str,
    declared: ComponentType,
    components: Sequence[Mapping[str, Any]],
    held: Mapping[SeriesIdentity, Any],
) -> list[ColumnValue]:
    parameter_type = declared.find_parameter_type(attribute)
    value_type = None if parameter_type is None else parameter_type.value_type
    return [_read_value(component, attribute, held, value_type) for component in components]


def _list_used_ports(columns: TypeColumns, components: Sequence[Mapping[str, Any]]) -> set[str]:
    """Each port a component on the page connects. The warehouse read kept no field but
    the request's attributes and the members of its port families."""
    if not columns.port_families:
        return set()
    return {
        field
        for component in components
        for field, value in component.items()
        if value and field not in ComponentKey._fields and field not in columns.attributes
    }


def _read_value(
    component: Mapping[str, Any],
    attribute: str,
    held: Mapping[SeriesIdentity, Any],
    value_type: ValueType | None,
) -> ColumnValue:
    identity = SeriesIdentity(component["component_type"], component["name"], attribute)
    if identity in held:
        return _as_column_value(held[identity], value_type)
    value = component.get(attribute)
    return None if is_series_value(value) else _as_column_value(value, value_type)


def _as_column_value(value: Any, value_type: ValueType | None) -> ColumnValue:
    """Read as the attribute's own type, so a number stored as one of JSON's sentinel
    spellings for an infinity answers None rather than that text."""
    if value is None:
        return None
    if value_type is ValueType.STRING:
        return value if isinstance(value, str) else None
    if value_type is ValueType.BOOL:
        return value if isinstance(value, bool) else None
    return _as_number(value)


def _as_number(value: Any) -> float | int | None:
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(number):
        return None
    return value if isinstance(value, int) else number
