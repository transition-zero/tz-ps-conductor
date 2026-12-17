"""The attributes a caller names, of each component type it names, as one column each."""

from __future__ import annotations

import math
import re
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Any

from tz_ps_models import (
    HELD_AS_CURVE,
    HELD_AS_SERIES,
    ComponentKey,
    ComponentKeyPage,
    ComponentSelection,
    ComponentType,
    NetworkDimension,
    NetworkDocument,
    SeriesAggregate,
    SeriesIdentity,
    TypeColumns,
    UnknownAttributeError,
    ValueKind,
    ValueType,
    VersionId,
)
from tz_ps_models.effective_values import (
    build_effective_names,
    build_member_value,
    find_member_family,
    find_unnamed_dimension,
    list_member_brackets,
    validate_coordinates,
)
from tz_ps_models.errors import LabelRequiredError
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING
from tz_ps_models.values import is_series_value, normalise_extended_float

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings

ColumnValue = float | int | str | bool | None
"""What one entry of a column can be.

A number, a text or a boolean is the component's own value. ``HELD_AS_SERIES`` and
``HELD_AS_CURVE`` say that the component holds a value of a shape the column cannot
carry, and an ``ExtendedFloat`` sentinel spells a number JSON cannot carry. None says
that the component holds no value of this attribute, or holds one whose type is not the
attribute's.
"""

_SENTINELS = frozenset({HELD_AS_SERIES, HELD_AS_CURVE})

# How ``PortFamily.pattern`` ends, which a pattern for the family's members ends with too.
_PATTERN_END = r"(?![\s\S])"


@dataclass(frozen=True)
class ColumnsRequest:
    types: tuple[TypeColumns, ...]
    aggregates: tuple[SeriesAggregate, ...] = ()
    limit: int | None = None
    offset: int = 0
    coordinates: Mapping[str, str] = field(default_factory=dict, hash=False)
    """The key of one label for each dimension named. Each column then answers what its
    attribute holds at those labels: the member of a component that holds one, else the
    attribute's own value. With none, a column answers what is stored under its name."""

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

    members: dict[str, tuple[str, ...]] = field(default_factory=dict)
    """For a read by label, each column that answers a member for a component on the
    page, with the names of those components."""


@dataclass(frozen=True)
class ComponentColumns:
    version_id: VersionId
    sections: tuple[TypeColumnValues, ...]
    aggregates: dict[SeriesIdentity, dict[SeriesAggregate, float | None]]


def build_aggregate_attributes(request: ColumnsRequest, document: NetworkDocument) -> list[str]:
    """Every attribute a column of this read answers that the version holds as a series,
    beside the ones the request names.

    ``document`` is the read of ``build_column_selection(request)``, so each series in it
    is one a column answers, a port family's member and a label's member included.
    Narrowing by the named attributes alone would leave a member's series out of the scan.
    """
    named = {attribute for columns in request.types for attribute in columns.attributes}
    return sorted(named | {series.identity.attribute for series in document.series})


def has_an_output_attribute(request: ColumnsRequest, spellings: ComponentTypeSpellings) -> bool:
    """Whether the request names an attribute a solve writes, which decides whether the
    read also looks where the solve keeps its series."""
    return any(
        spellings.get_declared_type(columns.component_type).is_output_attribute(attribute)
        for columns in request.types
        for attribute in columns.attributes
    )


def validate_request(request: ColumnsRequest, spellings: ComponentTypeSpellings) -> None:
    """Raises UnknownAttributeError for the first attribute, in code-point order, that its
    own type neither declares nor grows as a port. A transport calls this before it answers
    a conditional request, which would otherwise answer 304 for a selection this refuses."""
    for columns in request.types:
        validate_attributes(spellings.get_declared_type(columns.component_type), columns.attributes)


def validate_labels(
    request: ColumnsRequest,
    spellings: ComponentTypeSpellings,
    dimensions: Sequence[NetworkDimension],
) -> None:
    """Raises UnknownDimensionError or UnknownLabelError for a coordinate that names a
    dimension or a label the network does not hold. Raises LabelRequiredError for a result
    the request names while no coordinate and no bracket of that name gives a label of a
    dimension the network holds: a result is held for each label and never on its own."""
    validate_coordinates(request.coordinates, dimensions)
    held = [dimension.name for dimension in dimensions]
    if all(name in request.coordinates for name in held):
        return
    for columns in request.types:
        declared = spellings.get_declared_type(columns.component_type)
        results = [
            *(name for name in sorted(columns.attributes) if declared.is_output_attribute(name)),
            *sorted(
                family.name
                for family in declared.port_families
                if not family.input and family.pattern in columns.port_patterns
            ),
        ]
        for attribute in results:
            unnamed = find_unnamed_dimension(attribute, request.coordinates, held)
            if unnamed is not None:
                raise LabelRequiredError(attribute, unnamed)


def build_column_selection(request: ColumnsRequest) -> tuple[TypeColumns, ...]:
    """What the document read of ``request`` selects: its attributes and port families,
    and for a read by label each member they can hold at its coordinates."""
    bodies = list_member_brackets(request.coordinates)
    if not bodies:
        return request.types
    return tuple(
        replace(
            columns,
            attributes=columns.attributes
            | {attribute + body for attribute in columns.attributes for body in bodies},
            port_patterns=columns.port_patterns
            | {
                pattern.removesuffix(_PATTERN_END) + re.escape(body) + _PATTERN_END
                for pattern in columns.port_patterns
                for body in bodies
            },
        )
        for columns in request.types
    )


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
    *,
    output_series: Iterable[SeriesIdentity] = (),
) -> ComponentColumns:
    """``document`` is the read of ``ColumnSelection(build_column_selection(request))``, so
    it holds every component of those types and no field the request left out.
    ``output_series`` names the series a solve wrote, which ``document`` does not index.

    Raises LabelRequiredError for a read by label of an attribute that a component holds
    only in members that name a dimension the request leaves out."""
    held = _build_held_values(document, output_series)
    grouped = _build_components_by_declared_type(spellings, document)
    dimensions = [dimension.name for dimension in document.record.dimensions]
    pages = tuple(
        _build_page(request, columns, spellings, held, grouped, dimensions)
        for columns in request.types
    )
    return ComponentColumns(
        document.record.version.version_id,
        tuple(page.values for page in pages),
        _build_aggregates_of(pages, request, spellings, aggregates),
    )


@dataclass(frozen=True)
class _PageOfType:
    """The page one type answers, and the stored key each column entry was read from."""

    values: TypeColumnValues
    stored_keys: frozenset[ComponentKey]
    answered: dict[tuple[ComponentKey, str], list[str]]
    """For a read by label, each column a stored name of a component answers. A member
    answers its attribute's column, and its own where the request names it in full too."""


def _build_aggregates_of(
    pages: tuple[_PageOfType, ...],
    request: ColumnsRequest,
    spellings: ComponentTypeSpellings,
    aggregates: Mapping[SeriesIdentity, dict[SeriesAggregate, float | None]],
) -> dict[SeriesIdentity, dict[SeriesAggregate, float | None]]:
    """Only a series a column of this read answers, read from the stored component its
    column was read from: two stored spellings of one type can hold one name, and the page
    keeps one of them. A member of a requested port family is such a column, so its series
    is kept by the same test the column is."""
    wanted = {
        spellings.get_declared_type(columns.component_type).url_token: columns
        for columns in request.types
    }
    on_page = {key for page in pages for key in page.stored_keys}
    answered: dict[tuple[ComponentKey, str], list[str]] = {}
    for page in pages:
        for stored_name, answering in page.answered.items():
            answered.setdefault(stored_name, []).extend(answering)
    kept: dict[SeriesIdentity, dict[SeriesAggregate, float | None]] = {}
    for identity, found in aggregates.items():
        declared = spellings.find_declared_type(identity.component_type)
        columns = None if declared is None else wanted.get(declared.url_token)
        if declared is None or columns is None:
            continue
        stored = ComponentKey(identity.component_name, identity.component_type)
        if request.coordinates:
            attributes = answered.get((stored, identity.attribute), [])
        elif columns.is_attribute_selected(identity.attribute) and stored in on_page:
            attributes = [identity.attribute]
        else:
            attributes = []
        for attribute in attributes:
            kept[SeriesIdentity(declared.name, identity.component_name, attribute)] = found
    return kept


def _build_page(
    request: ColumnsRequest,
    columns: TypeColumns,
    spellings: ComponentTypeSpellings,
    held: Mapping[SeriesIdentity, Any],
    grouped: Mapping[str, Mapping[str, Mapping[str, Any]]],
    dimensions: Sequence[str],
) -> _PageOfType:
    declared = spellings.get_declared_type(columns.component_type)
    kept = grouped.get(declared.name) or {}
    page = request.build_page(kept, declared.name)
    components = [kept[key.name] for key in page.keys]
    names = _build_effective_names(request, columns, components, held, dimensions)
    return _PageOfType(
        TypeColumnValues(
            declared.url_token,
            tuple(key.name for key in page.keys),
            _build_columns(names, declared, components, held),
            page.total,
            {
                attribute: found
                for attribute, stored in names.items()
                if stored is not None
                and (found := _list_components_read_from_a_member(attribute, stored, components))
            },
        ),
        frozenset(_build_stored_key(component) for component in components),
        _build_answered_columns(names, components),
    )


def _build_answered_columns(
    names: Mapping[str, Sequence[str] | None], components: Sequence[Mapping[str, Any]]
) -> dict[tuple[ComponentKey, str], list[str]]:
    answered: dict[tuple[ComponentKey, str], list[str]] = {}
    for attribute, stored in names.items():
        for component, name in zip(components, stored or (), strict=stored is not None):
            answered.setdefault((_build_stored_key(component), name), []).append(attribute)
    return answered


def _build_stored_key(component: Mapping[str, Any]) -> ComponentKey:
    return ComponentKey(component["name"], component["component_type"])


def _list_components_read_from_a_member(
    attribute: str, stored: Sequence[str], components: Sequence[Mapping[str, Any]]
) -> tuple[str, ...]:
    return tuple(
        component["name"]
        for component, name in zip(components, stored, strict=True)
        if name != attribute
    )


def _build_effective_names(
    request: ColumnsRequest,
    columns: TypeColumns,
    components: Sequence[Mapping[str, Any]],
    held: Mapping[SeriesIdentity, Any],
    dimensions: Sequence[str],
) -> dict[str, list[str] | None]:
    """For each column, the name each component on the page is read under: for a read by
    label the member that holds the component's value there, else the column's own. None
    for a read with no coordinate, where every component is read under the column's name."""
    attributes = sorted(columns.attributes | _build_used_ports(columns, components, held))
    if not request.coordinates:
        return dict.fromkeys(attributes)
    valued = _build_valued_names(components, held)
    families = {
        family
        for names in valued
        for name in names
        if (family := find_member_family(name, dimensions)) is not None
    }
    attributes = sorted({*attributes, *filter(columns.is_attribute_selected, families)})
    # Only the names of a column are read, so a member of any other attribute that names
    # a dimension the coordinates leave out is not refused here.
    wanted = set(attributes)
    effective = [
        build_effective_names(
            {name for name in names if (find_member_family(name, dimensions) or name) in wanted},
            request.coordinates,
            dimensions,
        )
        for names in valued
    ]
    return {
        attribute: [names.get(attribute, attribute) for names in effective]
        for attribute in attributes
    }


def _build_valued_names(
    components: Sequence[Mapping[str, Any]], held: Mapping[SeriesIdentity, Any]
) -> list[set[str]]:
    """Each name a component holds a value under, in its own body or in the parameters
    block, for each of ``components`` in turn."""
    names = {
        _build_stored_key(component): {
            name for name, value in component.items() if value is not None
        }
        for component in components
    }
    for identity in held:
        stored = ComponentKey(identity.component_name, identity.component_type)
        if stored in names:
            names[stored].add(identity.attribute)
    return [names[_build_stored_key(component)] for component in components]


def _build_components_by_declared_type(
    spellings: ComponentTypeSpellings, document: NetworkDocument
) -> dict[str, dict[str, Mapping[str, Any]]]:
    """Every component the document holds, by its declared type's name and then by its own
    name. One pass over the document, because a read of nine types would otherwise make
    nine, each asking the framework for every component's declared type.

    Where two stored spellings of one type hold one name, the declared spelling wins, as in
    the series read, and then the first in code-point order.
    """
    grouped: dict[str, dict[str, Mapping[str, Any]]] = {}
    for component in document.document["components"]:
        declared = spellings.find_declared_type(component["component_type"])
        if declared is None:
            continue
        kept = grouped.setdefault(declared.name, {})
        held = kept.get(component["name"])
        if held is None or _build_spelling_order(component, declared.name) < _build_spelling_order(
            held, declared.name
        ):
            kept[component["name"]] = component
    return grouped


def _build_spelling_order(component: Mapping[str, Any], declared_name: str) -> tuple[bool, str]:
    stored = component["component_type"]
    return (stored != declared_name, stored)


def _build_held_values(
    document: NetworkDocument, output_series: Iterable[SeriesIdentity]
) -> dict[SeriesIdentity, Any]:
    """What the parameters block holds for an attribute, in place of the component's own
    value: a constant answers its one number, and a series or a curve answers the sentinel
    that says which, because a column carries neither.

    The series come from the two indexes rather than from the parameters block, where an
    input series and one a solve wrote carry no tag that tells them apart.
    """
    held: dict[SeriesIdentity, Any] = {
        series.identity: HELD_AS_SERIES for series in document.series
    }
    held.update(dict.fromkeys(output_series, HELD_AS_SERIES))
    for parameter in _iterate_parameters_of_kind(document, ValueKind.CURVE):
        held[_build_parameter_identity(parameter)] = HELD_AS_CURVE
    for parameter in _iterate_parameters_of_kind(document, ValueKind.CONSTANT):
        held[_build_parameter_identity(parameter)] = parameter["values"][0]
    return held


def list_constants(document: NetworkDocument) -> list[SeriesIdentity]:
    return [
        _build_parameter_identity(parameter)
        for parameter in _iterate_parameters_of_kind(document, ValueKind.CONSTANT)
    ]


def _iterate_parameters_of_kind(
    document: NetworkDocument, value_kind: ValueKind
) -> Iterator[Mapping[str, Any]]:
    return (
        parameter
        for parameter in document.document.get("parameters") or []
        if parameter.get("value_kind") == value_kind.value
    )


def _build_parameter_identity(parameter: Mapping[str, Any]) -> SeriesIdentity:
    return SeriesIdentity(
        parameter["component_type"], parameter["component_name"], parameter["attribute"]
    )


def _build_columns(
    names: Mapping[str, Sequence[str] | None],
    declared: ComponentType,
    components: Sequence[Mapping[str, Any]],
    held: Mapping[SeriesIdentity, Any],
) -> dict[str, list[ColumnValue]]:
    return {
        attribute: _build_column(attribute, stored, declared, components, held)
        for attribute, stored in names.items()
    }


def _build_column(
    attribute: str,
    stored: Sequence[str] | None,
    declared: ComponentType,
    components: Sequence[Mapping[str, Any]],
    held: Mapping[SeriesIdentity, Any],
) -> list[ColumnValue]:
    parameter_type = declared.find_parameter_type(attribute)
    value_type = None if parameter_type is None else parameter_type.value_type
    if stored is None:
        return [_build_value(component, attribute, held, value_type) for component in components]
    # A result keeps the number its member holds, as a plain result of a network with no
    # dimension is answered.
    is_input = parameter_type is not None and not parameter_type.is_output_field
    return [
        _build_value(component, name, held, value_type, is_member=is_input and name != attribute)
        for component, name in zip(components, stored, strict=True)
    ]


def _build_used_ports(
    columns: TypeColumns,
    components: Sequence[Mapping[str, Any]],
    held: Mapping[SeriesIdentity, Any],
) -> set[str]:
    """Each member of a requested port family that a component on the page holds. A member
    holding ``False`` or ``0`` is one, and so is one the document keeps as a series, which
    sits in the parameters block and not in the component."""
    if not columns.port_patterns:
        return set()
    on_page = {
        ComponentKey(component["name"], component["component_type"]) for component in components
    }
    fields = {field for component in components for field in component}
    fields |= {
        identity.attribute
        for identity in held
        if ComponentKey(identity.component_name, identity.component_type) in on_page
    }
    return {
        field
        for field in fields
        if field not in ComponentKey._fields
        and field not in columns.attributes
        and columns.is_attribute_selected(field)
    }


def _build_value(
    component: Mapping[str, Any],
    attribute: str,
    held: Mapping[SeriesIdentity, Any],
    value_type: ValueType | None,
    *,
    is_member: bool = False,
) -> ColumnValue:
    identity = SeriesIdentity(component["component_type"], component["name"], attribute)
    if identity in held:
        value = held[identity]
        if is_member and isinstance(value, int | float) and not isinstance(value, bool):
            value = build_member_value(value, value_type)
        return _as_column_value(value, value_type)
    value = component.get(attribute)
    return None if is_series_value(value) else _as_column_value(value, value_type)


def _as_column_value(value: Any, value_type: ValueType | None) -> ColumnValue:
    """Read as the attribute's own type. A sentinel passes through, because it says which
    shape the component holds rather than carrying a value of that shape."""
    if value is None:
        return None
    if isinstance(value, str) and value in _SENTINELS:
        return value
    if value_type is ValueType.STRING:
        return value if isinstance(value, str) else None
    if value_type is ValueType.BOOL:
        return value if isinstance(value, bool) else None
    return _as_number(value)


def _as_number(value: Any) -> ColumnValue:
    """A number that is not finite answers its ``ExtendedFloat`` sentinel, as the
    component's own body answers it, so None is left for a value the component lacks.
    Text answers None unless it spells such a number, numeric text included, because
    ``"12"`` is a value whose type is not the attribute's and a map would plot it.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        return value if value in NON_FINITE_BY_SPELLING else None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(number):
        sentinel: ColumnValue = normalise_extended_float(number)
        return sentinel
    return value if isinstance(value, int) else number
