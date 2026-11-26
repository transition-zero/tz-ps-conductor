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
    version_id: VersionId
    sections: tuple[TypeColumnValues, ...]
    aggregates: dict[SeriesIdentity, dict[SeriesAggregate, float | None]]


def validate_request(request: ColumnsRequest, spellings: ComponentTypeSpellings) -> None:
    """Raises UnknownAttributeError for the first attribute, in code-point order, that its
    own type neither declares nor grows as a port. A transport calls this before it answers
    a conditional request, which would otherwise answer 304 for a selection this refuses."""
    for columns in request.types:
        validate_attributes(spellings.get_declared_type(columns.component_type), columns.attributes)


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
    return ComponentColumns(
        document.record.version.version_id,
        sections,
        _build_aggregates_of(sections, request, spellings, aggregates),
    )


def _build_aggregates_of(
    sections: tuple[TypeColumnValues, ...],
    request: ColumnsRequest,
    spellings: ComponentTypeSpellings,
    aggregates: Mapping[SeriesIdentity, dict[SeriesAggregate, float | None]],
) -> dict[SeriesIdentity, dict[SeriesAggregate, float | None]]:
    """Only a series a column of this read answers. The selection narrows by type and by
    attribute as two separate sets, so it also keeps an attribute that another type named,
    and every component of the type rather than the ones on the page."""
    wanted = {
        (spellings.get_declared_type(columns.component_type).url_token, attribute)
        for columns in request.types
        for attribute in columns.attributes
    }
    names = {section.url_token: frozenset(section.names) for section in sections}
    kept: dict[SeriesIdentity, dict[SeriesAggregate, float | None]] = {}
    for identity in sorted(aggregates, key=lambda held: _build_spelling_rank(spellings, held)):
        declared = spellings.find_declared_type(identity.component_type)
        if declared is None or (declared.url_token, identity.attribute) not in wanted:
            continue
        if identity.component_name not in names.get(declared.url_token, frozenset()):
            continue
        kept.setdefault(
            SeriesIdentity(declared.name, identity.component_name, identity.attribute),
            aggregates[identity],
        )
    return kept


def _build_spelling_rank(
    spellings: ComponentTypeSpellings, identity: SeriesIdentity
) -> tuple[int, str]:
    """The rank `_build_spelling_order` gives a component, for a series identity: where two
    stored spellings of one type hold one name, the declared spelling wins, then code-point
    order."""
    declared = spellings.find_declared_type(identity.component_type)
    is_declared = declared is not None and identity.component_type == declared.name
    return (0 if is_declared else 1, identity.component_type)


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
    attributes = columns.attributes | _build_used_ports(columns, components)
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
    return [_build_value(component, attribute, held, value_type) for component in components]


def _build_used_ports(columns: TypeColumns, components: Sequence[Mapping[str, Any]]) -> set[str]:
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


def _build_value(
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
